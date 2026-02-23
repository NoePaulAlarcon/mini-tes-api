import type { BotResult, ConversationState, InboundMessage } from "./contracts";
import { kbSearch } from "../kb/kb.repo";
import { findManualByText } from "../manuals/manualCatalog";
import { llmPlanCc } from "./ccPlanner";
import { executePlan } from "./ccExecutor";

/**
 * ccBotCore v9
 *
 * Mejoras sobre v6/v8:
 * - Extracción de WARRANTY mucho más robusta (multi-datos en un mensaje)
 * - SUPPORT solo requiere modelo + problema (no fecha) para troubleshooting
 * - json_object en planner (no strict schema) → sin errores 400
 * - El nombre NO se llena con todo el mensaje crudo
 * - Dirección se parsea correctamente de "calle X #Y, Colonia, Municipio, Estado, CP:XXXXX"
 */

const KB_MIN_SCORE = Number(process.env.CC_KB_MIN_SCORE ?? "0.18");
const MAX_TURNS = Number(process.env.CC_MAX_TURNS_PER_CONV ?? "30");
const BASE_URL = process.env.CC_PUBLIC_BASE_URL || "http://localhost:4000";
const SERVICE_CENTER_URL =
  process.env.CC_SERVICE_CENTER_URL || "https://www.taurus.com.mx/pages/servicio-tecnico";
const PHONE_NUMBER = process.env.CC_HUMAN_PHONE || process.env.CC_PHONE_NUMBER || "800 777 8162";
const PHONE_HOURS = process.env.CC_HUMAN_HOURS || process.env.CC_PHONE_HOURS || "lunes a viernes de 9:00 a 18:00 hrs";

type Flow = "SUPPORT" | "WARRANTY";
const FLOW_FLAG = "__flow";
const LAST_MANUAL_ID = "__last_manual_id";
const LAST_MANUAL_MODEL = "__last_manual_model";
const LAST_MANUAL_URL = "__last_manual_url";
const AWAITING_MANUAL_CHECK = "__awaiting_manual_check";
const OFFERED_SERVICE_CENTERS = "__offered_service_centers";

/* ═══════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════ */

function norm(s: string) {
  return (s || "").toLowerCase().trim();
}

function wantsBot(text: string): boolean {
  return /\b(bot|asistente|automat(ic|ico|ica)|ia)\b/.test(norm(text));
}

function isGoodbye(text: string): boolean {
  return /\b(adios|adiós|bye|hasta luego|nos vemos|me voy|chao)\b/.test(norm(text));
}

function isGreetingOnly(text: string): boolean {
  const t = norm(text).replace(/[¡!¿?.,;:()\[\]{}"']/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return false;
  const hasGreeting = /\b(hola|holi|buenas|buenos dias|buen día|buenas tardes|buenas noches|hey|que tal|qué tal)\b/i.test(t);
  if (!hasGreeting) return false;
  const hasTopic = /\b(instructivo|manual|garant[ií]a|servicio|centro|refacci|factura|ticket|devoluci|no enciende|no prende|no funciona|no sirve|falla|problema|descompus|no calienta)\b/i.test(t);
  if (hasTopic) return false;
  return t.split(" ").filter(Boolean).length <= 5;
}

function looksLikeIssueReport(text: string): boolean {
  return /\b(no enciende|no prende|no funciona|no sirve|ya no funciona|ya no enciende|ya no prende|sin funcionar|dej[oó] de funcionar|fall\w*|se apag\w*|se descompus\w*|no carga|no calienta|ya no calienta|truena|hace ruido|no enfr[ií]a|esta fallando|está fallando)\b/.test(norm(text));
}

function looksLikeManualRequest(text: string): boolean {
  return /\b(instructivo|manual|instrucciones|gu[ií]a)\b/.test(norm(text));
}

function saysStillSame(text: string): boolean {
  const t = norm(text);
  // Señales de que el problema NO se resolvió después del manual
  return /\b(?:sigue\s+igual|sigue\s+sin|no\s+se\s+arregl[oó]|no\s+mejor[oó]|contin[uú]a\s+igual|persiste|a[uú]n\s+no\s+se\s+solucion(?:a|o|ó)|todav[ií]a\s+falla|sigue\s+fallando|no\s+sirvi[oó]|no\s+(?:se\s+)?resolv(?:i[oó]|e)|no\s+resolv(?:i[oó]|e))\b/.test(t);
}

function saysResolved(text: string): boolean {
  return /\b(ya se solucion[oó]|ya qued[oó]|se arregl[oó]|ya funciona|qued[oó]|ya sirve|ya prende|ya enciende)\b/.test(norm(text));
}

function saysNoCenterNearby(text: string): boolean {
  return /\b(no hay|no tengo|no cuento|no encuentro|ninguno|lejos|no me queda|no existe|no aparece|ning[uú]n centro|no hay centro|tramit|por aqu[ií]|aqu[ií] mismo|prefiero|no puedo)\b/.test(norm(text));
}

function wantsHumanAgent(text: string): boolean {
  return /\b(hablar con.{0,15}(humano|persona|agente|asesor)|quiero.{0,15}(humano|persona|agente)|comunic.{0,15}(humano|persona|agente|asesor)|pas.{0,6}con.{0,15}(humano|persona|agente)|asesor|representante|llamar|tel[eé]fono)\b/.test(norm(text));
}

function isAngry(text: string): boolean {
  return /\b(enojad[oa]|molest[oa]|hart[oa]|cansad[oa]|ridicul|absurd|pesim[oa]|p[eé]sim[oa]|no sirven|inutil|in[uú]til|estaf|fraud|robo|demanda|queja)\b/.test(norm(text));
}

function isYes(text: string): boolean {
  const t = norm(text);
  return /^(si|sí|ok|vale|correcto|confirmo|de acuerdo|todo\s+bien|est[aá]\s+bien|así\s+est[aá])$/i.test(t) ||
    (/\b(sí|correcto|confirmo|todo bien)\b/.test(t) && t.split(/\s+/).length <= 4);
}

function isNo(text: string): boolean {
  const t = norm(text);
  return /^(no|incorrecto|corregir|cambiar|hay\s+error|est[aá]\s+mal)$/i.test(t) ||
    /\b(incorrecto|corregir|cambiar|está mal)\b/.test(t);
}

function activeFlowFrom(fields: Record<string, any>): Flow {
  const f = fields?.[FLOW_FLAG];
  return f === "WARRANTY" || f === "SUPPORT" ? f : "SUPPORT";
}

// SUPPORT: solo modelo y problema para troubleshooting (NO fecha)
// WARRANTY: todo lo necesario para ticket
function missingRequired(flow: Flow, fields: Record<string, any>): string[] {
  const keys =
    flow === "SUPPORT"
      ? ["modelo", "problema"]
      : [
          "nombre", "correo", "fecha_compra", "lugar_compra", "modelo",
          "motivo", "direccion_calle", "direccion_numero", "direccion_colonia",
          "direccion_municipio", "direccion_estado", "direccion_cp",
        ];
  return keys.filter((k) => !String(fields?.[k] ?? "").trim());
}

/* ═══════════════════════════════════════════
   EXTRACCIÓN ROBUSTA
   ═══════════════════════════════════════════ */

/**
 * Extrae datos de soporte: producto, modelo, problema.
 */
function extractSupport(text: string): Record<string, string> {
  const t = (text || "").trim();
  const n = norm(t);
  const out: Record<string, string> = {};

  const prod = n.match(/\b(ventilador|venrilador|plancha|licuadora|cafetera|aspiradora|parrilla|batidora|purificador|horno|microondas|tostador|freidora|sandwichera)\b/)?.[1];
  if (prod) out.producto = prod === "venrilador" ? "ventilador" : prod;

  const issue = n.match(/\b(no enciende|no prende|no funciona|no sirve|ya no funciona|ya no enciende|ya no prende|sin funcionar|dej[oó] de funcionar|no carga|no calienta|ya no calienta|se apag\w*|se descompus\w*|fall\w*|truena|hace ruido|no enfr[ií]a|esta fallando|está fallando)\b/)?.[1];
  if (issue) out.problema = issue;

  const m1 = t.match(/\bmodelo\s*(?:del\s+producto)?\s*(?:es)?\s*[:\-]?\s*([^\n.,;]+)/i)?.[1];
  if (m1 && m1.trim().length > 1) out.modelo = m1.trim();

  if (!out.modelo && out.producto) {
    const prodRe = new RegExp(`\\b${out.producto}\\s+([a-záéíóúñ0-9][a-záéíóúñ0-9\\-_/ ]{1,25})`, "i");
    const mm = n.match(prodRe);
    if (mm?.[1]) {
      const cand = mm[1].trim();
      const bad = /\b(no|ya|dejo|dejó|sin|funciona|enciende|prende|calienta|carga|falla|problema|que|mi|se|esta|está)\b/i;
      if (!bad.test(cand) && cand.length > 1) out.modelo = cand;
    }
  }

  for (const k of Object.keys(out)) {
    if (!String(out[k] || "").trim()) delete out[k];
  }
  return out;
}

/**
 * Extrae datos de garantía de un mensaje largo.
 * Maneja mensajes como:
 * "Noe Paul Alarcon, mi correo es x@y.com, compré en Walmart,
 *  mi dirección es Calle X #15, Colonia, Municipio, Estado, CP:12345"
 */
function extractWarranty(text: string): Record<string, string> {
  const t = (text || "").trim();
  const out: Record<string, string> = {};

  // Correo (prioridad alta — es inequívoco)
  const email = t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  if (email) out.correo = email;

  // CP
  const cpMatch =
    t.match(/\bcp\s*[:#\-]?\s*(\d{5})\b/i)?.[1] ||
    t.match(/\bc\.?\s*p\.?\s*[:#\-]?\s*(\d{5})\b/i)?.[1];
  if (cpMatch) out.direccion_cp = cpMatch;

  // Fecha de compra
  const fecha =
    t.match(/\b(hace\s+(?:\d+|un|una)\s+(?:d[ií]as?|semanas?|mes(?:es)?|años?))\b/i)?.[1] ||
    t.match(/\b(\d{1,2}\s+de\s+[a-záéíóúñ]+\s+de\s+\d{4})\b/i)?.[1] ||
    t.match(/\b(\d{1,2}\s+de\s+[a-záéíóúñ]+)\b/i)?.[1] ||
    t.match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/)?.[1];
  if (fecha) out.fecha_compra = fecha.trim();

  // Nombre: "nombre: X", "mi nombre es X", "nombre completo: X"
  const nombreMatch =
    t.match(/\bnombre\s*(?:completo)?\s*[:\-]\s*([^\n.,;]+)/i)?.[1] ||
    t.match(/\bmi\s+nombre\s+(?:completo\s+)?es\s+([^\n.,;]+)/i)?.[1];
  if (nombreMatch) out.nombre = nombreMatch.trim();

  // Heurística segura: si viene "Nombre y correo" sin etiqueta, inferir nombre antes del email
  // Ej: "Noe Paul Alarcon y noeapaulalarcon23@gmail.com"
  if (out.correo && !out.nombre) {
    const idx = t.toLowerCase().indexOf(String(out.correo).toLowerCase());
    const before = (idx >= 0 ? t.slice(0, idx) : t).trim();
    const cand = before
      .replace(/[\n\r]+/g, " ")
      .replace(/[<>()[\]{}"']/g, " ")
      .replace(/[:\-]/g, " ")
      .replace(/[.,;]+/g, " ")
      .replace(/\b(y|e|correo|mail|email|mi|es)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

    const words = cand.split(" ").filter(Boolean);
    if (cand && /^[A-Za-zÁÉÍÓÚÑáéíóúñ ]+$/.test(cand) && words.length >= 2 && cand.length <= 60) {
      out.nombre = cand;
    }
  }

  // Lugar de compra
  const lugarMatch =
    t.match(/\b(?:lugar\s+de\s+(?:la\s+)?compra|lo\s+compr[eé]\s+en|comprad[oa]\s+en|compr[eé]\s+en|lugar\s*[:\-])\s*(?:fue\s+en|es|:)?\s*([^\n.,;]+)/i)?.[1];
  if (lugarMatch) out.lugar_compra = lugarMatch.trim();

  // Motivo
  const motivoMatch = t.match(/\b(?:motivo|falla|problema)\s*[:\-]\s*([^\n.,;]+)/i)?.[1];
  if (motivoMatch) out.motivo = motivoMatch.trim();

  // Modelo
  const modeloMatch =
    t.match(/\bmodelo\s*(?:del\s+producto)?\s*[:\-]\s*([^\n.,;]+)/i)?.[1] ||
    t.match(/\bmodelo\s+es\s+([^\n.,;]+)/i)?.[1];
  if (modeloMatch) out.modelo = modeloMatch.trim();

  // Dirección: parseo robusto
  // Detectar bloque de dirección
  const dirBlock = t.match(/\bdirecci[oó]n\s*(?:completa)?\s*(?:es)?\s*[:\-]?\s*(.+)/i)?.[1];
  if (dirBlock) {
    parseAddressBlock(dirBlock, out);
  } else {
    // Campos sueltos con label
    const calle = t.match(/\bcalle\s*[:\-]?\s*([^\n,;]+)/i)?.[1];
    if (calle) out.direccion_calle = calle.trim();

    const numM = t.match(/\bn[uú]mero\s*(?:ext(?:erior)?|int(?:erior)?)?\s*[:\-]?\s*([^\n,;]+)/i)?.[1];
    if (numM) out.direccion_numero = numM.trim();

    const col = t.match(/\bcolonia\s*[:\-]?\s*([^\n,;]+)/i)?.[1];
    if (col) out.direccion_colonia = col.trim();

    const mun = t.match(/\b(?:municipio|alcald[ií]a|delegaci[oó]n)\s*[:\-]?\s*([^\n,;]+)/i)?.[1];
    if (mun) out.direccion_municipio = mun.trim();

    const estado = t.match(/\bestado\s*[:\-]?\s*([^\n,;]+)/i)?.[1];
    if (estado) out.direccion_estado = estado.trim();

    // Si hay "calle X #Y" sin label "dirección:", intenta parsear
    if (!out.direccion_calle) {
      const calleNum = t.match(/\bcalle\s+(?:de\s+)?([^#,\n]+?)(?:\s*#\s*(\d+\w*))?(?:,|$)/i);
      if (calleNum) {
        out.direccion_calle = (calleNum[1] || "").trim();
        if (calleNum[2]) out.direccion_numero = calleNum[2].trim();
      }
    }
  }

  // Si se detectó CP dentro del bloque de dirección, priorizarlo
  if (!out.direccion_cp) {
    const cpFallback = t.match(/\b(\d{5})\b/)?.[1];
    // Solo si parece CP (no cualquier número de 5 dígitos)
    if (cpFallback && /\b(?:cp|c\.?p\.?|codigo|código)\b/i.test(t)) {
      out.direccion_cp = cpFallback;
    }
  }

  // Limpia vacíos
  for (const k of Object.keys(out)) {
    if (!String(out[k] || "").trim()) delete out[k];
  }
  return out;
}

/**
 * Parsea un bloque de dirección como:
 * "calle de jesus #15, Tlatempan, Apetatitlan, Tlaxcala, CP:90610"
 */
function parseAddressBlock(block: string, out: Record<string, string>) {
  // Quitar CP del final para no confundir el split
  let cleaned = block;
  const cpMatch = cleaned.match(/,?\s*(?:cp|c\.?p\.?)\s*[:\-]?\s*(\d{5})\s*$/i);
  if (cpMatch) {
    out.direccion_cp = cpMatch[1];
    cleaned = cleaned.slice(0, cleaned.length - cpMatch[0].length).trim();
  }

  const parts = cleaned.split(",").map((x) => x.trim()).filter(Boolean);

  if (parts.length >= 1) {
    // Primer parte: calle + número
    const first = parts[0];
    const numMatch = first.match(/\s*#\s*(\d+\w*)/);
    if (numMatch) {
      out.direccion_numero = numMatch[1];
      out.direccion_calle = first.replace(/\s*#\s*\d+\w*/, "").trim();
    } else {
      out.direccion_calle = first;
    }
  }
  if (parts.length >= 2) out.direccion_colonia = parts[1];
  if (parts.length >= 3) out.direccion_municipio = parts[2];
  if (parts.length >= 4) out.direccion_estado = parts[3];
}

/* ═══════════════════════════════════════════
   FORMATTING
   ═══════════════════════════════════════════ */

function formatAddress(fields: Record<string, any>): string {
  const parts = [
    fields.direccion_calle, fields.direccion_numero ? `#${fields.direccion_numero}` : "",
    fields.direccion_colonia, fields.direccion_municipio, fields.direccion_estado,
  ].map((x) => String(x || "").trim()).filter(Boolean);
  const cp = String(fields.direccion_cp || "").trim();
  const base = parts.join(", ");
  return cp ? `${base}, CP ${cp}` : base;
}

function greetingText(): string {
  let partOfDay = "Buen día";
  try {
    const h = Number(new Intl.DateTimeFormat("es-MX", { hour: "numeric", hour12: false, timeZone: "America/Mexico_City" }).format(new Date()));
    if (!Number.isNaN(h)) {
      if (h >= 12 && h < 19) partOfDay = "Buenas tardes";
      else if (h >= 19 || h < 5) partOfDay = "Buenas noches";
    }
  } catch {}
  return `¡${partOfDay}! Soy Atenea, asistente virtual de Taurus, Solac, Pureit y Lucky. ¿En qué puedo ayudarte?`;
}

function prettyMissing(flow: Flow, missing: string[]): string {
  const labels: Record<string, string> = {
    nombre: "Nombre completo",
    correo: "Correo electrónico",
    fecha_compra: "Fecha de compra (aproximada está bien)",
    lugar_compra: "Lugar de compra (tienda o plataforma)",
    modelo: "Modelo del producto",
    motivo: "Motivo o descripción de la falla",
    direccion_calle: "Calle",
    direccion_numero: "Número exterior/interior",
    direccion_colonia: "Colonia",
    direccion_municipio: "Municipio o alcaldía",
    direccion_estado: "Estado",
    direccion_cp: "Código postal",
    producto: "Producto (ej: plancha, parrilla, ventilador)",
    problema: "Descripción del problema",
  };

  // Agrupar dirección como un solo item
  const addrKeys = new Set(["direccion_calle", "direccion_numero", "direccion_colonia", "direccion_municipio", "direccion_estado", "direccion_cp"]);
  const hasAddr = missing.some((k) => addrKeys.has(k));
  const nonAddr = missing.filter((k) => !addrKeys.has(k));

  const lines = nonAddr.map((k) => `• ${labels[k] || k}`);
  if (hasAddr) {
    lines.push("• Dirección completa (calle, número, colonia, municipio, estado, C.P.)");
  }
  return lines.join("\n");
}

/* ═══════════════════════════════════════════
   CORE
   ═══════════════════════════════════════════ */

export async function ccBotCore(params: {
  inbound: InboundMessage;
  conv: ConversationState;
}): Promise<BotResult> {
  const { inbound } = params;
  const conv: ConversationState = {
    lockMode: params.conv.lockMode,
    state: params.conv.state,
    fields: { ...(params.conv.fields || {}) },
    missing: Array.isArray(params.conv.missing) ? [...params.conv.missing] : [],
    turnCount: Number(params.conv.turnCount ?? 0),
  };

  const fields: any = { ...(conv.fields || {}) };
  const raw = (inbound.text || "").trim();

  // Por defecto: SIEMPRE generativo. Para volver a plantillas en local: CC_FORCE_LLM="false"
  const FORCE_LLM = process.env.CC_FORCE_LLM !== "false";

  // Marca para el executor que NO debe meter texto determinista extra
  if (FORCE_LLM) fields.__force_llm = "true";
  else delete fields.__force_llm;

  // Señales para el LLM (protocolo/estado)
  const hints: string[] = [];
  let forcedCreateTicket = false;
  let forcedHandoffReason: string | null = null;

  // Evita respuestas deterministas tempranas: solo marcamos hints y seguimos al planner
  let handled = false;


  /* ─── Guardias (100% IA) ─── */
  if (conv.lockMode === "HUMAN" && !wantsBot(raw)) {
    hints.push("HUMAN_LOCK");
    handled = true;
  } else if (conv.lockMode === "HUMAN" && wantsBot(raw)) {
    conv.lockMode = "BOT";
    conv.state = "FAQ";
    for (const k of Object.keys(fields)) delete fields[k];
    if (FORCE_LLM) fields.__force_llm = "true";
    hints.push("SWITCH_TO_BOT");
    hints.push("GREETING");
    handled = true;
  }

  if (!handled && conv.turnCount >= MAX_TURNS && conv.lockMode !== "HUMAN") {
    hints.push("MAX_TURNS_HANDOFF");
    forcedHandoffReason = "Límite de turnos";
    handled = true;
  }


  /* ─── Extracción (SIEMPRE) ─── */
const extSupport = extractSupport(raw);
if (!handled) {
  for (const [k, v] of Object.entries(extSupport)) {
    if (v && (!String(fields[k] ?? "").trim() || conv.state === "INTAKE" || conv.state === "CONFIRM")) {
      fields[k] = v;
    }
  }
}

// WARRANTY extraction (solo cuando estamos en flujo warranty o intake/confirm)
  const flowNow = activeFlowFrom(fields);
  if (!handled && (flowNow === "WARRANTY" || conv.state === "INTAKE" || conv.state === "CONFIRM" || /\bgarant[ií]a\b/.test(norm(raw)))) {
    const extW = extractWarranty(raw);
    for (const [k, v] of Object.entries(extW)) {
      if (v) fields[k] = v; // En intake/confirm, SOBRESCRIBIR (puede ser corrección)
    }
  }

  /* ─── Manual ─── */
  const manualMatch = findManualByText(raw) || (fields.modelo ? findManualByText(String(fields.modelo)) : null);
  const rememberedManual = fields[LAST_MANUAL_ID] && fields[LAST_MANUAL_URL]
    ? { id: String(fields[LAST_MANUAL_ID]), model: String(fields[LAST_MANUAL_MODEL] || ""), url: String(fields[LAST_MANUAL_URL]) }
    : null;
  const manual = manualMatch
    ? { id: manualMatch.id, model: manualMatch.model, url: `${BASE_URL}/demo/manuals/${manualMatch.id}` }
    : rememberedManual;

  if (!handled && manual?.id && manual?.url) {
    fields[LAST_MANUAL_ID] = manual.id;
    fields[LAST_MANUAL_URL] = manual.url;
    if (manual.model) fields[LAST_MANUAL_MODEL] = manual.model;
    if (!fields.modelo && manual.model) fields.modelo = manual.model;
  }

  try {
    /* ═══════ PROTOCOLO DETERMINISTA ═══════ */

    /* ═══════ PROTOCOLO (decide estado/flags; el texto lo redacta el LLM) ═══════ */

    // (FORCE_LLM / hints / forced* / handled se declaran arriba)

// ─── GOODBYE ───
    if (!handled && isGoodbye(raw) && conv.state !== "INTAKE" && conv.state !== "CONFIRM") {
      if (!FORCE_LLM) {
        return mkReply(conv, fields, "¡Gracias por escribirnos! Que tengas excelente día.", "FAQ");
      }
      hints.push("GOODBYE");
      conv.state = "FAQ";
      handled = true;
    }

    // ─── WANTS HUMAN / ENOJO ───
    if (!handled && (wantsHumanAgent(raw) || isAngry(raw))) {
      if (!FORCE_LLM) {
        let text = `Entiendo. Puedes comunicarte directamente con nuestro equipo:

    📞 ${PHONE_NUMBER}
    🕐 ${PHONE_HOURS}`;
        if (conv.state === "INTAKE") {
          const flow = activeFlowFrom(fields);
          const miss = missingRequired(flow, fields);
          if (miss.length > 0) {
            text += `

    Si prefieres seguir por aquí, solo me faltan:
    ${prettyMissing(flow, miss)}`;
          }
        }
        return mkReply(conv, fields, text, conv.state || "FAQ");
      }

      hints.push("HUMAN");
      forcedHandoffReason = wantsHumanAgent(raw) ? "Cliente pidió asesor" : "Cliente molesto";
      handled = true;
    }

    // ─── GREETING ───
    if (!handled && isGreetingOnly(raw)) {
      if (!FORCE_LLM) {
        return mkReply(conv, fields, greetingText(), "FAQ");
      }
      hints.push("GREETING");
      conv.state = "FAQ";
      handled = true;
    }

    // ─── CONFIRM ───
    if (!handled && conv.state === "CONFIRM") {
      const flow = activeFlowFrom(fields);

      if (isYes(raw)) {
        if (!FORCE_LLM) {
          return {
            actions: [
              { type: "reply", text: "Perfecto, genero tu ticket. En breve recibirás las indicaciones." },
              { type: "ticket_ready", payload: buildTicketPayload(flow, fields) },
            ],
            nextState: { state: "FAQ", lockMode: "HUMAN", fields: {}, missing: [], turnCount: conv.turnCount + 1 },
          };
        }
        hints.push("CONFIRM_YES");
        forcedCreateTicket = true;
        handled = true;
      } else if (isNo(raw)) {
        if (!FORCE_LLM) {
        return mkReply(
          conv,
          fields,
          "Claro, dime qué dato necesitas corregir. Por ejemplo:\n\"Nombre: Juan Pérez\" o \"Correo: otro@mail.com\"",
          "CONFIRM",
        );
        }
        hints.push("CONFIRM_NO");
        conv.state = "CONFIRM";
        handled = true;
      } else {
        // correcciones ya se extrajeron arriba
        const miss = missingRequired(flow, fields);
        if (miss.length === 0) {
          hints.push("CONFIRM_SUMMARY");
          conv.state = "CONFIRM";
        } else {
          hints.push("INTAKE_ASK_MISSING");
          conv.state = "INTAKE";
          fields.__lastAsked = miss[0];
        }
        handled = true;
      }
    }

    // ─── AWAITING MANUAL CHECK ───
    if (!handled && fields[AWAITING_MANUAL_CHECK]) {
      if (saysResolved(raw)) {
        delete fields[AWAITING_MANUAL_CHECK];
        if (!FORCE_LLM) {
          return mkReply(conv, fields, "¡Qué bueno que se solucionó! Si necesitas algo más, aquí estoy.", "FAQ");
        }
        hints.push("RESOLVED");
        conv.state = "FAQ";
        handled = true;
      } else if (saysStillSame(raw) || looksLikeIssueReport(raw)) {
        delete fields[AWAITING_MANUAL_CHECK];

        if (!fields[OFFERED_SERVICE_CENTERS]) {
          fields[OFFERED_SERVICE_CENTERS] = true;
          if (!FORCE_LLM) {
            return mkReply(
              conv,
              fields,
              `Entiendo que el problema continúa. Te recomiendo verificar si hay un centro de servicio autorizado cerca:

    🔗 ${SERVICE_CENTER_URL}

    Si no hay uno cercano, dime y tramitamos tu garantía por aquí.`,
              "FAQ",
            );
          }
          hints.push("OFFER_SERVICE_CENTERS");
          conv.state = "FAQ";
          handled = true;
        } else {
          // ya se ofrecieron centros → iniciar garantía por aquí
          fields[FLOW_FLAG] = "WARRANTY";
          if (fields.problema && !fields.motivo) fields.motivo = fields.problema;

          if (!FORCE_LLM) {
            return startWarrantyIntake(conv, fields);
          }
          hints.push("START_WARRANTY_INTAKE");
          conv.state = "INTAKE";
          handled = true;
        }
      } else {
        if (!FORCE_LLM) {
          return mkReply(
            conv,
            fields,
            "¿Pudiste revisar la sección de solución de problemas del instructivo? Si sigue igual, dime y continuamos.",
            "FAQ",
          );
        }
        hints.push("ASK_MANUAL_CHECK");
        conv.state = "FAQ";
        handled = true;
      }
    }

    // ─── NO CENTER → WARRANTY ───
    if (!handled && fields[OFFERED_SERVICE_CENTERS] && saysNoCenterNearby(raw)) {
      if (!FORCE_LLM) {
        return startWarrantyIntake(conv, fields);
      }
      fields[FLOW_FLAG] = "WARRANTY";
      if (fields.problema && !fields.motivo) fields.motivo = fields.problema;
      hints.push("START_WARRANTY_INTAKE");
      conv.state = "INTAKE";
      handled = true;
    }

    // ─── INTAKE ───
    if (!handled && conv.state === "INTAKE") {
      const flow = activeFlowFrom(fields);

      // soporte: si ya tengo manual + problema → mandar instructivo primero
      if (flow === "SUPPORT" && manual?.url && fields.problema && !fields[AWAITING_MANUAL_CHECK]) {
        fields[AWAITING_MANUAL_CHECK] = true;
        if (fields.problema && !fields.motivo) fields.motivo = fields.problema;

        if (!FORCE_LLM) {
          return mkReply(
            conv,
            fields,
            `Gracias. Te comparto el instructivo del modelo ${manual.model || "de tu producto"}:

    📄 ${manual.url}

    Revisa la sección "Solución de problemas". Si sigue igual, dime.`,
            "FAQ",
          );
        }

        hints.push("SEND_MANUAL_TROUBLESHOOT");
        conv.state = "FAQ";
        handled = true;
      } else {
        const miss = missingRequired(flow, fields);

        if (miss.length === 0) {
          if (!FORCE_LLM) {
            if (flow === "SUPPORT" && manual?.url && !fields[AWAITING_MANUAL_CHECK]) {
              fields[AWAITING_MANUAL_CHECK] = true;
              return mkReply(
                conv,
                fields,
                `Antes de continuar, revisa el instructivo:

    📄 ${manual.url}

    Si sigue igual, dime.`,
                "FAQ",
              );
            }
            return mkSummary(conv, fields, flow, "Tengo todos los datos. Revisa que estén correctos:");
          }

          hints.push("CONFIRM_SUMMARY");
          conv.state = "CONFIRM";
          handled = true;
        } else {
          if (!FORCE_LLM) {
            const intro =
              Object.keys(extSupport).length > 0 || Object.keys(extractWarranty(raw)).length > 0
                ? "Gracias. Aún me faltan:"
                : "Para continuar, necesito:";
            return mkReplyMissing(conv, fields, flow, miss, intro);
          }

          hints.push("INTAKE_ASK_MISSING");
          fields.__lastAsked = miss[0];
          conv.state = "INTAKE";
          handled = true;
        }
      }
    }

    // ─── ISSUE REPORT ───
    if (!handled && looksLikeIssueReport(raw)) {
      fields[FLOW_FLAG] = "SUPPORT";
      if (fields.problema && !fields.motivo) fields.motivo = fields.problema;

      if (manual?.url) {
        fields[AWAITING_MANUAL_CHECK] = true;
        if (!FORCE_LLM) {
          return mkReply(
            conv,
            fields,
            `Entiendo. Te comparto el instructivo (${manual.model || "tu modelo"}):

    📄 ${manual.url}

    Revisa "Solución de problemas". Si sigue igual, dime.`,
            "FAQ",
          );
        }
        hints.push("SEND_MANUAL_TROUBLESHOOT");
        conv.state = "FAQ";
        handled = true;
      } else if (!fields.producto) {
        fields.__lastAsked = "producto";
        if (!FORCE_LLM) {
          return mkReply(
            conv,
            fields,
            "Entiendo, lamento el problema. ¿Qué producto es? (plancha, ventilador, parrilla, licuadora, purificador)",
            "INTAKE",
          );
        }
        hints.push("ASK_PRODUCT");
        conv.state = "INTAKE";
        handled = true;
      } else if (!fields.modelo) {
        fields.__lastAsked = "modelo";
        if (!FORCE_LLM) {
          return mkReply(
            conv,
            fields,
            `Para enviarte el instructivo de tu ${fields.producto}, ¿me dices el modelo? (ej: ALPHA DUO, ARIEL, BLAZE)`,
            "INTAKE",
          );
        }
        hints.push("ASK_MODEL");
        conv.state = "INTAKE";
        handled = true;
      } else {
        const miss = missingRequired("SUPPORT", fields);
        if (miss.length > 0) {
          if (!FORCE_LLM) {
            return mkReplyMissing(conv, fields, "SUPPORT", miss, "Para ayudarte, necesito:");
          }
          hints.push("ASK_SUPPORT_MISSING");
          fields.__lastAsked = miss[0];
          conv.state = "INTAKE";
          handled = true;
        }
      }
    }

    // ─── MANUAL REQUEST ───
    if (!handled && looksLikeManualRequest(raw) && manual?.url) {
      if (!FORCE_LLM) {
        return mkReply(conv, fields, `Aquí tienes el instructivo (${manual.model || ""}):

    📄 ${manual.url}`, "FAQ");
      }
      hints.push("SEND_MANUAL");
      conv.state = "FAQ";
      handled = true;
    }

    // ─── WARRANTY REQUEST ───
    if (!handled && /\\bgarant[ií]a\\b/.test(norm(raw))) {
      if (!fields[OFFERED_SERVICE_CENTERS]) {
        fields[OFFERED_SERVICE_CENTERS] = true;
        if (!FORCE_LLM) {
          return mkReply(
            conv,
            fields,
            `Con gusto. Primero, verifica si hay un centro de servicio cerca:
    🔗 ${SERVICE_CENTER_URL}

    Si no hay uno cercano, dime y lo tramitamos por aquí.`,
            "FAQ",
          );
        }
        hints.push("OFFER_SERVICE_CENTERS");
        conv.state = "FAQ";
        handled = true;
      } else {
        if (!FORCE_LLM) {
          return startWarrantyIntake(conv, fields);
        }
        fields[FLOW_FLAG] = "WARRANTY";
        if (fields.problema && !fields.motivo) fields.motivo = fields.problema;
        hints.push("START_WARRANTY_INTAKE");
        conv.state = "INTAKE";
        handled = true;
      }
    }

    /* ═══════ LLM PLANNER (contingencias) ═══════ */

    let kb: { best: { body: string; kbId: string; title: string } | null; score: number } | null = null;
    try {
      const kbRes = await kbSearch(raw);
      kb = { best: kbRes.best || null, score: kbRes.score || 0 };
    } catch {
      kb = { best: null, score: 0 };
    }

    conv.fields = fields;
    const flow = activeFlowFrom(fields);
    const missing = missingRequired(flow, fields);

    const plan = await llmPlanCc({
      inbound,
      conv,
      nowIso: new Date().toISOString(),
      baseUrl: BASE_URL,
      serviceCenterUrl: SERVICE_CENTER_URL,
      phoneNumber: PHONE_NUMBER,
      phoneHours: PHONE_HOURS,
      manual,
      kb: kb?.best ? { kbId: kb.best.kbId, title: kb.best.title, body: kb.best.body, score: kb.score } : null,
      activeFlow: flow,
      missingRequired: missing,
      hints,
      lastAsked: String(fields.__lastAsked || ""),
    });

    // overrides duros del protocolo (por seguridad)
    if (forcedCreateTicket) plan.createTicket = true;
    if (forcedHandoffReason) plan.handoff = { reason: forcedHandoffReason };

    return executePlan({
      inbound,
      conv: { ...conv, fields },
      plan,
      baseUrl: BASE_URL,
      serviceCenterUrl: SERVICE_CENTER_URL,
      humanPhone: PHONE_NUMBER,
      humanHours: PHONE_HOURS,
    });

  } catch (e: any) {
    console.error("[ccBotCore] error", String(e?.message || e));

    // Intento de respuesta 100% IA incluso ante error
    try {
      const flow = activeFlowFrom(fields);
      const miss = missingRequired(flow, fields);

      const plan = await llmPlanCc({
        inbound,
        conv: { ...conv, fields },
        nowIso: new Date().toISOString(),
        baseUrl: BASE_URL,
        serviceCenterUrl: SERVICE_CENTER_URL,
        phoneNumber: PHONE_NUMBER,
        phoneHours: PHONE_HOURS,
        manual: null,
        kb: null,
        activeFlow: flow,
        missingRequired: miss,
        hints: [...hints, "ERROR_FALLBACK"],
        lastAsked: String(fields.__lastAsked || ""),
      });

      // En fallback por error, NO crear ticket ni handoff automático
      plan.createTicket = false;
      plan.handoff = null;

      return executePlan({
        inbound,
        conv: { ...conv, fields },
        plan,
        baseUrl: BASE_URL,
        serviceCenterUrl: SERVICE_CENTER_URL,
        humanPhone: PHONE_NUMBER,
        humanHours: PHONE_HOURS,
      });
    } catch {
      // último recurso
      return mkReply(conv, fields, "Disculpa, tuve un problema. ¿En qué te puedo ayudar?", conv.state || "FAQ");
    }
  }
}

/* ═══════════════════════════════════════════
   RESPONSE HELPERS
   ═══════════════════════════════════════════ */

function mkReply(conv: ConversationState, fields: Record<string, any>, text: string, nextState?: ConversationState["state"]): BotResult {
  const state = nextState || conv.state || "FAQ";
  const flow = activeFlowFrom(fields);
  const missing = state === "INTAKE" ? missingRequired(flow, fields) : [];
  return {
    actions: [{ type: "reply", text }],
    nextState: { state, lockMode: conv.lockMode, fields, missing, turnCount: conv.turnCount + 1 },
  };
}

function mkReplyMissing(conv: ConversationState, fields: Record<string, any>, flow: Flow, missing: string[], intro: string): BotResult {
  fields.__lastAsked = missing[0];
  const text = `${intro}\n\n${prettyMissing(flow, missing)}\n\nPuedes enviarme todo en un solo mensaje o dato por dato.`;
  return mkReply(conv, fields, text, "INTAKE");
}

function mkSummary(conv: ConversationState, fields: Record<string, any>, flow: Flow, intro: string): BotResult {
  const dir = formatAddress(fields);
  let summary: string;
  if (flow === "WARRANTY") {
    summary = [intro, "",
      `• Nombre: ${fields.nombre || "-"}`,
      `• Correo: ${fields.correo || "-"}`,
      `• Fecha de compra: ${fields.fecha_compra || "-"}`,
      `• Lugar de compra: ${fields.lugar_compra || "-"}`,
      `• Modelo: ${fields.modelo || "-"}`,
      `• Motivo: ${fields.motivo || "-"}`,
      `• Dirección: ${dir || "-"}`,
      "", "¿Está correcto? Si algo está mal, dime qué dato y cómo debe quedar.",
    ].join("\n");
  } else {
    summary = [intro, "",
      `• Producto: ${fields.producto || "-"}`,
      `• Modelo: ${fields.modelo || "-"}`,
      `• Problema: ${fields.problema || "-"}`,
      "", "¿Está correcto?",
    ].join("\n");
  }
  return mkReply(conv, fields, summary, "CONFIRM");
}

function startWarrantyIntake(conv: ConversationState, fields: Record<string, any>): BotResult {
  fields[FLOW_FLAG] = "WARRANTY";
  if (fields.problema && !fields.motivo) fields.motivo = fields.problema;
  const miss = missingRequired("WARRANTY", fields);
  if (miss.length === 0) {
    return mkSummary(conv, fields, "WARRANTY", "Tengo los datos para tu garantía:");
  }
  return mkReplyMissing(conv, fields, "WARRANTY", miss, "Para tramitar tu garantía necesito:");
}

function buildTicketPayload(flow: Flow, fields: Record<string, any>) {
  const dir = formatAddress(fields);
  if (flow === "SUPPORT") {
    return { flow, title: `${fields.producto || ""} - ${fields.problema || ""}`.trim(), description: `Producto: ${fields.producto}\nModelo: ${fields.modelo}\nProblema: ${fields.problema}` };
  }
  return { flow, title: `Garantía - ${fields.modelo || ""}`.trim(), description: `Nombre: ${fields.nombre}\nCorreo: ${fields.correo}\nFecha: ${fields.fecha_compra}\nLugar: ${fields.lugar_compra}\nModelo: ${fields.modelo}\nMotivo: ${fields.motivo}\nDirección: ${dir}` };
}
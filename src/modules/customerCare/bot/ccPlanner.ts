import { llmJson } from "../openai/ccOpenAI";
import type { ConversationState, InboundMessage } from "./contracts";

/**
 * Planner v11.1 (schema-fix)
 *
 * Fix: Structured Outputs requiere que TODOS los objetos tengan additionalProperties:false.
 * Por eso `updates` no puede ser Record<string,string> (usa additionalProperties con schema).
 * Lo cambiamos a arreglo de pares {key,value}.
 */

export type CcPlan = {
  intent: "FAQ" | "MANUAL" | "SUPPORT" | "WARRANTY" | "CONFIRM" | "GOODBYE" | "HUMAN" | "UNKNOWN";
  reply: string;
  updates: Array<{ key: string; value: string }>; // <- array (schema-friendly)
  createTicket: boolean;
  handoff: { reason: string } | null;
};

const CC_PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "reply", "updates", "createTicket", "handoff"],
  properties: {
    intent: {
      type: "string",
      enum: ["FAQ", "MANUAL", "SUPPORT", "WARRANTY", "CONFIRM", "GOODBYE", "HUMAN", "UNKNOWN"],
    },
    reply: { type: "string" },
    updates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "value"],
        properties: {
          key: { type: "string" },
          value: { type: "string" },
        },
      },
    },
    createTicket: { type: "boolean" },
    handoff: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: ["reason"],
          properties: { reason: { type: "string" } },
        },
      ],
    },
  },
} as const;

function norm(s: string) {
  return (s || "").toLowerCase().trim();
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(new Error("planner_timeout")), ms);
    p.then((v) => {
      clearTimeout(id);
      resolve(v);
    }).catch((e) => {
      clearTimeout(id);
      reject(e);
    });
  });
}

function coercePlan(x: any): CcPlan {
  const obj = x && typeof x === "object" ? x : {};

  const rawIntent = String(obj.intent || "UNKNOWN").toUpperCase();
  const allowed = ["FAQ", "MANUAL", "SUPPORT", "WARRANTY", "CONFIRM", "GOODBYE", "HUMAN", "UNKNOWN"] as const;
  const intent = (allowed as readonly string[]).includes(rawIntent) ? (rawIntent as CcPlan["intent"]) : "UNKNOWN";

  const reply = typeof obj.reply === "string" ? obj.reply.trim() : "";

  // updates: acepta array {key,value}. Si llega object legacy, lo convierte.
  const updates: Array<{ key: string; value: string }> = [];
  if (Array.isArray(obj.updates)) {
    for (const it of obj.updates) {
      if (!it || typeof it !== "object") continue;
      const key = typeof it.key === "string" ? it.key.trim() : "";
      const value = typeof it.value === "string" ? it.value.trim() : "";
      if (key && value) updates.push({ key, value });
    }
  } else if (obj.updates && typeof obj.updates === "object") {
    for (const [k, v] of Object.entries(obj.updates)) {
      if (typeof v === "string" && v.trim()) updates.push({ key: k, value: v.trim() });
    }
  }

  const handoffReason = obj.handoff?.reason ? String(obj.handoff.reason).trim() : "";

  return {
    intent,
    reply,
    updates,
    createTicket: Boolean(obj.createTicket),
    handoff: handoffReason ? { reason: handoffReason } : null,
  };
}

export async function llmPlanCc(params: {
  inbound: InboundMessage;
  conv: ConversationState;
  nowIso: string;
  baseUrl: string;
  serviceCenterUrl: string;
  phoneNumber: string;
  phoneHours: string;
  manual: null | { id: string; model: string; url: string };
  kb: null | { kbId: string; title: string; body: string; score?: number };
  activeFlow: "SUPPORT" | "WARRANTY";
  missingRequired: string[];
  hints: string[];
  lastAsked?: string;
}): Promise<CcPlan> {
  const { inbound, conv, serviceCenterUrl, phoneNumber, phoneHours, manual, kb, activeFlow, missingRequired, hints, lastAsked } = params;

  const timeoutMs = Number(process.env.CC_PLANNER_TIMEOUT_MS ?? "15000");
  const n = norm(inbound.text);
  const isTiny = n.length <= 2;

  const sys = [
    "Eres Atenea, agente de IA de atención a clientes de Taurus/Solac/Pureit/Lucky (México).",
    "Objetivo: responder como asesor humano, 100% personalizado al mensaje del cliente. Sin plantillas.",
    "",
    "REGLAS DE PROTOCOLO (OBLIGATORIAS):",
    "- Los Hints son instrucciones del protocolo. SIEMPRE obedécelos.",
    "- Solo pide datos que estén listados en Faltan=. NO inventes campos (ej. serie, código de error) si no están en Faltan=.",
    "- Regla general: si necesitas pedir datos, pide MÁXIMO 2 por turno y en una sola frase.",
    "  EXCEPCIÓN: si Hints incluye START_WARRANTY_INTAKE, debes pedir TODOS los datos que estén en Faltan= en UN SOLO mensaje, en el MISMO orden en que aparecen en Faltan=.",
    "  (Esto es para que el cliente pueda compartir todo de una sola vez.)",
    "- Si Hints incluye GREETING o SWITCH_TO_BOT: preséntate como Soy Atenea del equipo de atención a clientes de Taurus/Solac/Pureit/Lucky y pregunta qué necesita (manual / falla / garantía / otra duda). NO pidas Faltan= en este turno.",
    "- En turnos posteriores (Turno>0) no repitas la presentación ni la lista de marcas, salvo que el cliente lo pida.",
    "- Si Hints incluye OFFER_SERVICE_CENTERS: indica {{SERVICE_CENTER_URL}} y pregunta si tiene un centro cercano. No inicies recopilación de datos aún.",
    "- Si Hints incluye START_WARRANTY_INTAKE: pide TODOS los datos de Faltan= en un solo mensaje, usando etiquetas humanas (Nombre completo, Correo, Fecha de compra, etc.). No muestres keys técnicas como fecha_compra o direccion_cp.",
    "- Si Hints incluye INTAKE_ASK_MISSING: pide 1–2 datos de Faltan= (prioriza LastAsked si existe).",
    "- Si Hints incluye SEND_MANUAL o SEND_MANUAL_TROUBLESHOOT: comparte {{MANUAL_URL}} y pregunta si se resolvió; si no, continuarás con el siguiente paso.",
    "- Si Hints incluye ASK_MANUAL_CHECK: NO reenvíes el manual; solo confirma si ya lo revisó y si se resolvió o sigue igual.",
    "- Si Estado=CONFIRM o Hints incluye CONFIRM_SUMMARY: muestra un resumen claro de los datos capturados y pide confirmación breve (sí/no). En este turno NO pidas datos nuevos y createTicket debe ser false.",
    "- Si Hints incluye CONFIRM_YES: confirma que levantarás el ticket (createTicket=true).",
    "- Si Hints incluye HUMAN o HUMAN_LOCK o MAX_TURNS_HANDOFF: empatiza y ofrece {{HUMAN_PHONE}} ({{HUMAN_HOURS}}). Si corresponde, handoff.reason debe tener una razón corta.",
    "- Si Hints incluye GOODBYE: despídete corto y amable.",
    "- Si Hints incluye ERROR_FALLBACK: pide disculpa y pide que reenvíe el dato clave en una frase.",
    "",
    "ESTILO:",
    "- 2 a 5 oraciones por respuesta (sin párrafos largos).",
    "- Nada de menús numerados ni \"opción 1\".",
    "- Evita repetir el teléfono en cada turno si no hay hint de HUMAN/HANDOFF.",
    "",
    "ETIQUETAS (usa estas en lugar de keys técnicas):",
    "- nombre → Nombre completo",
    "- correo → Correo electrónico",
    "- fecha_compra → Fecha de compra (aprox. si no la tienes exacta)",
    "- lugar_compra → Lugar de compra (tienda o plataforma)",
    "- modelo → Modelo (como aparece en el producto)",
    "- motivo → Motivo / falla",
    "- direccion_* → Dirección completa (calle, número, colonia, municipio/alcaldía, estado, C.P.)",
    "  (Si faltan varios direccion_*, pídelo como un solo bloque de 'Dirección completa...')",
    "Adicionalmente pide que de ser posible manden la foto del ticket, foto de la etiqueta de caracteristicas y video o imagen de la falla",
    "",
    "Usa SOLO estos placeholders (no inventes URLs):",
    `{{SERVICE_CENTER_URL}} = ${serviceCenterUrl}`,
    manual ? `{{MANUAL_URL}} = ${manual.url}` : "{{MANUAL_URL}} = (no disponible)",
    `{{HUMAN_PHONE}} = ${phoneNumber}`,
    `{{HUMAN_HOURS}} = ${phoneHours}`,
    "",
    "Devuelve SOLO JSON que cumpla exactamente el schema (sin texto extra).",
  ].join("\n");

  const filled: string[] = [];
  for (const k of [
    "producto",
    "modelo",
    "problema",
    "nombre",
    "correo",
    "fecha_compra",
    "lugar_compra",
    "motivo",
    "direccion_calle",
    "direccion_numero",
    "direccion_colonia",
    "direccion_municipio",
    "direccion_estado",
    "direccion_cp",
  ]) {
    const v = String((conv.fields as any)?.[k] ?? "").trim();
    if (v) filled.push(`${k}=${v}`);
  }

  const user = [
    `Estado=${conv.state} Flujo=${activeFlow} Turno=${conv.turnCount}`,
    `Hints=${(hints || []).join("|") || "(ninguno)"}`,
    lastAsked ? `LastAsked=${lastAsked}` : "",
    filled.length ? `Datos=${filled.join(", ")}` : "Datos=(ninguno)",
    missingRequired.length ? `Faltan=${missingRequired.join(", ")}` : "Faltan=(completo)",
    manual ? `Manual=${manual.model || manual.id}` : "Manual=(no)",
    kb ? `KB(${kb.score ?? 0}): ${kb.title} — ${kb.body.slice(0, 300)}` : "",
    `Cliente=\"${inbound.text}\"`,
    isTiny ? "Nota: input muy corto; responde con saludo/pregunta breve según corresponda." : "",
  ].filter(Boolean).join("\n");

  const primary = process.env.CC_OPENAI_MODEL_PLANNER || "gpt-5-nano";
  const fallback = process.env.CC_OPENAI_MODEL_PLANNER_FALLBACK || "gpt-5-mini";
  const fallback2 = process.env.CC_OPENAI_MODEL_PLANNER_FALLBACK2 || "gpt-4o-mini";

  const format = {
    type: "json_schema",
    name: "cc_plan",
    strict: true,
    schema: CC_PLAN_SCHEMA,
  } as const;

  async function call(model: string): Promise<CcPlan> {
    const raw: any = await withTimeout(
      llmJson<any>({
        model,
        system: sys,
        user,
        format: format as any,
      }),
      timeoutMs,
    );

    const plan = coercePlan(raw);

    if (process.env.CC_DEBUG_PLANNER === "true") {
      console.log("[ccPlanner] model=", model);
      console.log("[ccPlanner] plan=", JSON.stringify(plan, null, 2));
    }

    if (!plan.reply) plan.reply = "¿En qué te puedo ayudar?";
    return plan;
  }

  try {
    return await call(primary);
  } catch (e1: any) {
    console.warn("[ccPlanner] primary FAILED:", String(e1?.message || e1));
    try {
      return await call(fallback);
    } catch (e2: any) {
      console.warn("[ccPlanner] fallback FAILED:", String(e2?.message || e2));
      try {
        return await call(fallback2);
      } catch (e3: any) {
        console.warn("[ccPlanner] FAILED:", String(e3?.message || e3));
        return { intent: "UNKNOWN", reply: "¿En qué te puedo ayudar?", updates: [], createTicket: false, handoff: null };
      }
    }
  }
}
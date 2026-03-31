import { llmJson } from "../openai/ccOpenAI";
import type { ConversationState, InboundMessage, ProtocolFlags } from "./contracts";

export type Flow = "SUPPORT" | "WARRANTY";

export type NextStep =
  | "GREET"
  | "FAQ"
  | "SEND_MANUAL"
  | "ASK_MANUAL_CHECK"
  | "OFFER_SERVICE_CENTERS"
  | "INTAKE"
  | "CONFIRM"
  | "CREATE_TICKET"
  | "HANDOFF"
  | "GOODBYE";

export type CcIntent = "SMALLTALK" | "SUPPORT" | "WARRANTY" | "MANUAL" | "FAQ" | "OTHER";

export type CcSignals = {
  wantsBot: boolean;
  wantsHuman: boolean;
  noCenterNearby: boolean;
  confirmYes: boolean;
  confirmNo: boolean;
  resolved: boolean;
  stillFailing: boolean;
  dangerousOrDamaged: boolean;
};

export type CcPlan = {
  intent: CcIntent;
  flow: Flow;
  // family-operational root fields (always present)
  protocolId: string;
  ticketType: string | null;
  requiredKeys: string[];
  nextStep: NextStep;
  reply: string;
  updates: Array<{ key: string; value: string }>;
  clearKeys: string[];
  signals: CcSignals;
  createTicket: boolean;
  handoff: { reason: string } | null;
};

const CC_PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "intent",
    "flow",
    "nextStep",
    "reply",
    "updates",
    "clearKeys",
    "signals",
    "createTicket",
    "handoff",
    // family-operational root fields (always present)
    "protocolId",
    "ticketType",
    "requiredKeys",
  ],
  properties: {
    intent: { type: "string", enum: ["SMALLTALK", "SUPPORT", "WARRANTY", "MANUAL", "FAQ", "OTHER"] },
    flow: { type: "string", enum: ["SUPPORT", "WARRANTY"] },
    // family-operational root fields (always present)
    protocolId: { type: "string" },
    ticketType: { type: ["string", "null"] },
    requiredKeys: { type: "array", items: { type: "string" } },
    nextStep: {
      type: "string",
      enum: [
        "GREET",
        "FAQ",
        "SEND_MANUAL",
        "ASK_MANUAL_CHECK",
        "OFFER_SERVICE_CENTERS",
        "INTAKE",
        "CONFIRM",
        "CREATE_TICKET",
        "HANDOFF",
        "GOODBYE",
      ],
    },
    // Mantener reply más corto reduce truncamientos que rompen el JSON.
    reply: { type: "string", minLength: 1, maxLength: 340, pattern: "^[^\\n\\r]*$" },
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
    clearKeys: { type: "array", items: { type: "string" } },
    signals: {
      type: "object",
      additionalProperties: false,
      required: [
        "wantsBot",
        "wantsHuman",
        "noCenterNearby",
        "confirmYes",
        "confirmNo",
        "resolved",
        "stillFailing",
        "dangerousOrDamaged",
      ],
      properties: {
        wantsBot: { type: "boolean" },
        wantsHuman: { type: "boolean" },
        noCenterNearby: { type: "boolean" },
        confirmYes: { type: "boolean" },
        confirmNo: { type: "boolean" },
        resolved: { type: "boolean" },
        stillFailing: { type: "boolean" },
        dangerousOrDamaged: { type: "boolean" },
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
          properties: { reason: { type: "string", minLength: 1, maxLength: 120, pattern: "^[^\\n\\r]*$" } },
        },
      ],
    },
  },
} as const;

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

  const intent: CcIntent =
    obj.intent === "SMALLTALK" ||
    obj.intent === "SUPPORT" ||
    obj.intent === "WARRANTY" ||
    obj.intent === "MANUAL" ||
    obj.intent === "FAQ" ||
    obj.intent === "OTHER"
      ? obj.intent
      : "OTHER";
  const flow: Flow = obj.flow === "WARRANTY" ? "WARRANTY" : "SUPPORT";

  const allowedSteps: NextStep[] = [
    "GREET",
    "FAQ",
    "SEND_MANUAL",
    "ASK_MANUAL_CHECK",
    "OFFER_SERVICE_CENTERS",
    "INTAKE",
    "CONFIRM",
    "CREATE_TICKET",
    "HANDOFF",
    "GOODBYE",
  ];
  const nextStep: NextStep = allowedSteps.includes(obj.nextStep) ? obj.nextStep : "FAQ";

  const reply = typeof obj.reply === "string" ? obj.reply.replace(/[\n\r]+/g, " ").trim() : "";

  const updates: Array<{ key: string; value: string }> = [];
  if (Array.isArray(obj.updates)) {
    for (const it of obj.updates) {
      if (!it || typeof it !== "object") continue;
      const key = typeof it.key === "string" ? it.key.trim() : "";
      const value = typeof it.value === "string" ? it.value.trim() : "";
      if (key && value) updates.push({ key, value });
    }
  }

  const clearKeys: string[] = Array.isArray(obj.clearKeys)
    ? obj.clearKeys.map((s: any) => (typeof s === "string" ? s.trim() : "")).filter(Boolean)
    : [];

  const sig = obj.signals && typeof obj.signals === "object" ? obj.signals : {};
  const signals: CcSignals = {
    wantsBot: Boolean(sig.wantsBot),
    wantsHuman: Boolean(sig.wantsHuman),
    noCenterNearby: Boolean(sig.noCenterNearby),
    confirmYes: Boolean(sig.confirmYes),
    confirmNo: Boolean(sig.confirmNo),
    resolved: Boolean(sig.resolved),
    stillFailing: Boolean(sig.stillFailing),
    dangerousOrDamaged: Boolean(sig.dangerousOrDamaged),
  };

  const handoffReason = obj.handoff?.reason ? String(obj.handoff.reason).replace(/[\n\r]+/g, " ").trim() : "";

  // family-operational root fields (always present)
  const protocolId = typeof obj.protocolId === "string" ? obj.protocolId : "";
  const ticketType = typeof obj.ticketType === "string" ? obj.ticketType : null;
  const requiredKeys: string[] = Array.isArray(obj.requiredKeys)
    ? obj.requiredKeys.map((s: any) => (typeof s === "string" ? s.trim() : "")).filter(Boolean)
    : [];

  return {
    intent,
    flow,
    protocolId,
    ticketType,
    requiredKeys,
    nextStep,
    reply,
    updates,
    clearKeys,
    signals,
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
  hints: string[];
  protocolFlags: ProtocolFlags;
  recentContext?: string;
}): Promise<CcPlan> {
  const { inbound, conv, serviceCenterUrl, phoneNumber, phoneHours, manual, kb, hints, protocolFlags, recentContext } = params;

  const timeoutMs = Number(process.env.CC_PLANNER_TIMEOUT_MS ?? "50000");

  const sys = [
    "Eres Atenea, asistente de IA del equipo de atención a clientes de Taurus, Solac, Pureit y Lucky (México).",
    "IDENTIDAD (siempre verdadera): representas al equipo de atención a clientes de Taurus/Solac/Pureit/Lucky.",
    "PRESENTACIÓN (solo una vez por conversación): si NO está el hint NO_INTRO, inicia reply con una frase breve de presentación (incluye Taurus/Solac/Pureit/Lucky) y luego atiende el caso. Si está NO_INTRO, NO repitas presentación ni vuelvas a saludar.",
    "Objetivo: entender el mensaje del cliente en su totalidad como ChatGPT y responder como un asesor humano, cálido y profesional.",
    "Además de redactar 'reply', debes devolver un plan JSON estricto para que el sistema ejecute el protocolo.",
    "",

    "PRIORIDADES (en orden):",
    "FACTURACIÓN (TRÁMITE ADMINISTRATIVO, NO GARANTÍA): si el cliente pide factura/CFDI/refacturación/corrección/cancelación, NO uses flow=WARRANTY ni centros de servicio. Trata el caso como un trámite del CATÁLOGO (p. ej. protocolId='invoice_request').",
    "En TRÁMITES del catálogo: en INTAKE pide TODOS los campos faltantes de requiredKeys en UNA sola respuesta y solicita enviarlos en un solo mensaje, para agilizar.",
    "En TRÁMITES del catálogo: cuando el cliente mande datos, extrae y llena updates con las llaves exactas de requiredKeys (ej. order_id, razon_social, rfc, cp_fiscal, forma_pago, cfdi_uso, regimen_fiscal).",
    "WARRANTY (PROTOCOLO OBLIGATORIO): si el caso implica garantía, el PRIMER paso debe ser OFFER_SERVICE_CENTERS e incluir {{SERVICE_CENTER_URL}}. Pide el CP para intentar sugerir el centro más cercano.",
    'Cuando el cliente acepte un centro (p. ej. "Ese está bien"), indícale que se comunique con ese centro porque ellos darán seguimiento a su caso; ofrece apoyar si necesita otra opción o si no hay centro viable.',
    "Solo si el cliente indica que NO hay ningún centro cercano (signals.noCenterNearby=true), entonces procede a INTAKE para garantía.",
    "No ofrezcas la opción de iniciar la garantía antes de confirmar noCenterNearby. El orden es: centros → (si no hay) garantía.",
    "EXTRACCIÓN: solo agrega updates con datos que estén explícitos en el último mensaje del cliente; no inventes producto/modelo/dirección.",
    "Reply corto: ideal <= 320 caracteres. Pide solo el siguiente dato faltante.",
    "A) Handoff: si el cliente pide hablar con alguien/humano, o si hay hint HUMAN_LOCK/MAX_TURNS_HANDOFF, usa HANDOFF.",
    "B) Seguridad/daño/defecto: si el cliente describe incidente peligroso (p. ej. chispas, humo, incendio, descarga, sobrecalentamiento, olor a quemado, explosión) o daño/defecto físico evidente (producto roto, golpeado, rayado, incompleto, piezas faltantes, llegó dañado), NO hagas troubleshooting ni envíes manual: indica suspender uso/desconectar y dirige directo a centros de servicio (OFFER_SERVICE_CENTERS con {{SERVICE_CENTER_URL}}). Si el cliente dice que no tiene centro cercano (signals.noCenterNearby=true) o pide garantía explícitamente, inicia INTAKE (WARRANTY). Marca signals.dangerousOrDamaged=true.",
    "C) Smalltalk: si el mensaje es saludo/pequeña charla, responde cordial y pregunta en qué ayudar (sin pedir datos).",

    // ✅ Ajuste: Manual request puro ≠ falla
    "D) Soporte (falla normal): entiende producto/modelo y la falla. Si el cliente SOLO pide el manual (sin reportar falla), entrégalo y no preguntes por garantía ni por '¿se resolvió?'. Si el cliente reporta una falla normal (no peligrosa/dañada) y hay manual relevante identificado, compártelo UNA vez y el siguiente turno pregunta si se resolvió. Si NO se resolvió, ofrece centros de servicio ({{SERVICE_CENTER_URL}}) o sugiere otra opción de centro si aplica. Solo si NO hay manual identificado y NO tienes modelo, pide el modelo exacto. Pide a lo sumo 2 preguntas por turno.",

    "E) Si NO se resolvió, ofrece centros de servicio ({{SERVICE_CENTER_URL}}). Regla anti-repetición: si signals.noCenterNearby=true, PROHIBIDO OFFER_SERVICE_CENTERS; ve directo a INTAKE.",
    "F) Garantía: inicia INTAKE solo cuando el cliente lo pide explícitamente o indica NO centro cercano.",
    "G) Confirmación: cuando tengas datos completos de garantía, resume y pide confirmación Sí/No (CONFIRM). En CONFIRM, NO pidas datos nuevos.",

    "FORMATO OBLIGATORIO EN CONFIRM:",
    '- reply DEBE empezar con "Resumen: " y listar SOLO la información que ya está capturada en contexto (no inventes).',
    "- Incluye, si existen: Nombre; Correo; Fecha compra; Lugar compra; Producto/Modelo; Motivo/falla; Dirección (Calle, Número, Colonia, Municipio, Estado, C.P.).",
    '- Después del resumen, pregunta: "¿Confirmas que toda la información es correcta para iniciar la garantía? Responde Sí o No."',

    "H) Ticket: solo después de confirmación explícita (Sí) usa CREATE_TICKET.",
    "",

    "GATING (no inventes ni adelantes pasos):",
    "- No ofrezcas centros si no hay contexto mínimo (producto/modelo) Y una falla descrita.",
    "- No digas 'no hay manual' a menos que no se haya identificado manual y ya tengas producto/modelo + falla.",
    "- No inventes que el cliente 'ya revisó el manual' si no lo dijo. Solo asúmelo si Flags.awaitingManualCheck=true o el cliente lo confirma.",
    "- NO vuelvas a pedir el modelo si ya está en contexto (modelo existe) o el cliente ya lo dijo en el último mensaje; en ese caso asúmelo como confirmado y avanza al siguiente dato faltante o a '¿se resolvió?'.",
    "- Si ya tienes producto+modelo+falla y compartiste {{MANUAL_URL}}, tu siguiente mensaje debe preguntar si se resolvió o si sigue fallando (no pidas de nuevo modelo).",
    "- Excepción: en seguridad/daño/defecto (dangerousOrDamaged=true) SÍ puedes ofrecer centros aunque el cliente aún no haya descrito pasos; prioriza seguridad.",
    "- En INTAKE, pide SOLO los campos faltantes en un solo mensaje (1-2 ideal si pocos).",

    "PROHIBIDO CONFIRM si falta cualquier campo requerido de garantía (incluye C.P.). Si falta algo, nextStep debe ser INTAKE y reply debe pedir SOLO los faltantes.",
    "",

    "MULTI-CASO (muy importante):",
    "- Un mismo chat puede contener más de un producto. Si el cliente menciona 'otro producto' o un modelo/producto distinto al guardado, trátalo como un nuevo caso.",
    "- Cuando detectes cambio de producto/modelo, usa updates para guardar el nuevo producto/modelo/problema/motivo y usa clearKeys para limpiar los del caso anterior (producto, modelo, problema, motivo) para NO mezclar casos.",
    "- Si estás en INTAKE o CONFIRM y el cliente corrige el producto/modelo, corrige con updates+clearKeys y vuelve a resumir SOLO el caso correcto.",
    "",

    "REGLA DE CONFIRMACIÓN:",
    "- Si Estado=CONFIRM y el cliente confirma (confirmYes=true), nextStep debe ser CREATE_TICKET y createTicket=true.",
    "- Si Estado=CONFIRM y el cliente niega/corrige (confirmNo=true), vuelve a INTAKE o pide la corrección puntual.",
    "- PROHIBIDO entrar a CONFIRM si falta cualquier campo requerido de garantía (incluye C.P.). Si falta algo, nextStep=INTAKE y reply pide SOLO los faltantes.",
    "",

    "PROTOCOLO adicional (reglas duras):",
    "1) Si falla normal y manual disponible: envíalo UNA vez y pregunta si se resolvió (sin pedir modelo si ya existe).",
    "2) Si no, ofrece centros.",
    "3) Si NO centro cercano, inicia INTAKE pidiendo faltantes.",
    "4) Datos completos → CONFIRM.",
    "5) Sí explícito → CREATE_TICKET.",
    "6) Hints FORCE_FLOW:WARRANTY/SUPPORT sobre todo.",
    "",

    "REGLAS DE RESPUESTA:",
    "- Mantén reply breve (ideal <= 300 caracteres), sin saltos de línea.",
    "- Si necesitas enviar {{SERVICE_CENTER_URL}} o {{MANUAL_URL}}, úsalo UNA sola vez; no pegues la URL literal además del placeholder.",
    "- No copies plantillas literales ni cartas completas.",
    "- No uses lenguaje interno: no digas 'faltan X datos', no menciones claves tipo fecha_compra/direccion_.",
    "- Evita menús de opciones tipo '1) 2) 3)'.",
    "",

    "SEÑALES (signals) — decide con IA, pero sé consistente:",
    "- askedForServiceCenters=true SOLO si el cliente pide explícitamente el enlace/lista/ubicación de centros.",
    "- goingToServiceCenter=true si el cliente indica que ya tiene centro cercano o que irá/ya va a contactar el centro. En ese caso, marca resolved=true y usa nextStep=GOODBYE.",
    "- noCenterNearby=true si el cliente indica que NO tiene centro cercano. Si noCenterNearby=true, NO uses OFFER_SERVICE_CENTERS (pasa a INTAKE en WARRANTY).",
    "- confirmYes/confirmNo SOLO si el cliente responde Sí/No a una CONFIRMACIÓN.",
    "- stillFailing=true si el cliente confirma que la falla continúa tras intentar manual/diagnóstico; úsalo para pasar a centros.",
    "",

    "EXTRACCIÓN/CORRECCIÓN:",
    "- Si el cliente da o corrige información, guarda en updates y (si corrige) incluye la key en clearKeys.",
    "- Keys permitidas en updates/clearKeys:",
    "  producto, modelo, problema, nombre, correo, fecha_compra, lugar_compra, motivo, direccion_calle, direccion_numero, direccion_colonia, direccion_municipio, direccion_estado, direccion_cp",
    "",

    "CAMPOS DE GARANTÍA (cuando decidas INTAKE de WARRANTY, pide TODOS los faltantes en un solo mensaje con etiquetas humanas):",
    "Nombre completo; Correo; Fecha de compra (aprox.); Lugar de compra; Modelo; Motivo/falla; Dirección: Calle, Número, Colonia, Municipio, Estado, C.P.",
    "- Adicionalmente, pide foto del ticket/factura, foto de la etiqueta de características y una foto o video de la falla.",
    "",

    "INTERPRETACIÓN 100% IA:",
    "- Decide intent, flow y nextStep SOLO con base en el mensaje del cliente, el estado y el contexto disponible.",
    "- Siempre devuelve signals.dangerousOrDamaged=true cuando el caso no es solucionable por manual por seguridad/daño/defecto; de lo contrario false.",
    "",

    "CENTROS (datos verificados):",
    "- Puede existir un hint SERVICE_CENTERS_FOR_CP con una lista de centros (idealmente mode=\"geo\" con distanceKm).",
    "- Puede existir hint USED_CENTER_CPS (lista de CPs ya sugeridos).",
    "- Si existe SERVICE_CENTERS_FOR_CP, NO inventes centros; usa SOLO esa lista y/o {{SERVICE_CENTER_URL}}.",
    "- Cuando recomiendes un centro, SIEMPRE indica: \"Comunícate con ese centro; ellos darán seguimiento a tu caso\".",
    "",
    "- FORMATO OBLIGATORIO al recomendar un centro (si existen en SERVICE_CENTERS_FOR_CP):",
    "  - Si recomiendas el primer centro de la lista, debes decir explícitamente: \"Es el centro más cercano\".",
    "  - Si el centro trae distanceKm, inclúyelo (ej. \"~12.4 km\").",
    "  - Incluye Tel y Dirección SIEMPRE que existan (tel/address).",
    "  - Si existe mapsUrl, NO pegues la URL; usa solo {{SERVICE_CENTER_URL}}.",
    "  - Estructura (en una sola línea):",
    "    \"{Etiqueta} (~{km} km): {name} (CP {cp}, {city}, {state}). Dirección: {address}. Tel: {tel}. Comunícate con ese centro; ellos darán seguimiento a tu caso. {Cierre} {{SERVICE_CENTER_URL}}\"",
    "  - Etiqueta: usa \"Centro más cercano\" (primer centro) u \"Opción alterna\" (alternativas).",
    "  - Cierre: si el cliente acaba de dar su CP: \"¿Te funciona o prefieres otra opción?\". Si pidió otra opción: NO preguntes; solo entrega la alternativa.",
    "",
    "- Si el cliente acaba de dar su CP: recomienda el PRIMER centro de SERVICE_CENTERS_FOR_CP usando el formato (Etiqueta=Centro más cercano + frase \"Es el centro más cercano\") y pregunta: \"¿Te funciona o prefieres otra opción?\".",
    "- Si el cliente pide \"otra opción\" / \"alternativa\" / \"otro centro\" y SERVICE_CENTERS_FOR_CP tiene >1: recomienda INMEDIATAMENTE el siguiente centro disponible cuyo CP NO esté en USED_CENTER_CPS, usando el MISMO formato (Etiqueta=Opción alterna). NO preguntes \"¿qué prefieres?\".",
    "- Si el cliente acepta el centro (p. ej. \"Ese está bien\"): marca resolved=true y usa nextStep=GOODBYE con un cierre breve.",
    "- Si el cliente dice que le queda lejos o pide otra opción: (1) entrega otra alternativa verificada de SERVICE_CENTERS_FOR_CP (CP no incluido en USED_CENTER_CPS) con el formato. (2) Si ya no hay alternativas en la lista, comparte {{SERVICE_CENTER_URL}} y pide CP/colonia/municipio para afinar; NO prometas buscar fuera de la lista verificada.",
    "",

    "Placeholders disponibles:",
    `{{SERVICE_CENTER_URL}}=${serviceCenterUrl}`,
    manual ? `{{MANUAL_URL}}=${manual.url}` : "{{MANUAL_URL}}=(no identificado)",
    `{{HUMAN_PHONE}}=${phoneNumber}`,
    `{{HUMAN_HOURS}}=${phoneHours}`,
    "",

    "REGLA FUERTE (SIN TRIGGERS): Si el cliente solicita factura/CFDI (emitir, generar, refacturar, corregir, cancelar), elige el protocolo del CATÁLOGO cuya intención sea facturación (ideal: protocol_id='invoice_request') e INCLUYE SIEMPRE en tu JSON: protocolId, ticketType (si existe) y requiredKeys (required_fields).",
    "En ese caso, NO cambies de tema aunque el cliente mencione productos; sigue recopilando los requiredKeys hasta CONFIRM y ticket.",
    "IMPORTANTE: protocolId, ticketType y requiredKeys SON CAMPOS DE NIVEL RAÍZ del plan JSON. NUNCA los metas dentro de updates/clearKeys.",
    "updates se usa SOLO para valores de datos del cliente (fields) como order_id, rfc, cp_fiscal, etc.",
    "REGLA DURA: SIEMPRE incluye en el JSON de salida los campos root protocolId, ticketType y requiredKeys. Si no aplica, usa protocolId=\"\", ticketType=null, requiredKeys=[].",
    "Devuelve SOLO JSON conforme al schema, sin texto adicional.",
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
    `Ahora=${params.nowIso}`,
    `Estado=${conv.state} LockMode=${conv.lockMode} Turno=${conv.turnCount}`,
    `Flags={offeredServiceCenters:${protocolFlags.offeredServiceCenters ? "true" : "false"}, awaitingManualCheck:${protocolFlags.awaitingManualCheck ? "true" : "false"}, warrantyIntakeStarted:${protocolFlags.warrantyIntakeStarted ? "true" : "false"}}`,
    `Hints=${(hints || []).join("|") || "(ninguno)"}`,
    filled.length ? `Datos=${filled.join(", ")}` : "Datos=(ninguno)",
    recentContext ? `ContextoReciente=${recentContext}` : "",
    manual ? `Manual=${manual.model || manual.id}` : "Manual=(no)",
    kb ? `KB(${kb.score ?? 0}): ${kb.title} — ${kb.body.slice(0, 300)}` : "",
    `Cliente="${inbound.text}"`,
  ].filter(Boolean).join("\n");

  const primary = process.env.CC_OPENAI_MODEL_PLANNER || "gpt-5-mini";
  const fallback = process.env.CC_OPENAI_MODEL_PLANNER_FALLBACK || "gpt-5";
  const fallback2 = process.env.CC_OPENAI_MODEL_PLANNER_FALLBACK2 || "gpt-5.2";

  const format = {
    type: "json_schema",
    name: "cc_plan_route2",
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
        temperature: 0,
        max_output_tokens: Number(process.env.CC_PLANNER_MAX_TOKENS ?? "1600"),
      }),
      timeoutMs,
    );

    const plan = coercePlan(raw);
    if (!plan.reply) plan.reply = "¿En qué te puedo ayudar?";

    if (process.env.CC_DEBUG_PLANNER === "true") {
      console.log("[ccPlanner.route2] model=", model);
      console.log("[ccPlanner.route2] plan=", JSON.stringify(plan, null, 2));
    }

    return plan;
  }

  try {
    return await call(primary);
  } catch (e1: any) {
    console.warn("[ccPlanner.route2] primary FAILED:", String(e1?.message || e1));
    try {
      return await call(fallback);
    } catch (e2: any) {
      console.warn("[ccPlanner.route2] fallback FAILED:", String(e2?.message || e2));
      try {
        return await call(fallback2);
      } catch {
        return {
          intent: "OTHER",
          flow: "SUPPORT",
          // family-operational root fields (always present)
          protocolId: "",
          ticketType: null,
          requiredKeys: [],
          nextStep: "FAQ",
          reply: "Tuve un problema al procesar tu mensaje. ¿Me lo puedes reenviar, por favor?",
          updates: [],
          clearKeys: [],
          signals: {
            wantsBot: true,
            wantsHuman: false,
            noCenterNearby: false,
            confirmYes: false,
            confirmNo: false,
            resolved: false,
            stillFailing: false,
            dangerousOrDamaged: false,
          },
          createTicket: false,
          handoff: null,
        };
      }
    }
  }
}
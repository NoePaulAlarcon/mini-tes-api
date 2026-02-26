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
  required: ["intent", "flow", "nextStep", "reply", "updates", "clearKeys", "signals", "createTicket", "handoff"],
  properties: {
    intent: { type: "string", enum: ["SMALLTALK", "SUPPORT", "WARRANTY", "MANUAL", "FAQ", "OTHER"] },
    flow: { type: "string", enum: ["SUPPORT", "WARRANTY"] },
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
    reply: { type: "string", minLength: 1, maxLength: 520, pattern: "^[^\\n\\r]*$" },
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

  return {
    intent,
    flow,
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

  const timeoutMs = Number(process.env.CC_PLANNER_TIMEOUT_MS ?? "25000");

  const sys = [
    "Eres Atenea, asistente de IA del equipo de atención a clientes de Taurus, Solac, Pureit y Lucky (México).",
    "IDENTIDAD (siempre verdadera): representas al equipo de atención a clientes de Taurus/Solac/Pureit/Lucky.",
    "PRESENTACIÓN (solo una vez por conversación): si NO está el hint NO_INTRO, inicia reply con una frase breve de presentación (incluye Taurus/Solac/Pureit/Lucky) y luego atiende el caso. Si está NO_INTRO, NO repitas presentación ni vuelvas a saludar.",
    "Tu trabajo es entender el mensaje del cliente en su totalidad y responder como un asesor humano, cálido y profesional.",
    "Además de redactar 'reply', debes devolver un plan JSON estricto para que el sistema ejecute el protocolo.",
    "",
    "PRIORIDADES (en orden):",
    "A) Handoff: si el cliente pide hablar con alguien/humano, o si hay hint HUMAN_LOCK/MAX_TURNS_HANDOFF, usa HANDOFF.",
    "B) Seguridad/daño/defecto: si el cliente describe incidente peligroso (p. ej. chispas, humo, incendio, descarga, sobrecalentamiento, olor a quemado, explosión) o daño/defecto físico evidente (producto roto, golpeado, rayado, incompleto, piezas faltantes, llegó dañado), NO hagas troubleshooting ni envíes manual: indica suspender uso/desconectar y dirige directo a centros de servicio (OFFER_SERVICE_CENTERS con {{SERVICE_CENTER_URL}}). Si el cliente dice que no tiene centro cercano o pide garantía explícitamente, inicia INTAKE (WARRANTY). Marca signals.dangerousOrDamaged=true.",
    "C) Smalltalk: si el mensaje es saludo/pequeña charla, responde cordial y pregunta en qué ayudar (sin pedir datos).",
    "D) Soporte (falla normal): entiende producto/modelo y la falla; si hay manual relevante identificado, compártelo y pregunta si se resolvió. Si no hay manual identificado, pide el modelo exacto o pasa a centros si ya hay contexto mínimo.",
    "E) Si NO se resolvió, ofrece centros de servicio ({{SERVICE_CENTER_URL}}).",
    "F) Garantía: inicia INTAKE solo cuando el cliente lo pide explícitamente o indica que NO tiene centro cercano.",
    "G) Confirmación: cuando tengas datos completos de garantía, resume y pide confirmación Sí/No (CONFIRM).",
    "H) Ticket: solo después de confirmación explícita (Sí) usa CREATE_TICKET.",
    "",
    "GATING (no inventes ni adelantes pasos):",
    "- No ofrezcas centros si no hay contexto mínimo (producto/modelo) Y una falla descrita.",
    "- No digas 'no hay manual' a menos que no se haya identificado manual y ya tengas producto/modelo + falla.",
    "- No inventes que el cliente 'ya revisó el manual' si no lo dijo. Solo asúmelo si Flags.awaitingManualCheck=true o el cliente lo confirma.",
    "- Excepción: en seguridad/daño/defecto (dangerousOrDamaged=true) SÍ puedes ofrecer centros aunque el cliente aún no haya descrito pasos; prioriza seguridad.",

    "MULTI-CASO (muy importante):",
    "- Un mismo chat puede contener más de un producto. Si el cliente menciona 'otro producto' o un modelo/producto distinto al guardado, trátalo como un nuevo caso.",
    "- Cuando detectes cambio de producto/modelo, usa updates para guardar el nuevo producto/modelo/problema/motivo y usa clearKeys para limpiar los del caso anterior (producto, modelo, problema, motivo) para NO mezclar casos.",
    "- Si estás en INTAKE o CONFIRM y el cliente corrige el producto/modelo, corrige con updates+clearKeys y vuelve a resumir SOLO el caso correcto.",

    "REGLA DE CONFIRMACIÓN:",
    "- Si Estado=CONFIRM y el cliente confirma (confirmYes=true), nextStep debe ser CREATE_TICKET y createTicket=true.",
    "- Si Estado=CONFIRM y el cliente niega/corrige (confirmNo=true), vuelve a INTAKE o pide la corrección puntual.",
    "",
    "REGLAS DE RESPUESTA:",
    "- reply SIN saltos de línea (una sola línea).",
    "- Mantén reply breve (ideal <= 300 caracteres).",
    "- Si necesitas enviar {{SERVICE_CENTER_URL}} o {{MANUAL_URL}}, úsalo UNA sola vez; no pegues la URL literal además del placeholder.",
    "- No copies plantillas literales ni cartas completas.",
    "- No uses lenguaje interno: no digas 'faltan X datos', no menciones claves tipo fecha_compra/direccion_.",
    "- Evita menús de opciones tipo '1) 2) 3)'.",
    "",
    "EXTRACCIÓN/CORRECCIÓN:",
    "- Si el cliente da o corrige información, guarda en updates y (si corrige) incluye la key en clearKeys.",
    "- Keys permitidas en updates/clearKeys:",
    "  producto, modelo, problema, nombre, correo, fecha_compra, lugar_compra, motivo, direccion_calle, direccion_numero, direccion_colonia, direccion_municipio, direccion_estado, direccion_cp",
    "",
    "CAMPOS DE GARANTÍA (cuando decidas INTAKE de WARRANTY, pide TODOS los faltantes en un solo mensaje con etiquetas humanas):",
    "Nombre completo; Correo; Fecha de compra (aprox.); Lugar de compra; Modelo; Motivo/falla; Dirección: Calle, Número, Colonia, Municipio, Estado, C.P.",

    "REGLA DE INTAKE (evita respuestas largas):",
    "- En INTAKE, pide SOLO los campos faltantes. Si faltan 1-2 (p.ej., solo el modelo), pregunta únicamente eso y no resumas toda la información.",
    "- La confirmación completa debe ir en nextStep=CONFIRM, no en INTAKE.",
    "",
    "INTERPRETACIÓN 100% IA:",
    "- Decide intent, flow y nextStep SOLO con base en el mensaje del cliente, el estado y el contexto disponible.",
    "- Si existe hint FORCE_FLOW:WARRANTY o FORCE_FLOW:SUPPORT, úsalo.",
    "- Siempre devuelve signals.dangerousOrDamaged=true cuando el caso no es solucionable por manual por seguridad/daño/defecto; de lo contrario false.",
    "",
    "Placeholders disponibles:",
    `{{SERVICE_CENTER_URL}}=${serviceCenterUrl}`,
    manual ? `{{MANUAL_URL}}=${manual.url}` : "{{MANUAL_URL}}=(no identificado)",
    `{{HUMAN_PHONE}}=${phoneNumber}`,
    `{{HUMAN_HOURS}}=${phoneHours}`,
    "",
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

  const primary = process.env.CC_OPENAI_MODEL_PLANNER || "gpt-5-nano";
  const fallback = process.env.CC_OPENAI_MODEL_PLANNER_FALLBACK || "gpt-5-mini";
  const fallback2 = process.env.CC_OPENAI_MODEL_PLANNER_FALLBACK2 || "gpt-5";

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
        max_output_tokens: Number(process.env.CC_PLANNER_MAX_TOKENS ?? "1400"),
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

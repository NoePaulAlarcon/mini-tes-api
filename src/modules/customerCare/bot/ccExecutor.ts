import type { BotResult, ConversationState, InboundMessage } from "./contracts";
import type { CcPlan, Flow, NextStep } from "./ccPlanner";

const FLOW_FLAG = "__flow";
const OFFERED_SERVICE_CENTERS = "__offered_service_centers";
const AWAITING_MANUAL_CHECK = "__awaiting_manual_check";
const WARRANTY_INTAKE_STARTED = "__warranty_intake_started";
const INTRO_DONE = "__intro_done";

const WARRANTY_REQUIRED = [
  "nombre",
  "correo",
  "fecha_compra",
  "lugar_compra",
  "modelo",
  "motivo",
  "direccion_calle",
  "direccion_numero",
  "direccion_colonia",
  "direccion_municipio",
  "direccion_estado",
  "direccion_cp",
] as const;

const SUPPORT_REQUIRED = ["modelo", "problema"] as const;

const SAFE_UPDATE_KEYS = new Set<string>(["producto", ...WARRANTY_REQUIRED, ...SUPPORT_REQUIRED]);

const SAFE_TICKET_KEYS = ["producto", ...WARRANTY_REQUIRED, ...SUPPORT_REQUIRED] as const;

function allowedUpdateKeys(plan?: any): Set<string> {
  const base = new Set<string>(SAFE_UPDATE_KEYS);
  const dyn: string[] = Array.isArray(plan?.requiredKeys) ? plan.requiredKeys : [];
  for (const k of dyn) {
    const kk = typeof k === "string" ? k.trim() : "";
    if (!kk) continue;
    if (!/^[a-zA-Z0-9_]{1,64}$/.test(kk)) continue;
    base.add(kk);
  }
  return base;
}


function buildTicketPayload(flow: Flow, fields: Record<string, any>, plan?: any) {
  const payload: any = { flow };
  if (plan?.protocolId) payload.protocolId = String(plan.protocolId);
  if (typeof plan?.ticketType !== "undefined") payload.ticketType = plan.ticketType;
  const dynKeys: string[] = Array.isArray(plan?.requiredKeys) ? plan.requiredKeys : [];
  const safeDyn = dynKeys.map((k)=>String(k||"").trim()).filter((k)=>!!k && /^[a-zA-Z0-9_]{1,64}$/.test(k)).slice(0,60);
  for (const k of [...SAFE_TICKET_KEYS, ...safeDyn]) {
    const v = String((fields as any)[k] ?? "").trim();
    if (v) payload[k] = v;
  }
  return payload;
}

function pushHist(fields: any, role: "U" | "B", text: string) {
  const t = String(text ?? "").replace(/[\n\r]+/g, " ").trim();
  if (!t) return;
  const arr: any[] = Array.isArray(fields.__hist) ? fields.__hist : [];
  arr.push({ r: role, t: t.length > 220 ? t.slice(0, 219) + "…" : t });
  fields.__hist = arr.slice(Math.max(0, arr.length - 12));
}

function intakeMissing(flow: Flow, fields: Record<string, any>, plan?: any): string[] {
  const keys = flow === "WARRANTY" ? WARRANTY_REQUIRED : SUPPORT_REQUIRED;
  return (keys as readonly string[]).filter((k) => !String(fields?.[k] ?? "").trim());
}

/* =========================
   ✅ Fix recomendado:
   CONFIRM siempre muestra resumen construido desde fields
   ========================= */

function fmtAddress(fields: Record<string, any>) {
  const calle = String(fields.direccion_calle ?? "").trim();
  const num = String(fields.direccion_numero ?? "").trim();
  const col = String(fields.direccion_colonia ?? "").trim();
  const mun = String(fields.direccion_municipio ?? "").trim();
  const edo = String(fields.direccion_estado ?? "").trim();
  const cp = String(fields.direccion_cp ?? "").trim();

  const parts = [
    calle ? `Calle ${calle}` : "",
    num ? `#${num}` : "",
    col ? `Col. ${col}` : "",
    mun,
    edo,
    cp ? `CP ${cp}` : "",
  ].filter(Boolean);

  return parts.join(", ");
}

function buildConfirmSummary(flow: Flow, fields: Record<string, any>) {
  const nombre = String(fields.nombre ?? "").trim();
  const correo = String(fields.correo ?? "").trim();

  const producto = String(fields.producto ?? "").trim();
  const modelo = String(fields.modelo ?? "").trim();

  const fecha = String(fields.fecha_compra ?? "").trim();
  const lugar = String(fields.lugar_compra ?? "").trim();

  const motivo = String(fields.motivo ?? "").trim();
  const problema = String(fields.problema ?? "").trim();

  const addr = fmtAddress(fields);

  const parts: string[] = [];
  if (nombre) parts.push(`Nombre: ${nombre}`);
  if (correo) parts.push(`Correo: ${correo}`);

  if (producto || modelo) parts.push(`Producto: ${[producto, modelo].filter(Boolean).join(" ")}`.trim());

  if (flow === "WARRANTY") {
    if (fecha) parts.push(`Fecha compra: ${fecha}`);
    if (lugar) parts.push(`Lugar: ${lugar}`);
    if (motivo) parts.push(`Motivo/falla: ${motivo}`);
    if (addr) parts.push(`Dirección: ${addr}`);
  } else {
    if (problema) parts.push(`Problema: ${problema}`);
  }

  return parts.join("; ");
}

function ensureConfirmHasSummary(flow: Flow, plan: CcPlan, fields: Record<string, any>, reply: string) {
  if (plan.nextStep !== "CONFIRM") return reply;

  const summary = buildConfirmSummary(flow, fields);
  const prompt = "¿Confirmas que toda la información es correcta? Responde Sí o No.";

  // Siempre enseñar el resumen, aunque el LLM no lo haya incluido.
  if (summary) return `Resumen: ${summary}. ${prompt}`;
  return prompt;
}

function applyTokens(text: string, tokens: Record<string, string>): string {
  let out = text || "";
  for (const [k, v] of Object.entries(tokens)) {
    if (!v) continue;
    out = out.split(k).join(v);
  }
  return out;
}

function stripMenuLike(text: string): string {
  return (text || "")
    .split("\n")
    .filter((line) => {
      const l = line.trim();
      if (/^(1|2|3)\)\s+/i.test(l)) return false;
      if (/^(1|2|3)\.\s+/i.test(l)) return false;
      if (/^opci[oó]n\s*(1|2|3)\b/i.test(l)) return false;
      return true;
    })
    .join("\n")
    .replace(/[\n\r]+/g, " ")
    .trim();
}

function applyClearKeys(fields: any, clearKeys: any, nextStep?: NextStep, plan?: any) {
  // Guardrail: even if the planner makes a mistake, never clear captured fields at CONFIRM.
  if (nextStep === "CONFIRM") return;

  // Only clear keys that are allowed to be written by the planner (safe keys + requiredKeys).
  // This prevents accidental deletion of internal flags like __hist, __last_user, etc.
  const allow = allowedUpdateKeys(plan);

  const effectiveClearKeys: any[] = Array.isArray(clearKeys) ? clearKeys : [];
  if (effectiveClearKeys.length === 0) return;

  for (const k of effectiveClearKeys) {
    const kk = typeof k === "string" ? k.trim() : "";
    if (!kk) continue;
    if (!allow.has(kk)) continue;
    delete fields[kk];
  }
}

function applyUpdates(fields: any, updates: any, plan?: any) {
  if (!updates) return;
  const allow = allowedUpdateKeys(plan);
  if (Array.isArray(updates)) {
    for (const it of updates) {
      if (!it || typeof it !== "object") continue;
      const k = typeof it.key === "string" ? it.key.trim() : "";
      const v = typeof it.value === "string" ? it.value.trim() : "";
      if (!k || !v) continue;
      if (!allow.has(k)) continue;
      fields[k] = v;
    }
  }
}

function nextBotStateFromStep(step: NextStep, current: ConversationState["state"]): ConversationState["state"] {
  if (step === "INTAKE") return "INTAKE";
  if (step === "CONFIRM") return "CONFIRM";
  return current || "FAQ";
}

export function executePlan(params: {
  inbound: InboundMessage;
  conv: ConversationState;
  plan: CcPlan;
  baseUrl: string;
  serviceCenterUrl: string;
  humanPhone: string;
  humanHours: string;
}): BotResult {
  const { conv, plan } = params;
  const fields: any = { ...(conv.fields || {}) };

  fields[FLOW_FLAG] = plan.flow;

  applyClearKeys(fields, plan.clearKeys, plan.nextStep, plan);
  applyUpdates(fields, plan.updates, plan);

  if (plan.nextStep === "OFFER_SERVICE_CENTERS") fields[OFFERED_SERVICE_CENTERS] = true;
  if (plan.nextStep === "SEND_MANUAL" || plan.nextStep === "ASK_MANUAL_CHECK") fields[AWAITING_MANUAL_CHECK] = true;
  if (["OFFER_SERVICE_CENTERS", "INTAKE", "CONFIRM", "CREATE_TICKET", "HANDOFF"].includes(plan.nextStep)) {
    delete fields[AWAITING_MANUAL_CHECK];
  }
  if (plan.flow === "WARRANTY" && plan.nextStep === "INTAKE" && plan.signals?.noCenterNearby) {
    fields[WARRANTY_INTAKE_STARTED] = true;
  }

  const tokens: Record<string, string> = {
    "{{SERVICE_CENTER_URL}}": params.serviceCenterUrl,
    "{{MANUAL_URL}}": String(fields.__last_manual_url || ""),
    "{{HUMAN_PHONE}}": params.humanPhone,
    "{{HUMAN_HOURS}}": params.humanHours,
  };

  let reply = stripMenuLike(applyTokens(plan.reply || "", tokens)) || "¿En qué te puedo ayudar?";
  reply = ensureConfirmHasSummary(plan.flow, plan, fields, reply);

  // ✅ Marca que ya hubo al menos una respuesta del bot en esta conversación (para NO repetir presentación)
  fields[INTRO_DONE] = true;

  // ✅ memoria corta (solo para contexto; NO va al ticket)
  const userText = String(params.inbound.text || "").replace(/[\n\r]+/g, " ").trim();
  fields.__last_user = userText.length > 260 ? userText.slice(0, 259) + "…" : userText;
  fields.__last_bot = reply;
  pushHist(fields, "U", fields.__last_user);
  pushHist(fields, "B", reply);

  // ✅ Evita contaminación entre casos:
  // En intent MANUAL, el "modelo" se usa solo para localizar el instructivo.
  // No lo guardamos como contexto del caso activo (garantía/soporte) porque luego se mezcla con otro producto.
  if (plan.intent === "MANUAL" && (plan.nextStep === "SEND_MANUAL" || plan.nextStep === "ASK_MANUAL_CHECK")) {
    delete fields.producto;
    delete fields.modelo;
    delete fields.problema;
    delete fields.motivo;
  }

  const handoffReason = plan.handoff?.reason ? String(plan.handoff.reason).trim() : "";
  if (plan.nextStep === "HANDOFF" || handoffReason) {
    return {
      actions: [
        { type: "reply", text: reply },
        { type: "handoff_human", reason: handoffReason || "Solicitud de atención humana" },
      ],
      nextState: { state: "FAQ", lockMode: "HUMAN", fields: {}, missing: [], turnCount: conv.turnCount + 1 },
    };
  }

  if ((plan.nextStep === "CREATE_TICKET" || plan.createTicket) && conv.lockMode !== "HUMAN") {
    const missing = intakeMissing(plan.flow, fields, plan);
    if (missing.length === 0 && plan.signals?.confirmYes && (conv.state === "CONFIRM" || plan.nextStep === "CREATE_TICKET")) {
      return {
        actions: [
          { type: "reply", text: reply },
          { type: "ticket_ready", payload: buildTicketPayload(plan.flow, fields, plan) },
        ],
        nextState: { state: "FAQ", lockMode: "HUMAN", fields: {}, missing: [], turnCount: conv.turnCount + 1 },
      };
    }
  }

  const nextState = nextBotStateFromStep(plan.nextStep, conv.state);
  const missing = intakeMissing(plan.flow, fields, plan);

  return {
    actions: [{ type: "reply", text: reply }],
    nextState: {
      state: nextState,
      lockMode: conv.lockMode,
      fields,
      missing,
      turnCount: conv.turnCount + 1,
    },
  };
}
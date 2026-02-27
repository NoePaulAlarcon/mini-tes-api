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

const SAFE_TICKET_KEYS = [
  "producto",
  ...WARRANTY_REQUIRED,
  ...SUPPORT_REQUIRED,
] as const;

function buildTicketPayload(flow: Flow, fields: Record<string, any>) {
  const payload: any = { flow };
  for (const k of SAFE_TICKET_KEYS) {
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


function intakeMissing(flow: Flow, fields: Record<string, any>): string[] {
  const keys = flow === "WARRANTY" ? WARRANTY_REQUIRED : SUPPORT_REQUIRED;
  return (keys as readonly string[]).filter((k) => !String(fields?.[k] ?? "").trim());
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

function applyClearKeys(fields: any, clearKeys: any, nextStep?: NextStep) {
  // Guardrail: even if the planner makes a mistake, never clear captured fields at CONFIRM.
  if (nextStep === "CONFIRM") return;

  const effectiveClearKeys: any[] = Array.isArray(clearKeys) ? clearKeys : [];
  if (effectiveClearKeys.length === 0) return;

  for (const k of effectiveClearKeys) {
    const kk = typeof k === "string" ? k.trim() : "";
    if (!kk) continue;
    if (!SAFE_UPDATE_KEYS.has(kk)) continue;
    delete fields[kk];
  }
}

function applyUpdates(fields: any, updates: any) {
  if (!updates) return;
  if (Array.isArray(updates)) {
    for (const it of updates) {
      if (!it || typeof it !== "object") continue;
      const k = typeof it.key === "string" ? it.key.trim() : "";
      const v = typeof it.value === "string" ? it.value.trim() : "";
      if (!k || !v) continue;
      if (!SAFE_UPDATE_KEYS.has(k)) continue;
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

  applyClearKeys(fields, plan.clearKeys, plan.nextStep);
  applyUpdates(fields, plan.updates);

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

  const reply = stripMenuLike(applyTokens(plan.reply || "", tokens)) || "¿En qué te puedo ayudar?";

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
    const missing = intakeMissing(plan.flow, fields);
    if (missing.length === 0 && plan.signals?.confirmYes && (conv.state === "CONFIRM" || plan.nextStep === "CREATE_TICKET")) {
      return {
        actions: [
          { type: "reply", text: reply },
          { type: "ticket_ready", payload: buildTicketPayload(plan.flow, fields) },
        ],
        nextState: { state: "FAQ", lockMode: "HUMAN", fields: {}, missing: [], turnCount: conv.turnCount + 1 },
      };
    }
  }

  const nextState = nextBotStateFromStep(plan.nextStep, conv.state);
  const missing = intakeMissing(plan.flow, fields);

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

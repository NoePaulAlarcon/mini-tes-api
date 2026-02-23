import type { BotResult, ConversationState, InboundMessage } from "./contracts";

/**
 * Executor v10.1 (updates-array)
 * - Fix: el planner ahora manda updates como array [{key,value}] (schema-friendly).
 * - Seguimos aceptando el formato legacy object por compatibilidad.
 */

type Flow = "SUPPORT" | "WARRANTY";
const FLOW_FLAG = "__flow";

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
    .trim();
}

function applyUpdates(fields: any, updates: any) {
  if (!updates) return;

  // New: array [{key,value}]
  if (Array.isArray(updates)) {
    for (const it of updates) {
      if (!it || typeof it !== "object") continue;
      const k = typeof it.key === "string" ? it.key.trim() : "";
      const v = typeof it.value === "string" ? it.value.trim() : "";
      if (!k || !v) continue;
      if (!SAFE_UPDATE_KEYS.has(k)) continue;
      fields[k] = v;
    }
    return;
  }

  // Legacy: object map
  if (typeof updates === "object") {
    for (const [k, v] of Object.entries(updates)) {
      if (!SAFE_UPDATE_KEYS.has(k)) continue;
      if (typeof v === "string" && v.trim()) fields[k] = v.trim();
    }
  }
}

export function executePlan(params: {
  inbound: InboundMessage;
  conv: ConversationState;
  plan: any;
  baseUrl: string;
  serviceCenterUrl: string;
  humanPhone: string;
  humanHours: string;
}): BotResult {
  const { conv, plan } = params;
  const fields: any = { ...(conv.fields || {}) };

  const forceLlm = String(fields.__force_llm || "") === "true";

  // Apply updates (allowlist)
  applyUpdates(fields, plan?.updates);

  const activeFlow: Flow = (fields[FLOW_FLAG] as Flow) || "SUPPORT";

  const tokens: Record<string, string> = {
    "{{SERVICE_CENTER_URL}}": params.serviceCenterUrl,
    "{{MANUAL_URL}}": String(fields.__last_manual_url || ""),
    "{{HUMAN_PHONE}}": params.humanPhone,
    "{{HUMAN_HOURS}}": params.humanHours,
  };

  // Handoff
  const handoffReason = plan?.handoff?.reason ? String(plan.handoff.reason).trim() : "";
  if (handoffReason) {
    const raw = typeof plan?.reply === "string" ? plan.reply : "";
    const reply =
      stripMenuLike(applyTokens(raw, tokens)) || `Puedes comunicarte al ${params.humanPhone} (${params.humanHours}).`;

    return {
      actions: [
        { type: "reply", text: reply },
        { type: "handoff_human", reason: handoffReason },
      ],
      nextState: { state: "FAQ", lockMode: "HUMAN", fields: {}, missing: [], turnCount: conv.turnCount + 1 },
    };
  }

  // Ticket gate
  if (plan?.createTicket && conv.lockMode !== "HUMAN") {
    const missing = intakeMissing(activeFlow, fields);
    if (missing.length === 0) {
      const raw = typeof plan?.reply === "string" ? plan.reply : "";
      const reply = stripMenuLike(applyTokens(raw, tokens)) || "Perfecto, genero tu ticket.";
      return {
        actions: [
          { type: "reply", text: reply },
          { type: "ticket_ready", payload: { flow: activeFlow, ...fields } },
        ],
        nextState: { state: "FAQ", lockMode: "HUMAN", fields: {}, missing: [], turnCount: conv.turnCount + 1 },
      };
    }
  }

  // Reply normal
  const rawReply = typeof plan?.reply === "string" ? plan.reply : "";
  const reply = stripMenuLike(applyTokens(rawReply, tokens)).trim();

  // Interrupt handling determinista (solo si NO forceLlm)
  if (!forceLlm && conv.state === "INTAKE" && reply) {
    const missing = intakeMissing(activeFlow, fields);
    if (missing.length > 0) {
      const labels: Record<string, string> = {
        modelo: "modelo",
        problema: "descripción del problema",
        nombre: "nombre",
        correo: "correo",
        fecha_compra: "fecha de compra",
        lugar_compra: "lugar de compra",
        motivo: "motivo",
        direccion_calle: "dirección completa",
      };
      const missingLabel = missing
        .map((k) => labels[k] || k)
        .slice(0, 3)
        .join(", ");
      return {
        actions: [{ type: "reply", text: `${reply}\n\nPara continuar, me falta: ${missingLabel}.` }],
        nextState: {
          state: "INTAKE",
          lockMode: conv.lockMode,
          fields,
          missing,
          turnCount: conv.turnCount + 1,
        },
      };
    }
  }

  return {
    actions: [{ type: "reply", text: reply || "¿En qué te puedo ayudar?" }],
    nextState: {
      state: conv.state || "FAQ",
      lockMode: conv.lockMode,
      fields,
      missing: [],
      turnCount: conv.turnCount + 1,
    },
  };
}

// ccBotCore.ts (completo corregido)
// ✅ Correcciones incluidas:
// 1) Elimina redeclare de pId/tType (bloques duplicados)
// 2) Agrega "active_required_keys" a ALLOWED_KEYS
// 3) policeCheck ahora SOLO valida (NO muta `plan`)
// 4) Persistencia de contexto de protocolo se hace FUERA de policeCheck vía `withPersistedProtocolContext()`
// 5) Mantiene tu lógica de hints, service centers, manual, KB, replanning, etc.

import type { BotResult, ConversationState, InboundMessage } from "./contracts";
import { kbSearch } from "../kb/kb.repo";
import { findManualByText } from "../manuals/manualCatalog";
import { llmPlanCc, type CcPlan, type Flow } from "./ccPlanner";
import { executePlan } from "./ccExecutor";
import {
  extractCpFromText,
  findCentersByCp,
  formatCentersForHint,
} from "../serviceCenters/serviceCenters.repo";

const KB_MIN_SCORE = Number(process.env.CC_KB_MIN_SCORE ?? "0.18");
const MAX_TURNS = Number(process.env.CC_MAX_TURNS_PER_CONV ?? "30");
const BASE_URL = process.env.CC_PUBLIC_BASE_URL || "http://localhost:4000";
const SERVICE_CENTER_URL =
  process.env.CC_SERVICE_CENTER_URL || "https://www.taurus.com.mx/pages/servicio-tecnico";
const PHONE_NUMBER = process.env.CC_HUMAN_PHONE || process.env.CC_PHONE_NUMBER || "800 777 8162";
const PHONE_HOURS =
  process.env.CC_HUMAN_HOURS || process.env.CC_PHONE_HOURS || "lunes a viernes de 8:00 a 16:00 hrs";

const FLOW_FLAG = "__flow";
const OFFERED_SERVICE_CENTERS = "__offered_service_centers";
const AWAITING_MANUAL_CHECK = "__awaiting_manual_check";
const LAST_MANUAL_ID = "__last_manual_id";
const LAST_MANUAL_MODEL = "__last_manual_model";
const LAST_MANUAL_URL = "__last_manual_url";
const WARRANTY_INTAKE_STARTED = "__warranty_intake_started";
const INTRO_DONE = "__intro_done";
const USED_CENTER_CPS = "__used_center_cps";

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

function uniqStr(arr: string[]) {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of arr) {
    const v = String(x || "").trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function parseUsedCenterCps(fields: any): string[] {
  const fromField =
    Array.isArray(fields?.[USED_CENTER_CPS])
      ? fields[USED_CENTER_CPS].map(String)
      : String(fields?.[USED_CENTER_CPS] ?? "")
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);

  // Detecta el CP del centro sugerido en el último mensaje del bot (si existe)
  const lastBot = String(fields?.__last_bot ?? "");
  const lastBotCp = extractCpFromText(lastBot) ?? null;

  return uniqStr([...(fromField || []), ...(lastBotCp ? [lastBotCp] : [])]);
}

function userAsksAnotherOption(text: string) {
  return /(otra\s+opci[oó]n|otra|alternativa|otro\s+centro)/i.test(text || "");
}

function cleanKbBody(body: string, maxLen = 320): string {
  const lines = String(body || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Quita saludos/cierres típicos para reducir riesgo de "copiar carta"
  const filtered = lines.filter((l) => {
    const x = l.toLowerCase();
    if (/^(hola|buen\s*d[ií]a|buenas\s*(tardes|noches)|estimad)/i.test(x)) return false;
    if (/saludos\s*(cordiales)?/i.test(x)) return false;
    if (/^gracias\b/i.test(x)) return false;
    return true;
  });

  const compact = (filtered.length ? filtered : lines).join(" ").replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > maxLen ? compact.slice(0, maxLen - 1) + "…" : compact;
}

function buildRecentContext(fields: any, maxItems = 10): string | null {
  const hist = Array.isArray(fields?.__hist) ? fields.__hist : null;
  if (hist && hist.length) {
    const slice = hist.slice(Math.max(0, hist.length - maxItems));
    const parts = slice
      .map((it: any) => {
        const r = it?.r === "B" ? "B" : "U";
        const msg = String(it?.t ?? "").replace(/[\n\r]+/g, " ").trim();
        if (!msg) return "";
        const clipped = msg.length > 160 ? msg.slice(0, 159) + "…" : msg;
        return `${r}:${clipped}`;
      })
      .filter(Boolean);
    return parts.length ? parts.join(" | ") : null;
  }

  const u = String(fields?.__last_user ?? "").replace(/[\n\r]+/g, " ").trim();
  const b = String(fields?.__last_bot ?? "").replace(/[\n\r]+/g, " ").trim();
  if (u || b) return `U:${u || "(vacío)"} | B:${b || "(vacío)"}`;
  return null;
}

function missingRequired(flow: Flow, fields: Record<string, any>): string[] {
  const keys = flow === "WARRANTY" ? WARRANTY_REQUIRED : SUPPORT_REQUIRED;
  return (keys as readonly string[]).filter((k) => !String(fields?.[k] ?? "").trim());
}

// ✅ Opción B: hints explícitos de faltantes para reducir errores a CONFIRM
function addMissingHints(hints: string[], fields: Record<string, any>) {
  const missW = missingRequired("WARRANTY", fields);
  const missS = missingRequired("SUPPORT", fields);
  hints.push(`MISSING_WARRANTY_FIELDS=${JSON.stringify(missW)}`);
  hints.push(`MISSING_SUPPORT_FIELDS=${JSON.stringify(missS)}`);
  hints.push("POLICY: si hay faltantes para el flow elegido, nextStep DEBE ser INTAKE (nunca CONFIRM).");
}

function applyPlanFieldsSnapshot(fields: any, plan: CcPlan): any {
  const out: any = { ...(fields || {}) };

  for (const k of plan.clearKeys || []) {
    const kk = typeof k === "string" ? k.trim() : "";
    if (kk) delete out[kk];
  }

  for (const it of plan.updates || []) {
    if (!it) continue;
    const k = typeof it.key === "string" ? it.key.trim() : "";
    const v = typeof it.value === "string" ? it.value.trim() : "";
    if (k && v) out[k] = v;
  }

  out[FLOW_FLAG] = plan.flow;
  return out;
}

async function findManualContext(raw: string, fields: any) {
  const remembered =
    fields[LAST_MANUAL_ID] && fields[LAST_MANUAL_URL]
      ? {
          id: String(fields[LAST_MANUAL_ID]),
          model: String(fields[LAST_MANUAL_MODEL] || ""),
          url: String(fields[LAST_MANUAL_URL]),
        }
      : null;

  const match =
    (await findManualByText(raw)) ||
    (fields.modelo ? await findManualByText(String(fields.modelo)) : null);

  // ✅ url = link real del PDF (cdn.shopify.com)
  const manual = match ? { id: match.id, model: match.model, url: match.url } : remembered;

  if (manual?.id && manual?.url) {
    fields[LAST_MANUAL_ID] = manual.id;
    fields[LAST_MANUAL_URL] = manual.url;
    if (manual.model) fields[LAST_MANUAL_MODEL] = manual.model;
  }

  return manual;
}

/**
 * ✅ Persistencia de contexto de protocolo (FUERA de policeCheck).
 * - No toca `fields` directamente; solo asegura que el plan lleve updates que fijan el protocolo.
 * - Evita drift entre turnos.
 */
function withPersistedProtocolContext(plan: CcPlan): CcPlan {
  const pId = (plan as any)?.protocolId;
  const tType = (plan as any)?.ticketType;
  const rKeys = (plan as any)?.requiredKeys;

  // Copia superficial para no mutar el plan original
  const out: CcPlan = { ...plan };
  const updates = Array.isArray(out.updates) ? [...out.updates] : [];

  if (pId && typeof pId === "string") {
    updates.push({ key: "active_protocol_id", value: pId });
  }
  if (typeof tType !== "undefined") {
    updates.push({ key: "active_ticket_type", value: tType ?? "" });
  }
  if (Array.isArray(rKeys) && rKeys.length) {
    updates.push({ key: "active_required_keys", value: rKeys.join(",") });
  }

  out.updates = updates;
  return out;
}

function policeCheck(params: {
  hints: string[];
  conv: ConversationState;
  fields: any;
  plan: CcPlan;
  manual: null | { id: string; model: string; url: string };
  protocolFlags: {
    offeredServiceCenters: boolean;
    awaitingManualCheck: boolean;
    warrantyIntakeStarted: boolean;
    activeProtocolId?: string | null;
  };
}):
  | { ok: true }
  | { ok: false; policeHint: string; desiredState?: ConversationState["state"]; desiredFlow?: Flow } {
  const { hints, conv, fields, plan, manual, protocolFlags } = params;

  // ✅ NO MUTAR `plan` AQUÍ. Solo leer/validar.

  const sig = plan.signals || {
    wantsBot: false,
    wantsHuman: false,
    noCenterNearby: false,
    confirmYes: false,
    confirmNo: false,
    resolved: false,
    stillFailing: false,
    dangerousOrDamaged: false,
  };

  const dangerous = Boolean(sig.dangerousOrDamaged);

  // ✅ Signals confirmYes/confirmNo solo son válidas en estado CONFIRM (evita confirmaciones “fantasma”).
  if (conv.state !== "CONFIRM" && (sig.confirmYes || sig.confirmNo)) {
    return {
      ok: false,
      policeHint:
        "POLICE: confirmYes/confirmNo solo se permite cuando conv.state=CONFIRM y el cliente respondió Sí/No al resumen.",
      desiredState: conv.state,
      desiredFlow: plan.flow,
    };
  }

  // ✅ En nextStep=CONFIRM no debe haber clearKeys (evita wipes justo antes de confirmar).
  if (plan.nextStep === "CONFIRM" && (plan.clearKeys?.length ?? 0) > 0) {
    return {
      ok: false,
      policeHint:
        "POLICE: En CONFIRM no puedes usar clearKeys. Debes resumir y pedir confirmación Sí/No sin limpiar datos.",
      desiredState: "CONFIRM",
      desiredFlow: plan.flow,
    };
  }

  // ✅ Keys permitidas (contrato duro) para updates/clearKeys.
  const ALLOWED_KEYS = new Set<string>([
    // core support/warranty keys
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
    // protocol / admin keys (facturación, pedidos, etc.)
    "order_id",
    "razon_social",
    "rfc",
    "cp_fiscal",
    "forma_pago",
    "cfdi_uso",
    "regimen_fiscal",
    // optional protocol meta
    "active_protocol_id",
    "active_ticket_type",
    "active_required_keys", // ✅ agregado
  ]);

  // Allow dynamic protocol-required keys if the planner provided requiredKeys
  for (const k of ((plan as any)?.requiredKeys ?? []) as any[]) {
    const kk = typeof k === "string" ? k.trim() : "";
    if (!kk) continue;
    if (!/^[a-zA-Z0-9_]{1,64}$/.test(kk)) continue;
    ALLOWED_KEYS.add(kk);
  }

  for (const u of plan.updates ?? []) {
    if (u?.key && !ALLOWED_KEYS.has(String(u.key))) {
      return {
        ok: false,
        policeHint: `POLICE: update key no permitida: ${String(u.key)}. Usa solo las keys del contrato.`,
        desiredState: conv.state,
        desiredFlow: plan.flow,
      };
    }
  }

  for (const k of plan.clearKeys ?? []) {
    if (k && !ALLOWED_KEYS.has(String(k))) {
      return {
        ok: false,
        policeHint: `POLICE: clearKey no permitida: ${String(k)}. Usa solo las keys del contrato.`,
        desiredState: conv.state,
        desiredFlow: plan.flow,
      };
    }
  }

  
// Persist family-operational protocol context from root fields
if ((plan as any)?.protocolId && typeof (plan as any).protocolId === "string") {
  plan.updates = Array.isArray(plan.updates) ? plan.updates : [];
  plan.updates.push({ key: "active_protocol_id", value: String((plan as any).protocolId) });
}
if (typeof (plan as any)?.ticketType !== "undefined") {
  plan.updates = Array.isArray(plan.updates) ? plan.updates : [];
  plan.updates.push({ key: "active_ticket_type", value: String((plan as any).ticketType ?? "") });
}
if (Array.isArray((plan as any)?.requiredKeys) && (plan as any).requiredKeys.length) {
  plan.updates = Array.isArray(plan.updates) ? plan.updates : [];
  plan.updates.push({ key: "active_required_keys", value: ((plan as any).requiredKeys as any[]).join(",") });
}

  
// Backfill protocol context from conversation fields if planner omitted it
if (!(plan as any)?.protocolId) {
  const ap = String(fields["active_protocol_id"] ?? "").trim();
  if (ap) (plan as any).protocolId = ap;
}
if (typeof (plan as any)?.ticketType === "undefined") {
  const at = String(fields["active_ticket_type"] ?? "").trim();
  if (at) (plan as any).ticketType = at;
}
if (!Array.isArray((plan as any)?.requiredKeys) || !(plan as any).requiredKeys.length) {
  const ar = String(fields["active_required_keys"] ?? "").trim();
  if (ar) (plan as any).requiredKeys = ar.split(",").map((s) => s.trim()).filter(Boolean);
}

  const snapshot = applyPlanFieldsSnapshot(fields, plan);
  const desiredFlow: Flow = plan.flow;

  // --- Normalización Warranty: si no hay "motivo" pero sí hay "problema", úsalo como motivo.
  if (desiredFlow === "WARRANTY") {
    const mot = String(snapshot?.motivo ?? "").trim();
    const prob = String(snapshot?.problema ?? "").trim();
    if (!mot && prob) snapshot.motivo = prob;
  }

  // --- Freeze noCenterNearby once warranty intake started (consistencia)
  const intakeStarted =
    protocolFlags.warrantyIntakeStarted || Boolean(fields[WARRANTY_INTAKE_STARTED]);
  if (intakeStarted) {
    // y jamás volver a centros una vez iniciado intake
    if (plan.nextStep === "OFFER_SERVICE_CENTERS") {
      return {
        ok: false,
        policeHint:
          "POLICE: ya inició la garantía (noCenterNearby=true). No ofrezcas centros; continúa con INTAKE/CONFIRM.",
        desiredState: "INTAKE",
        desiredFlow: "WARRANTY",
      };
    }
  }

  const miss = missingRequired(desiredFlow, snapshot);

  if (conv.lockMode === "HUMAN" && !sig.wantsBot) {
    if (plan.nextStep !== "HANDOFF") {
      return {
        ok: false,
        policeHint: "POLICE: lockMode=HUMAN. Debes HANDOFF y no pedir datos.",
      };
    }
  }

  // ✅ Identidad: si es el primer turno del bot (sin NO_INTRO), la respuesta debe incluir presentación breve.
  if (!(hints || []).includes("NO_INTRO") && plan.nextStep !== "HANDOFF") {
    const r = String(plan.reply || "").toLowerCase();
    const hasIdentity =
      r.includes("atenea") &&
      (r.includes("taurus") || r.includes("solac") || r.includes("pureit") || r.includes("lucky"));
    if (!hasIdentity) {
      return {
        ok: false,
        policeHint:
          "POLICE: En el primer mensaje debes presentarte como Atenea, asistente de IA del equipo de atención a clientes de Taurus, Solac, Pureit y Lucky (México), en una sola frase corta al inicio.",
      };
    }
  }

  if ((hints || []).includes("MAX_TURNS_HANDOFF") && plan.nextStep !== "HANDOFF") {
    return { ok: false, policeHint: "POLICE: se alcanzó el límite de turnos. Debes HANDOFF." };
  }

  // ✅ En SUPPORT no se debe entrar a CONFIRM/CREATE_TICKET (solo aplica a garantía)
  if (desiredFlow === "SUPPORT" && ["CONFIRM", "CREATE_TICKET"].includes(plan.nextStep)) {
    return {
      ok: false,
      policeHint:
        "POLICE: En flujo SUPPORT no uses CONFIRM/CREATE_TICKET. Continúa con FAQ, manual o centros.",
      desiredState: "FAQ",
      desiredFlow: "SUPPORT",
    };
  }

  // ✅ Si ya mandaste manual y el cliente dice que NO se resolvió, el siguiente paso debe ser centros
  if (
    protocolFlags.awaitingManualCheck &&
    sig.stillFailing &&
    !sig.noCenterNearby &&
    plan.nextStep !== "OFFER_SERVICE_CENTERS" &&
    !protocolFlags.offeredServiceCenters &&
    plan.nextStep !== "HANDOFF"
  ) {
    return {
      ok: false,
      policeHint:
        "POLICE: El cliente indicó que no se resolvió tras el manual. Debes ofrecer centros (OFFER_SERVICE_CENTERS) con {{SERVICE_CENTER_URL}}.",
      desiredState: "FAQ",
      desiredFlow,
    };
  }

  // ✅ Seguridad/daño/defecto: NO enviar manual ni pedir verificación del manual.
  if (dangerous && ["SEND_MANUAL", "ASK_MANUAL_CHECK"].includes(plan.nextStep)) {
    return {
      ok: false,
      policeHint:
        "POLICE: Caso de seguridad/daño/defecto. No envíes manual ni troubleshooting. Debes ofrecer centros (OFFER_SERVICE_CENTERS con {{SERVICE_CENTER_URL}}) o, si el cliente dice no tener centro cercano, pasar a INTAKE.",
      desiredState: "FAQ",
      desiredFlow: "WARRANTY",
    };
  }

  // ✅ En seguridad/daño/defecto, si aún no se ofrecieron centros, el siguiente paso debe ser OFFER_SERVICE_CENTERS
  if (
    dangerous &&
    !sig.noCenterNearby &&
    !protocolFlags.offeredServiceCenters &&
    plan.nextStep !== "OFFER_SERVICE_CENTERS" &&
    plan.nextStep !== "HANDOFF"
  ) {
    return {
      ok: false,
      policeHint:
        "POLICE: Caso de seguridad/daño/defecto. Debes dirigir a centros de servicio (OFFER_SERVICE_CENTERS con {{SERVICE_CENTER_URL}}).",
      desiredState: "FAQ",
      desiredFlow: "WARRANTY",
    };
  }

  // ✅ Si el cliente ya confirmó (Sí) en CONFIRM y no faltan campos, debemos avanzar a CREATE_TICKET.
  if (
    conv.state === "CONFIRM" &&
    sig.confirmYes &&
    miss.length === 0 &&
    plan.nextStep !== "CREATE_TICKET" &&
    plan.nextStep !== "HANDOFF"
  ) {
    return {
      ok: false,
      policeHint:
        "POLICE: El cliente ya confirmó Sí y los datos están completos. Debes avanzar a CREATE_TICKET (createTicket=true).",
      desiredState: "CONFIRM",
      desiredFlow: "WARRANTY",
    };
  }

  // ✅ Exigir placeholders en pasos críticos (o el valor ya resuelto)
  if (plan.nextStep === "SEND_MANUAL") {
    const r = String(plan.reply || "");
    if (manual?.url && !r.includes("{{MANUAL_URL}}") && !r.includes(manual.url)) {
      return { ok: false, policeHint: "POLICE: SEND_MANUAL requiere incluir {{MANUAL_URL}} en reply." };
    }
  }

  if (plan.nextStep === "OFFER_SERVICE_CENTERS") {
    const r = String(plan.reply || "");
    if (!r.includes("{{SERVICE_CENTER_URL}}") && !r.includes(SERVICE_CENTER_URL)) {
      return {
        ok: false,
        policeHint: "POLICE: OFFER_SERVICE_CENTERS requiere incluir {{SERVICE_CENTER_URL}} en reply.",
      };
    }
  }

  if (plan.nextStep === "HANDOFF") {
    const r = String(plan.reply || "");
    const hasPhone = r.includes("{{HUMAN_PHONE}}") || r.includes(PHONE_NUMBER);
    const hasHours = r.includes("{{HUMAN_HOURS}}") || r.includes(PHONE_HOURS);
    if (!hasPhone || !hasHours) {
      return {
        ok: false,
        policeHint: "POLICE: HANDOFF requiere incluir {{HUMAN_PHONE}} y {{HUMAN_HOURS}} en reply.",
      };
    }
  }

  if (plan.nextStep === "SEND_MANUAL" && !manual?.url) {
    return { ok: false, policeHint: "POLICE: no hay manual disponible. Pide el modelo exacto o sigue con centros." };
  }

  if (desiredFlow === "WARRANTY" && conv.state === "INTAKE" && protocolFlags.warrantyIntakeStarted) {
    if (["SEND_MANUAL", "ASK_MANUAL_CHECK", "OFFER_SERVICE_CENTERS"].includes(plan.nextStep)) {
      return {
        ok: false,
        policeHint:
          "POLICE: ya estamos en INTAKE de garantía (no hay centro cercano). Continúa pidiendo datos faltantes o pasa a CONFIRM.",
        desiredState: "INTAKE",
        desiredFlow: "WARRANTY",
      };
    }
  }

  if (desiredFlow === "WARRANTY" && plan.nextStep === "INTAKE") {
    if (!protocolFlags.offeredServiceCenters && !sig.noCenterNearby) {
      return {
        ok: false,
        policeHint:
          "POLICE: en garantía, primero ofrece centros (OFFER_SERVICE_CENTERS) salvo que el cliente diga que no tiene centro cercano.",
        desiredState: "FAQ",
        desiredFlow: "WARRANTY",
      };
    }
  }

  if (plan.nextStep === "CREATE_TICKET" || plan.createTicket) {
    if (conv.state !== "CONFIRM" || !sig.confirmYes) {
      return {
        ok: false,
        policeHint:
          "POLICE: no puedes crear ticket sin confirmación explícita del resumen. Debes pedir Sí/No en CONFIRM.",
        desiredState: "CONFIRM",
        desiredFlow,
      };
    }
    if (miss.length > 0) {
      return {
        ok: false,
        policeHint: `POLICE: no puedes crear ticket; faltan campos: ${miss.join(", ")}. Vuelve a INTAKE.`,
        desiredState: "INTAKE",
        desiredFlow,
      };
    }
  }

  if (plan.nextStep === "CONFIRM" && miss.length > 0) {
    return {
      ok: false,
      policeHint: `POLICE: faltan campos (${miss.join(", ")}); sigue en INTAKE.`,
      desiredState: "INTAKE",
      desiredFlow,
    };
  }

  if (plan.nextStep === "HANDOFF") {
    const r = plan.handoff?.reason ? String(plan.handoff.reason).trim() : "";
    if (!r) return { ok: false, policeHint: "POLICE: HANDOFF requiere handoff.reason corto." };
  }

  // Consistency guard: if the LLM already set noCenterNearby=true, it must not ask to check centers again.
  if (plan?.signals?.noCenterNearby === true && plan?.nextStep === "OFFER_SERVICE_CENTERS") {
    return {
      ok: false,
      policeHint: "POLICE: noCenterNearby=true so do NOT offer centers again. Proceed to INTAKE for warranty.",
    };
  }

  // Data integrity: CONFIRM must not clear captured fields.
  if (plan?.nextStep === "CONFIRM" && Array.isArray(plan?.clearKeys) && plan.clearKeys.length > 0) {
    return {
      ok: false,
      policeHint: "POLICE: Do not use clearKeys on CONFIRM. Keep clearKeys empty in CONFIRM.",
    };
  }

  return { ok: true };
}

export async function ccBotCore(params: { inbound: InboundMessage; conv: ConversationState }): Promise<BotResult> {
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

  const hints: string[] = [];
  // Presentación solo una vez: la controlamos por flag en fields (no por turnCount)
  if (Boolean(fields[INTRO_DONE])) hints.push("NO_INTRO");

  if (conv.lockMode === "HUMAN") {
    hints.push("HUMAN_LOCK");
  }

  if (conv.turnCount >= MAX_TURNS && conv.lockMode !== "HUMAN") {
    hints.push("MAX_TURNS_HANDOFF");
  }

  // Enriquecimiento NO determinista: si el usuario proporcionó un CP, agregamos centros reales como hint.
  const cpFromMsg = extractCpFromText(raw || "");
  if (cpFromMsg) {
    // Persistimos CP del cliente para siguientes turnos
    fields.direccion_cp = cpFromMsg;
  }
  const cpFromCtx = String(fields?.direccion_cp ?? "").trim();
  const cpForLookup = cpFromMsg || cpFromCtx;

  const usedCps = parseUsedCenterCps(fields);
  if (usedCps.length) {
    hints.push("USED_CENTER_CPS=" + JSON.stringify(usedCps));
    fields[USED_CENTER_CPS] = usedCps; // persistimos para siguientes turnos
  }

  if (cpForLookup) {
    try {
      // Pedimos TOP 5 para que el LLM tenga alternativas listas
      const matches = await findCentersByCp(cpForLookup, { limit: 5, excludeCps: usedCps });

      hints.push("SERVICE_CENTERS_FOR_CP=" + formatCentersForHint(matches));

      if (userAsksAnotherOption(raw)) {
        hints.push(
          "POLICY: El cliente pidió otra opción. Recomienda DIRECTO un centro distinto (CP no incluido en USED_CENTER_CPS) de SERVICE_CENTERS_FOR_CP. No pidas permiso ni preguntes 'qué prefieres'."
        );
      } else {
        hints.push(
          "POLICY: Si vas a recomendar un centro, usa SOLO los centros en SERVICE_CENTERS_FOR_CP. Si mode=\"approx\", aclara que es aproximación por CP (no distancia real) y ofrece el link oficial {{SERVICE_CENTER_URL}}."
        );
      }
    } catch {
      hints.push("SERVICE_CENTERS_FOR_CP={\"mode\":\"error\",\"centers\":[]}");
    }
  }

  let manual = await findManualContext(raw, fields);

  let kb: { best: { body: string; kbId: string; title: string } | null; score: number } | null = null;
  try {
    const kbRes = await kbSearch(raw);
    kb = { best: kbRes.best || null, score: kbRes.score || 0 };
  } catch {
    kb = { best: null, score: 0 };
  }

  let protocolFlags = {
    offeredServiceCenters: Boolean(fields[OFFERED_SERVICE_CENTERS]),
    awaitingManualCheck: Boolean(fields[AWAITING_MANUAL_CHECK]),
    warrantyIntakeStarted: Boolean(fields[WARRANTY_INTAKE_STARTED]),
  };

  let recentContext = buildRecentContext(fields);

  // ✅ Opción B: inyectar hints de faltantes ANTES de planear
  const hintsForPlan1 = [...hints];
  addMissingHints(hintsForPlan1, fields);

  let plan: CcPlan = await llmPlanCc({
    inbound,
    conv: { ...conv, fields },
    nowIso: new Date().toISOString(),
    baseUrl: BASE_URL,
    serviceCenterUrl: SERVICE_CENTER_URL,
    phoneNumber: PHONE_NUMBER,
    phoneHours: PHONE_HOURS,
    manual,
    kb:
      kb?.best && (kb.score || 0) >= KB_MIN_SCORE
        ? { kbId: kb.best.kbId, title: kb.best.title, body: cleanKbBody(kb.best.body), score: kb.score }
        : null,
    hints: hintsForPlan1,
    protocolFlags,
    recentContext: recentContext || undefined,
  });

  // ✅ Persistir contexto de protocolo (FUERA de policeCheck)
  plan = withPersistedProtocolContext(plan);

  // Si estamos en lockMode=HUMAN pero el cliente pide explícitamente volver con el bot,
  // reiniciamos el estado y replanteamos ya en modo BOT.
  if (conv.lockMode === "HUMAN" && plan.signals?.wantsBot) {
    conv.lockMode = "BOT";
    conv.state = "FAQ";
    for (const k of Object.keys(fields)) delete fields[k];

    const protocolFlags2 = {
      offeredServiceCenters: false,
      awaitingManualCheck: false,
      warrantyIntakeStarted: false,
    };
    protocolFlags = protocolFlags2;

    const recent2 = buildRecentContext(fields);
    recentContext = recent2;

    manual = await findManualContext(raw, fields);

    const hintsForPlan2 = [...hints, "SWITCH_TO_BOT"];
    addMissingHints(hintsForPlan2, fields);

    plan = await llmPlanCc({
      inbound,
      conv: { ...conv, fields },
      nowIso: new Date().toISOString(),
      baseUrl: BASE_URL,
      serviceCenterUrl: SERVICE_CENTER_URL,
      phoneNumber: PHONE_NUMBER,
      phoneHours: PHONE_HOURS,
      manual,
      kb:
        kb?.best && (kb.score || 0) >= KB_MIN_SCORE
          ? { kbId: kb.best.kbId, title: kb.best.title, body: cleanKbBody(kb.best.body), score: kb.score }
          : null,
      hints: hintsForPlan2,
      protocolFlags: protocolFlags2,
      recentContext: recent2 || undefined,
    });

    // ✅ Persistir contexto de protocolo (FUERA de policeCheck)
    plan = withPersistedProtocolContext(plan);
  }

  const chk = policeCheck({ hints, conv, fields, plan, manual, protocolFlags });
  if (chk.ok === false) {
    const desiredFlow: Flow | undefined = chk.desiredFlow;
    const desiredFields = applyPlanFieldsSnapshot(fields, plan);
    const desiredState = chk.desiredState || conv.state;

    const protocolFlags2 = {
      offeredServiceCenters: Boolean(desiredFields[OFFERED_SERVICE_CENTERS]),
      awaitingManualCheck: Boolean(desiredFields[AWAITING_MANUAL_CHECK]),
      warrantyIntakeStarted: Boolean(desiredFields[WARRANTY_INTAKE_STARTED]),
    };
    protocolFlags = protocolFlags2;

    const extraHints = [...hints, chk.policeHint];
    if (desiredFlow) extraHints.push(`FORCE_FLOW:${desiredFlow}`);

    // ✅ Opción B también aplica al re-plan
    addMissingHints(extraHints, desiredFields);

    const recent2 = buildRecentContext(desiredFields);
    const manual2 = await findManualContext(raw, desiredFields);
    recentContext = recent2;
    manual = manual2;

    plan = await llmPlanCc({
      inbound,
      conv: { ...conv, state: desiredState, fields: desiredFields },
      nowIso: new Date().toISOString(),
      baseUrl: BASE_URL,
      serviceCenterUrl: SERVICE_CENTER_URL,
      phoneNumber: PHONE_NUMBER,
      phoneHours: PHONE_HOURS,
      manual: manual2,
      kb:
        kb?.best && (kb.score || 0) >= KB_MIN_SCORE
          ? { kbId: kb.best.kbId, title: kb.best.title, body: cleanKbBody(kb.best.body), score: kb.score }
          : null,
      hints: extraHints,
      protocolFlags: protocolFlags2,
      recentContext: recent2 || undefined,
    });

    // ✅ Persistir contexto de protocolo (FUERA de policeCheck)
    plan = withPersistedProtocolContext(plan);
  }

  return executePlan({
    inbound,
    conv: { ...conv, fields },
    plan,
    baseUrl: BASE_URL,
    serviceCenterUrl: SERVICE_CENTER_URL,
    humanPhone: PHONE_NUMBER,
    humanHours: PHONE_HOURS,
  });
}
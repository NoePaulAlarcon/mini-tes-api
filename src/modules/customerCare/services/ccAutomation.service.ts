import { ObjectId } from "mongodb";
import { getMongoDb } from "../../../config/mongo";
import type { InboundMessage, ConversationState, LockMode, BotAction } from "../bot/contracts";
import { ccBotCore } from "../bot/ccBotCore";

function getTenantId() {
  return process.env.CC_TENANT_ID || "default";
}
function getChannelId() {
  return process.env.CC_CHANNEL_ID || "wa-main";
}

function readLockMode(ticket: any): LockMode {
  const m = ticket?.lock?.mode ?? ticket?.lockMode ?? ticket?.lock_mode ?? ticket?.lockedMode ?? "BOT";
  return m === "HUMAN" ? "HUMAN" : "BOT";
}

// ✅ CHANGE: preservar CONFIRM
function readBotState(ticket: any): ConversationState {
  const bot = ticket?.bot || {};
  const s = bot?.state;

  return {
    lockMode: readLockMode(ticket),
    state: s === "INTAKE" || s === "CONFIRM" ? s : "FAQ",
    fields: bot?.fields || {},
    missing: Array.isArray(bot?.missing) ? bot.missing : [],
    turnCount: Number.isFinite(bot?.turnCount) ? Number(bot.turnCount) : 0,
  };
}

/** ===== Type guards para BotAction ===== */
type ReplyAction = Extract<BotAction, { type: "reply" }>;
type AskAction = Extract<BotAction, { type: "ask" }>;
type TicketReadyAction = Extract<BotAction, { type: "ticket_ready" }>;

function isReplyAction(a: BotAction): a is ReplyAction {
  return a.type === "reply";
}
function isAskAction(a: BotAction): a is AskAction {
  return a.type === "ask";
}
function isTicketReadyAction(a: BotAction): a is TicketReadyAction {
  return a.type === "ticket_ready";
}

// C) Folio secuencial por año (por tenant+channel)
async function nextFolio(db: any, tenantId: string, channelId: string) {
  const yy = String(new Date().getFullYear()).slice(-2);
  const counters = db.collection("cc_counters");

  const r = await counters.findOneAndUpdate(
    { _id: `cc_folio:${tenantId}:${channelId}:${yy}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after" }
  );

  const seq = r.value?.seq ?? 1;
  return `CC${yy}${String(seq).padStart(5, "0")}`; // CC2600001
}

export async function runCcAutomationOnInbound(params: {
  tenantId?: string;
  channelId?: string;
  channel?: "whatsapp" | "demo";
  waId: string;
  providerMessageId: string;
  text: string;
  timestamp: number;
  ticketId?: string;
}) {
  const tenantId = params.tenantId ?? getTenantId();
  const channelId = params.channelId ?? getChannelId();

  const db = await getMongoDb();
  const tickets = db.collection("cc_tickets");
  const messages = db.collection("cc_messages");
  const audits = db.collection("cc_audits");

  // A) Crear ticket si no existe (OPEN/PENDING)
  let ticket =
    (params.ticketId
      ? await tickets.findOne({ _id: new ObjectId(params.ticketId), tenantId, channelId })
      : await tickets.findOne({ tenantId, channelId, waId: params.waId, status: { $in: ["OPEN", "PENDING"] } })) ||
    null;

  if (!ticket) {
    const created = await tickets.insertOne({
      tenantId,
      channelId,
      waId: params.waId,
      status: "OPEN",
      lock: { mode: "BOT" },
      bot: { state: "FAQ", fields: {}, missing: [], turnCount: 0 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    ticket = await tickets.findOne({ _id: created.insertedId });
  }

  if (!ticket) return { ok: false, reason: "ticket_create_failed" as const };

  const conv = readBotState(ticket);

  const inbound: InboundMessage = {
    tenantId,
    channelId,
    channel: params.channel ?? "whatsapp",
    waId: params.waId,
    ticketId: String(ticket._id),
    providerMessageId: params.providerMessageId,
    text: params.text,
    timestamp: params.timestamp,
  };

  // B) Guardar IN (dedupe por providerMessageId)
  const inUpsert = await messages.updateOne(
    { tenantId, channelId, providerMessageId: params.providerMessageId },
    {
      $setOnInsert: {
        tenantId,
        channelId,
        ticketId: ticket._id,
        waId: params.waId,
        direction: "IN",
        providerMessageId: params.providerMessageId,
        text: params.text,
        meta: { source: "WA" },
        createdAt: new Date(),
      },
    },
    { upsert: true }
  );

  // Si llegó duplicado, no reprocesamos (evita replies duplicados y folios duplicados)
  if (inUpsert.upsertedCount === 0) {
    return { ok: true, ticketId: String(ticket._id), actions: [], deduped: true as const };
  }

  // Ejecutar core
  const result = await ccBotCore({ inbound, conv });

  // D) Ejecutar efectos del ticket_ready + modificar salida visible
  const ticketReady = result.actions.find(isTicketReadyAction);
  let folio: string | null = null;

  if (ticketReady) {
    folio = await nextFolio(db, tenantId, channelId);

    await tickets.updateOne(
      { _id: ticket._id },
      {
        $set: {
          status: "PENDING",
          "ticketing.folio": folio,
          "ticketing.payload": ticketReady.payload,
          "ticketing.readyAt": new Date(),
          "lock.mode": "HUMAN",
          updatedAt: new Date(),
        },
      }
    );

    await audits.insertOne({
      tenantId,
      channelId,
      ticketId: ticket._id,
      waId: params.waId,
      type: "ticket_ready",
      payload: { ...ticketReady, folio },
      createdAt: new Date(),
    });

    // ✅ PATCH: soportar {{folio}} en el copy para evitar duplicado
    // Si ya hay reply, insertamos/reemplazamos folio. Si no, creamos uno.
    const reply = result.actions.find(isReplyAction);
    if (reply) {
      if (reply.text.includes("{{folio}}")) {
        reply.text = reply.text.split("{{folio}}").join(folio);
      } else {
        reply.text = `${reply.text}\n\nFolio: ${folio}`;
      }
    } else {
      result.actions.unshift({
        type: "reply",
        text: `Listo, ya levanté tu caso.\n\nFolio: ${folio}`,
      } as ReplyAction);
    }
  }

  // Persistir estado del bot (sin tocar ticketing)
  if (result.nextState) {
    await tickets.updateOne(
      { _id: ticket._id },
      {
        $set: {
          "bot.state": result.nextState.state ?? conv.state,
          "bot.fields": result.nextState.fields ?? conv.fields,
          "bot.missing": result.nextState.missing ?? conv.missing,
          "bot.turnCount": result.nextState.turnCount ?? conv.turnCount + 1,
          ...(result.nextState.lockMode ? { "lock.mode": result.nextState.lockMode } : {}),
          updatedAt: new Date(),
        },
      }
    );
  }

  // E) Guardar OUT solo para reply/ask (no metas [ticket_ready])
  for (const a of result.actions) {
    if (isReplyAction(a)) {
      await messages.insertOne({
        tenantId,
        channelId,
        ticketId: ticket._id,
        waId: params.waId,
        direction: "OUT",
        providerMessageId: `${params.providerMessageId}:bot:${Date.now()}`,
        text: a.text,
        meta: { action: a, source: "BOT" },
        createdAt: new Date(),
      });
      continue;
    }

    if (isAskAction(a)) {
      await messages.insertOne({
        tenantId,
        channelId,
        ticketId: ticket._id,
        waId: params.waId,
        direction: "OUT",
        providerMessageId: `${params.providerMessageId}:bot:${Date.now()}`,
        text: a.prompt,
        meta: { action: a, source: "BOT" },
        createdAt: new Date(),
      });
      continue;
    }
  }

  // Auditoría y efectos extra: handoff_human (ticket_ready ya se auditó arriba con folio)
  for (const a of result.actions) {
    if (a.type === "handoff_human") {
      await audits.insertOne({
        tenantId,
        channelId,
        ticketId: ticket._id,
        waId: params.waId,
        type: "handoff_human",
        payload: a,
        createdAt: new Date(),
      });

      await tickets.updateOne(
        { _id: ticket._id },
        { $set: { "lock.mode": "HUMAN", updatedAt: new Date() } }
      );
    }
  }

  return { ok: true, ticketId: String(ticket._id), folio, actions: result.actions };
}

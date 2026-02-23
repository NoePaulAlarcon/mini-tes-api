import { Queue } from "bullmq";
import IORedis from "ioredis";
import type { InboundMessage } from "../bot/contracts";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("Falta REDIS_URL en .env");

const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });

export const ccQueue = new Queue<InboundMessage>("customerCare", { connection });

export async function enqueueInbound(msg: InboundMessage) {
  // jobId para dedupe en cola (por canal + providerMessageId)
  const jobId = `${msg.tenantId}:${msg.channelId}:${msg.providerMessageId}`;
  await ccQueue.add("inbound", msg, {
    jobId,
    removeOnComplete: 500,
    removeOnFail: 500,
  });
}

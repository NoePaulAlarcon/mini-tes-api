import "dotenv/config";
import { Worker } from "bullmq";
import IORedis from "ioredis";
import type { InboundMessage } from "../bot/contracts";
import { runCcAutomationOnInbound } from "../services/ccAutomation.service";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("Falta REDIS_URL en .env");

const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });

export function startCustomerCareWorker() {
  const w = new Worker<InboundMessage>(
    "customerCare",
    async (job) => {
      const inbound = job.data;

      console.log("CC job", {
        waId: inbound.waId,
        providerMessageId: inbound.providerMessageId,
        tenantId: inbound.tenantId,
        channelId: inbound.channelId,
        channel: inbound.channel,
      });

      return await runCcAutomationOnInbound({
        tenantId: inbound.tenantId,
        channelId: inbound.channelId,
        channel: inbound.channel,
        waId: inbound.waId,
        providerMessageId: inbound.providerMessageId,
        text: inbound.text,
        timestamp: inbound.timestamp,
        ticketId: inbound.ticketId,
      });
    },
    { connection }
  );

  w.on("active", (job) => console.log("CC active", job.id));
  w.on("completed", (job) => console.log("CC done", job?.id));
  w.on("failed", (job, err) => console.error("CC failed", job?.id, err));

  console.log("✅ CustomerCare Worker listo");
  return w;
}

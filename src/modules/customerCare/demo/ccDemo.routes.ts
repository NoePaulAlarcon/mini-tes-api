import { Router } from "express";
import { z } from "zod";
import fs from "node:fs";
import path from "node:path";

import { enqueueInbound } from "../queues/ccQueue";
import type { InboundMessage } from "../bot/contracts";
import { getManualById } from "../manuals/manualCatalog"; // ajusta si tu ruta difiere

const schema = z.object({
  waId: z.string().min(3),                 // ej: "5211111111111"
  providerMessageId: z.string().min(3),    // ej: "m-0001"
  text: z.string().min(1),
  timestamp: z.number().int().positive().optional(),
});

export const ccDemoRouter = Router();

ccDemoRouter.post("/inbound", async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

  const now = Math.floor(Date.now() / 1000);

  const msg: InboundMessage = {
    tenantId: process.env.CC_TENANT_ID || "taurus",
    channelId: process.env.CC_CHANNEL_ID || "wa-main",
    channel: "demo",
    waId: parsed.data.waId,
    providerMessageId: parsed.data.providerMessageId,
    text: parsed.data.text,
    timestamp: parsed.data.timestamp ?? now,
  };

  await enqueueInbound(msg);
  return res.json({ ok: true, enqueued: true });
});

// ✅ GET /demo/manuals/:id  (si montas ccDemoRouter en /demo)
ccDemoRouter.get("/manuals/:id", (req, res) => {
  const id = String(req.params.id || "");
  const m = getManualById(id);

  if (!m) return res.status(404).send("Manual not found");

  // seguridad: sólo sirve paths del catálogo, nada de input directo
  if (!fs.existsSync(m.filePath)) {
    return res.status(404).send(`Manual file missing: ${path.basename(m.filePath)}`);
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${m.fileName}"`);
  return res.sendFile(m.filePath);
});

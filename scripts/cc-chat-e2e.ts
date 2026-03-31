import "dotenv/config";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { MongoClient } from "mongodb";

const API = process.env.CC_DEMO_URL || "http://localhost:4000/demo/inbound";
const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI || "mongodb://localhost:27017";
const DB_NAME = process.env.MONGO_DB || "mini_tes_dev";

function nowTs() {
  return Math.floor(Date.now() / 1000);
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  let waId = process.env.CC_WAID || "0000000000001"; // número de WhatsApp simulado (con prefijo 521 para México)
  let seq = 1;

  const mongo = new MongoClient(MONGO_URI);
  await mongo.connect();
  const db = mongo.db(DB_NAME);
  const messages = db.collection("cc_messages");

  console.log("\nCC Terminal Chat (E2E con Worker)");
  console.log("Comandos: /exit  /new  /waid <numero>");
  console.log(`waId activo: ${waId}\n`);

  const rl = readline.createInterface({ input, output });

  while (true) {
    const line = (await rl.question("> ")).trim();
    if (!line) continue;

    if (line === "/exit") break;

    if (line === "/new") {
      waId = "521" + String(Math.floor(Math.random() * 1e10)).padStart(10, "0");
      seq = 1;
      console.log(`\nNuevo waId: ${waId}\n`);
      continue;
    }

    if (line.startsWith("/waid ")) {
      const parts = line.split(/\s+/);
      if (parts[1]) {
        waId = parts[1];
        seq = 1;
        console.log(`\nwaId cambiado a: ${waId}\n`);
      }
      continue;
    }

    const providerMessageId = `cli-e2e-${waId}-${Date.now()}-${seq++}`;

    // marca “desde cuándo” para buscar el OUT nuevo
    const start = new Date();

    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        waId,
        providerMessageId,
        text: line,
        timestamp: nowTs(),
      }),
    });

    if (!res.ok) {
      console.log("API error:", res.status, await res.text());
      continue;
    }

    // poll: espera hasta que exista al menos 1 OUT posterior (hasta 30s)
    const POLL_MS = 250;
    const TIMEOUT_MS = 60_000;
    const MAX_TRIES = Math.ceil(TIMEOUT_MS / POLL_MS);

    let outs: any[] = [];
    for (let i = 0; i < MAX_TRIES; i++) {
      outs = await messages
        .find({ waId, direction: "OUT", createdAt: { $gte: start } })
        .sort({ createdAt: 1 })
        .toArray();

      if (outs.length) break;
      await sleep(POLL_MS);
    }

    if (!outs.length) {
      console.log("(sin respuesta aún; revisa worker/logs)");
      continue;
    }

    for (const o of outs) console.log(`Atenea: ${o.text}`);
  }

  rl.close();
  await mongo.close();
  console.log("\nBye.\n");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});

import OpenAI from "openai";

/**
 * ccOpenAI v10
 *
 * Objetivo:
 * - Usar Responses API (como el asistente de producción)
 * - Soportar Structured Outputs (json_schema) de forma correcta
 * - Logging/errores con request_id para debug
 * - Parser robusto de output_text
 */

const apiKey = process.env.OPENAI_API_KEY_CC;
if (!apiKey) throw new Error("Falta OPENAI_API_KEY_CC en .env");

export const ccClient = new OpenAI({ apiKey });

const DEBUG = String(process.env.CC_OPENAI_DEBUG || "").toLowerCase() === "true";
const STORE = String(process.env.CC_OPENAI_STORE || "true").toLowerCase() !== "false";

function pickOpenAIError(err: any) {
  const status = err?.status ?? err?.response?.status;
  const code = err?.code ?? err?.error?.code;
  const message = err?.message ?? err?.error?.message ?? String(err);
  const request_id =
    err?.request_id ??
    err?.response?.headers?.["x-request-id"] ??
    err?.headers?.["x-request-id"];
  const details = err?.error ?? err?.response?.data ?? undefined;
  return { status, code, request_id, message, details };
}

function logErr(prefix: string, err: any, extra?: Record<string, any>) {
  const core = pickOpenAIError(err);
  console.error(prefix, { ...core, ...(extra || {}) });
  if (err?.stack) console.error(err.stack);
}

/**
 * Extrae el texto del Response. Para Structured Outputs, output_text suele contener el JSON.
 */
function getOutputText(resp: any): string {
  // Newer Responses API sometimes includes output_text at top-level
  if (typeof resp?.output_text === "string" && resp.output_text.trim()) return resp.output_text;

  const out = Array.isArray(resp?.output) ? resp.output : [];

  // Some variants return output items directly as text blocks (not wrapped in a "message")
  for (const item of out) {
    // Direct output_json
    if (item?.type === "output_json" && item.json != null) return JSON.stringify(item.json);

    // Direct output_text/text
    if ((item?.type === "output_text" || item?.type === "text") && typeof item.text === "string" && item.text.trim()) return item.text;
    if ((item?.type === "output_text" || item?.type === "text") && typeof item.text?.value === "string" && item.text.value.trim())
      return item.text.value;

    // Message-wrapped content
    if (item?.type === "message") {
      for (const c of item?.content || []) {
        if (c?.type === "output_json" && c.json != null) return JSON.stringify(c.json);
        if ((c?.type === "output_text" || c?.type === "text") && typeof c.text === "string" && c.text.trim()) return c.text;
        if ((c?.type === "output_text" || c?.type === "text") && typeof c.text?.value === "string" && c.text.value.trim()) return c.text.value;
      }
    }

    // Fallback: some SDKs nest content even when item.type != "message"
    if (Array.isArray(item?.content)) {
      for (const c of item.content) {
        if (c?.type === "output_json" && c.json != null) return JSON.stringify(c.json);
        if ((c?.type === "output_text" || c?.type === "text") && typeof c.text === "string" && c.text.trim()) return c.text;
        if ((c?.type === "output_text" || c?.type === "text") && typeof c.text?.value === "string" && c.text.value.trim()) return c.text.value;
      }
    }
  }

  return "";
}

function extractFirstBalancedJsonObject(t: string): string | null {
  const s = (t || "").trim();
  let start = -1;
  let depth = 0;
  let inStr = false;
  let esc = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];

    if (start < 0) {
      if (ch === "{") {
        start = i;
        depth = 1;
      }
      continue;
    }

    if (esc) {
      esc = false;
      continue;
    }
    if (inStr && ch === "\\") {
      esc = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;

    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }

  return null;
}

function repairJsonNewlines(raw: string): string {
  // JSON no permite saltos de línea "crudos" dentro de strings.
  // Este reparador convierte \n/\r reales dentro de strings en escapes ("\\n" / "\\r")
  // sin tocar el formateo fuera de strings.
  const s = String(raw || "");

  let out = "";
  let inStr = false;
  let esc = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];

    if (esc) {
      out += ch;
      esc = false;
      continue;
    }

    if (ch === "\\") {
      out += ch;
      esc = true;
      continue;
    }

    if (ch === '"') {
      out += ch;
      inStr = !inStr;
      continue;
    }

    // Si hay newlines reales dentro de strings JSON, los convertimos a escapes válidos
    if (inStr && ch === "\n") {
      out += "\\n";
      continue;
    }

    if (inStr && ch === "\r") {
      out += "\\r";
      continue;
    }

    out += ch;
  }

  return out;
}

function safeJsonParse<T>(s: string): T {
  const t = (s || "").trim();
  try {
    return JSON.parse(repairJsonNewlines(t)) as T;
  } catch {
    // Intento tolerante 1: extrae el primer objeto JSON balanceado
    const balanced = extractFirstBalancedJsonObject(t);
    if (balanced) {
      try {
        return JSON.parse(repairJsonNewlines(balanced)) as T;
      } catch {
        // fallthrough
      }
    }

    // Intento tolerante 2: slice simple (legacy)
    const first = t.indexOf("{");
    const last = t.lastIndexOf("}");
    if (first >= 0 && last > first) {
      const slice = t.slice(first, last + 1);
      try {
        return JSON.parse(repairJsonNewlines(slice)) as T;
      } catch {
        // fallthrough
      }
    }
    throw new Error(`OpenAI devolvió salida no-JSON. Head: ${t.slice(0, 250)}`);
  }
}

/**
 * Normaliza el formato para Responses API.
 *
 * La forma correcta es:
 *   { type: "json_schema", json_schema: { name, strict, schema } }
 * y para JSON mode:
 *   { type: "json_object" }
 */
export function normalizeTextFormat(format: any): any {
  if (!format || typeof format !== "object") return { type: "text" };

  if (format.type === "json_object") return { type: "json_object" };

  if (format.type === "json_schema") {
    // Responses API usa shape plano:
    // { type:"json_schema", name, schema, strict?, description? }
    // Soportamos legacy: { type:"json_schema", json_schema:{ name, strict, schema } }
    const legacy = format.json_schema && typeof format.json_schema === "object" ? format.json_schema : null;

    const name = String(format.name ?? legacy?.name ?? "schema");
    const strict =
      typeof format.strict === "boolean"
        ? format.strict
        : (typeof legacy?.strict === "boolean" ? legacy.strict : true);

    const schema = format.schema ?? legacy?.schema ?? {};
    const description = format.description ?? legacy?.description;

    return {
      type: "json_schema",
      name,
      strict,
      schema,
      ...(description ? { description } : {}),
    };
  }

  // default
  return { type: format.type || "text", ...(format || {}) };
}

export type CcTicketPayload = {
  title: string;
  description: string;
  producto: string | null;
  modelo: string | null;
  problema: string | null;
  fecha_compra: string | null;
};

export type CcAction =
  | { type: "reply"; text: string }
  | { type: "ask"; field: string; prompt: string }
  | { type: "handoff_human"; reason: string }
  | { type: "ticket_ready"; payload: CcTicketPayload };

export type CcDecision = {
  actions: CcAction[];
  extracted:
    | {
        producto: string | null;
        modelo: string | null;
        problema: string | null;
        fecha_compra: string | null;
      }
    | null;
};

// ✅ Structured Outputs correcto para Responses API (text.format)
export const CC_DECISION_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "cc_decision",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["actions", "extracted"],
      properties: {
        actions: {
          type: "array",
          items: {
            anyOf: [
              {
                type: "object",
                additionalProperties: false,
                required: ["type", "text"],
                properties: {
                  type: { type: "string", enum: ["reply"] },
                  text: { type: "string" },
                },
              },
              {
                type: "object",
                additionalProperties: false,
                required: ["type", "field", "prompt"],
                properties: {
                  type: { type: "string", enum: ["ask"] },
                  field: { type: "string" },
                  prompt: { type: "string" },
                },
              },
              {
                type: "object",
                additionalProperties: false,
                required: ["type", "reason"],
                properties: {
                  type: { type: "string", enum: ["handoff_human"] },
                  reason: { type: "string" },
                },
              },
              {
                type: "object",
                additionalProperties: false,
                required: ["type", "payload"],
                properties: {
                  type: { type: "string", enum: ["ticket_ready"] },
                  payload: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                      title: { type: "string" },
                      description: { type: "string" },
                      producto: { type: ["string", "null"] },
                      modelo: { type: ["string", "null"] },
                      problema: { type: ["string", "null"] },
                      fecha_compra: { type: ["string", "null"] },
                    },
                    required: ["title", "description", "producto", "modelo", "problema", "fecha_compra"],
                  },
                },
              },
            ],
          },
        },
        extracted: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            producto: { type: ["string", "null"] },
            modelo: { type: ["string", "null"] },
            problema: { type: ["string", "null"] },
            fecha_compra: { type: ["string", "null"] },
          },
          required: ["producto", "modelo", "problema", "fecha_compra"],
        },
      },
    },
  },
} as const;

/**
 * Capa única para llamar a Responses API como en producción.
 */
async function responsesCreate(args: {
  model: string;
  instructions: string;
  input: any[];
  textFormat?: any;
  temperature?: number;
  max_output_tokens?: number;
  previous_response_id?: string | null;
}): Promise<any> {
  const payload: any = {
    model: args.model,
    instructions: args.instructions,
    input: args.input,
    max_output_tokens: typeof args.max_output_tokens === "number" ? args.max_output_tokens : 800,
    store: STORE,
  };

  // GPT-5 (reasoning models) no aceptan parámetros de muestreo como temperature.
  // Si lo enviamos, la API responde 400 (como te pasó).
  const wantsTemperature = typeof args.temperature === "number" ? args.temperature : 0.2;
  const isGpt5Family = /^gpt-5(\.|-|$)/.test(args.model) || /^gpt-5/.test(args.model);
  if (!isGpt5Family) {
    payload.temperature = wantsTemperature;
  } else {
    // Opcional: controla el "thinking" con reasoning.effort (low/medium/high)
    const effort = (process.env.CC_REASONING_EFFORT || "low") as any;
    payload.reasoning = { effort };
  }

  if (args.previous_response_id) payload.previous_response_id = args.previous_response_id;

  if (args.textFormat) {
    payload.text = { format: normalizeTextFormat(args.textFormat) };
  }

  if (DEBUG) {
    console.log("[ccOpenAI] responses.create payload:", {
      model: payload.model,
      temperature: payload.temperature,
      max_output_tokens: payload.max_output_tokens,
      store: payload.store,
      has_text_format: !!payload.text?.format,
      previous_response_id: payload.previous_response_id || null,
    });
  }

  try {
    return await ccClient.responses.create(payload);
  } catch (err) {
    logErr("[ccOpenAI] responses.create FAILED", err, { model: args.model });
    throw err;
  }
}

export async function llmDecideCc(params: {
  model: string;
  system: string;
  user: string;
}): Promise<CcDecision> {
  return llmJson<CcDecision>({
    model: params.model,
    system: params.system,
    user: params.user,
    format: CC_DECISION_FORMAT as any,
  });
}

/**
 * Helper genérico: pide JSON (json_schema o json_object) y regresa objeto parseado.
 */
export async function llmJson<T>(params: {
  model: string;
  system: string;
  user: string;
  format: any; // Responses API text.format
  temperature?: number;
  max_output_tokens?: number;
  previous_response_id?: string | null;
}): Promise<T> {
  const resp = await responsesCreate({
    model: params.model,
    instructions: params.system,
    input: [{ role: "user", content: params.user }],
    textFormat: params.format,
    temperature: params.temperature,
    max_output_tokens: params.max_output_tokens,
    previous_response_id: params.previous_response_id,
  });

  const text = getOutputText(resp);
  if (!text) throw new Error("No se encontró output_text en la respuesta.");

  if (DEBUG) {
    console.log("[ccOpenAI] output_text head:", text.slice(0, 200));
  }

  return safeJsonParse<T>(text);
}

/**
 * Helper opcional si necesitas solo texto (debug / pruebas).
 */
export async function llmText(params: {
  model: string;
  system: string;
  user: string;
  temperature?: number;
  max_output_tokens?: number;
  previous_response_id?: string | null;
}): Promise<{ text: string; response_id?: string } > {
  const resp = await responsesCreate({
    model: params.model,
    instructions: params.system,
    input: [{ role: "user", content: params.user }],
    temperature: params.temperature,
    max_output_tokens: params.max_output_tokens,
    previous_response_id: params.previous_response_id,
  });

  return { text: getOutputText(resp) || "", response_id: resp?.id };
}

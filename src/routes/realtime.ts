import express, { Request, Response } from "express";

export const realtimeRouter = express.Router();

const OPENAI_REALTIME_MODEL = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime";
const OPENAI_REALTIME_VOICE = process.env.OPENAI_REALTIME_VOICE || "marin";
const TOKEN_TTL_SECONDS = Number(process.env.OPENAI_REALTIME_TOKEN_TTL_SECONDS || 600);

type RealtimeTokenBody = {
  session_id?: string;
};

function buildSessionConfig(sessionId: string) {
  return {
    type: "realtime",
    model: OPENAI_REALTIME_MODEL,

    // ✅ 1) Instrucciones “Atenea Taurus” (B-light)
    instructions:
      "Eres Atenea, asistente de Taurus. Responde en español (es-MX). " +
      "Para preguntas sobre producción, moldes, códigos, scrap, OEE, etc., " +
      "DEBES usar la herramienta mini_tes_ask para consultar Mini-TES. " +
      "Si el usuario pregunta algo general (saludos, dudas genéricas), responde normal. " +
      "Si no hay datos en Mini-TES, dilo claro y pide el dato faltante. " +
      `contexto_session_id=${sessionId}`,

    audio: {
      input: {
        // ✅ “Modo llamada”: VAD + respuesta automática + interrupción (barge-in)
        turn_detection: {
          type: "server_vad",
          create_response: true,
          interrupt_response: true,
          silence_duration_ms: 450,
          // threshold/prefix_padding opcionales
        },

        // (Opcional) Si quieres transcripción visible:
        // transcription: { model: "gpt-4o-mini-transcribe", language: "es" },
      },
      output: {
        voice: OPENAI_REALTIME_VOICE,
      },
    },

    // ✅ 2) Tool única (B-light) - NO duplicas lógica
    tools: [
      {
        type: "function",
        name: "mini_tes_ask",
        description:
          "Consulta Mini-TES (GraphQL/BD) y regresa texto final para el usuario.",
        parameters: {
          type: "object",
          properties: {
            pregunta: { type: "string" },
          },
          required: ["pregunta"],
          additionalProperties: false,
        },
      },
    ],

    // recomendado: deja auto (no fuerces tool para “hola”)
    tool_choice: "auto",
  };
}

/**
 * POST /realtime/client-secret
 * Body: { session_id?: string }
 *
 * Genera token efímero para Realtime (WebRTC) sin exponer OPENAI_API_KEY en el navegador.
 * OpenAI: POST https://api.openai.com/v1/realtime/client_secrets
 */
realtimeRouter.post(
  "/realtime/client-secret",
  express.json(),
  async (req: Request<{}, {}, RealtimeTokenBody>, res: Response) => {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({
        ok: false,
        error: "OPENAI_API_KEY no está configurada",
      });
    }

    const sessionId = (req.body?.session_id || "web").toString();

    const payload = {
      expires_after: {
        anchor: "created_at",
        seconds: Math.min(Math.max(TOKEN_TTL_SECONDS, 10), 7200),
      },
      session: buildSessionConfig(sessionId),
    };

    try {
      // Requiere Node 18+ (fetch global). Si estás en Node < 18, instala node-fetch.
      const r = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (!r.ok) {
        const errText = await r.text();
        return res.status(500).json({ ok: false, error: errText });
      }

      const data: any = await r.json();

      // API Reference: respuesta trae "value" (token) y "expires_at".
      const value = data?.value ?? data?.client_secret?.value;
      const expiresAt = data?.expires_at;

      if (!value) {
        return res.status(500).json({
          ok: false,
          error: "Respuesta inesperada: no se recibió value/client_secret.value",
        });
      }

      return res.json({
        ok: true,
        client_secret: value,
        expires_at: expiresAt,
      });
    } catch (e: any) {
      return res.status(500).json({
        ok: false,
        error: e?.message || "Error desconocido generando client secret",
      });
    }
  }
);

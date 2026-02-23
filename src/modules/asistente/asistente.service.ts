import { openai, MODEL } from "../../config/openai";
import { todayLocalStr } from "../../config/time";
import { SmartContext } from "./asistente.context";
import { TOOLS } from "./asistente.tools";
import {
  extractMoldeId,
  extractCodigo,
  extractMaq,
  extractMonthFilter,
  extractDayFilter,
  extractDateRange,
  wantsAllHistory,
  wantsMoldeInfo,
  wantsMetrics,
  wantsCodigosAsociados,
  wantsAllMachines, // ✅ NUEVO
} from "./asistente.extractors";
import { cleanFilters, hasRealDateFilter, enforceUserDrivenFilters } from "./asistente.filters";
import { AsistenteRepo } from "./asistente.repo";

type AnyObj = Record<string, any>;

const DEBUG = String(process.env.ASSISTENTE_DEBUG || "").toLowerCase() === "true";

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

function userFacingError(err: any) {
  if (!DEBUG) return "Disculpa, tuve un problema técnico. ¿Podrías intentar de nuevo?";
  const core = pickOpenAIError(err);
  return `Error técnico OpenAI (${core.status ?? "sin-status"}${core.code ? `/${core.code}` : ""}) - ${
    core.message || "sin mensaje"
  }${core.request_id ? ` | request_id: ${core.request_id}` : ""}`;
}

function isShortMoldeId(mid: string | null) {
  if (!mid) return false;
  const s = String(mid).toUpperCase();
  return /^MOL-\d+$/i.test(s);
}
function hasToolCalls(resp: any) {
  return (resp?.output || []).some((it: any) => it?.type === "function_call");
}



export class HybridAssistantService {
  private context = new SmartContext(10);
  private repo = new AsistenteRepo();

  private async responsesCreate(args: {
    instructions: string;
    input: any[];
    tools: any[];
    tool_choice: any;
    temperature: number;
    max_output_tokens: number;
    previous_response_id?: string | null;
  }) {
    const payload: any = {
      model: MODEL,
      instructions: args.instructions,
      input: args.input,
      tools: args.tools,
      tool_choice: args.tool_choice,
      temperature: args.temperature,
      max_output_tokens: args.max_output_tokens,
      store: true,
    };
    if (args.previous_response_id) payload.previous_response_id = args.previous_response_id;
    return openai.responses.create(payload);
  }

  private async executeTool(name: string, args: AnyObj): Promise<any> {
    if (name === "get_molde") {
      const r = await this.repo.getMolde(args.molde_id || "");
      if (!r.found) {
        return {
          success: true,
          found: false,
          molde_id: r.molde_id,
          message: `No encontré el molde ${r.molde_id}. ¿Quieres que busque por descripción?`,
        };
      }
      return { success: true, found: true, molde: r.molde };
    }

    if (name === "buscar_molde") {
      const r = await this.repo.buscarMolde({
        descripcion: args.descripcion,
        tonelaje: args.tonelaje,
        tonelaje_min: args.tonelaje_min,
        tonelaje_max: args.tonelaje_max,
      });
      return { success: true, ...r };
    }

    if (name === "query_produccion") {
      const payload = { ...(args || {}) };
      payload.filters = cleanFilters(payload.filters || {});
      const r = await this.repo.queryProduccion(payload);
      return { success: true, rows: r.rows, data: r.data.slice(0, 20), pipeline: r.pipeline };
    }

    if (name === "comparar_moldes") {
      const r = await this.repo.compararMoldes({
        moldes: args.moldes || [],
        kpi: args.kpi,
        periodo: args.periodo || "ultimo_mes",
      });

      const kpi = args.kpi;
      const reverse = !(kpi === "scrap_pct" || kpi === "scrap_abs" || kpi === "nok");
      const sorted = [...r.data].sort((a, b) => {
        const av = Number(a[kpi] ?? 0);
        const bv = Number(b[kpi] ?? 0);
        return reverse ? bv - av : av - bv;
      });

      return {
        success: true,
        comparacion: sorted,
        mejor: sorted[0]?.molde ?? null,
        kpi,
        periodo: args.periodo || "ultimo_mes",
        pipeline: r.pipeline,
      };
    }

    if (name === "list_codigos_por_molde") {
      const r = await this.repo.listCodigosPorMolde({
        molde_id: args.molde_id || "",
        periodo: args.periodo || "todo",
        maquinas: args.maquinas,
      });
      return {
        success: true,
        molde_id: String(args.molde_id || "").trim().toUpperCase(),
        periodo: args.periodo || "todo",
        total_codigos: r.rows,
        codigos: r.data,
        pipeline: r.pipeline,
      };
    }

    return { success: false, error: `Tool desconocida: ${name}` };
  }

  private async runWithTools(params: {
    systemPrompt: string;
    input: any[];
    tools: any[];
    tool_choice: any;
    temperature: number;
    prev_id?: string | null;
    maxLoops?: number;

    // contexto para reglas anti-filtros inventados / completado de args
    session_id: string;
    pregunta: string;
    molde_id: string | null;
    codigo: string | null;
    maq: any; // number | null

    asked_molde_explicit: boolean;
    asked_codigo_explicit: boolean;
    asked_maquina_explicit: boolean;

    month_filter: string | null;
    day_filter: string | null;
    date_range: any;
    full_history: boolean;
  }) {
    let response: any = await this.responsesCreate({
      instructions: params.systemPrompt,
      input: params.input,
      tools: params.tools,
      tool_choice: params.tool_choice,
      temperature: params.temperature,
      max_output_tokens: 1200,
      previous_response_id: params.prev_id || undefined,
    });

    for (let loop = 0; loop < (params.maxLoops ?? 8); loop++) {
      const outputItems = response.output || [];
      const toolCalls = outputItems.filter((it: any) => it?.type === "function_call");
      if (!toolCalls.length) return response;

      const outputs: any[] = [];

      for (const tc of toolCalls) {
        const funcName = tc.name;
        let funcArgs: AnyObj = {};
        try {
          funcArgs = typeof tc.arguments === "string" ? JSON.parse(tc.arguments) : tc.arguments || {};
        } catch {
          funcArgs = {};
        }

        // -------- regla dura anti-filtros inventados --------
        if (funcName === "query_produccion") {
          let f = cleanFilters(funcArgs.filters || {});

          const user_asked_molde = params.asked_molde_explicit;
          const user_asked_codigo = params.asked_codigo_explicit;
          const user_asked_maquina = params.asked_maquina_explicit;

          const last = this.context.getLastEntities(params.session_id);
          const molde_ctx = params.molde_id || last.molde_id;
          const codigo_ctx = params.codigo || last.codigo;
          const maq_ctx = params.maq !== null ? params.maq : last.maq;

          let hasAnyDate = hasRealDateFilter(f);

          const isCodigosAsociados = wantsCodigosAsociados(params.pregunta) && !!(user_asked_molde && molde_ctx);

          if (isCodigosAsociados) {
            delete f.codigo;
            delete f.maquina;
            delete f.maquinas;

            funcArgs.kpi = "total_piezas";
            funcArgs.group_by = ["codigo"];
            funcArgs.order_by = [{ field: "total_piezas", dir: "desc" }];
            funcArgs.limit = 200;

            f.relative = "todo";

            if (user_asked_molde && molde_ctx && !f.molde) f.molde = molde_ctx;
          } else {
            if (user_asked_molde && molde_ctx && !f.molde) f.molde = molde_ctx;
            if (user_asked_codigo && codigo_ctx && !f.codigo) f.codigo = codigo_ctx;

            // 👇 OJO: si es "todas las máquinas", NO metemos f.maquina
            const allMachines = wantsAllMachines(params.pregunta);

            if (
              !allMachines &&
              user_asked_maquina &&
              maq_ctx !== null &&
              maq_ctx !== undefined &&
              !f.maquina &&
              !(Array.isArray(f.maquinas) && f.maquinas.length)
            ) {
              f.maquina = Number(maq_ctx);
            }

            // ✅ NUEVO: “todas las máquinas” = dimensión, no filtro
            if (allMachines) {
              delete f.maquina;
              delete f.maquinas;

              // fuerza agrupación por máquina
              funcArgs.group_by = ["maquina"];
            }
          }

          // ---- Fechas / período (tu lógica) ----
          if (params.date_range && !f.date_range) {
            f.date_range = params.date_range;
            hasAnyDate = true;
          }
          if (params.month_filter) {
            if (!hasAnyDate || (f.month && !String(f.month).match(/^20\d{2}-(0[1-9]|1[0-2])$/))) {
              f.month = params.month_filter;
              hasAnyDate = true;
            }
          }
          if (params.day_filter && !hasAnyDate) {
            f.day = params.day_filter;
            hasAnyDate = true;
          }
          if (!hasAnyDate && params.full_history && !f.relative) f.relative = "todo";

          f = enforceUserDrivenFilters(f, { user_asked_codigo, user_asked_maquina });

          // ---- REGLA DURA FINAL ----
          if (!user_asked_codigo) delete f.codigo;

          // Si dijo "todas las máquinas", debe quedar sin filtro, aunque "pidió máquina"
          const allMachinesFinal = wantsAllMachines(params.pregunta);

          if (!user_asked_maquina || allMachinesFinal) {
            delete f.maquina;
            delete f.maquinas;
          }

          if (!user_asked_molde) delete f.molde;

          f = cleanFilters(f);
          funcArgs.filters = f;
        }

        if (funcName === "get_molde") {
          const last = this.context.getLastEntities(params.session_id);
          const molde_ctx = params.molde_id || last.molde_id;
          if (params.asked_molde_explicit && molde_ctx && !funcArgs.molde_id) funcArgs.molde_id = molde_ctx;
        }

        if (funcName === "list_codigos_por_molde") {
          const last = this.context.getLastEntities(params.session_id);
          const molde_ctx = params.molde_id || last.molde_id;
          if (params.asked_molde_explicit && molde_ctx && !funcArgs.molde_id) funcArgs.molde_id = molde_ctx;
        }

        // MUY IMPORTANTE: nunca dejes que un error rompa el ciclo sin devolver output
        let result: any;
        try {
          result = await this.executeTool(funcName, funcArgs);
        } catch (err: any) {
          result = { success: false, error: String(err?.message || err) };
        }

        // ✅ fallback automático cuando “último mes” viene vacío
        let finalResult: any = result;

        if (funcName === "query_produccion" && result?.success && Number(result?.rows) === 0) {
          const userGaveDate =
            !!params.date_range ||
            !!params.month_filter ||
            !!params.day_filter ||
            !!params.full_history ||
            hasRealDateFilter((funcArgs?.filters as any) || {});

          if (!userGaveDate) {
            const retryArgs: AnyObj = {
              ...funcArgs,
              filters: { ...((funcArgs?.filters as any) || {}), relative: "todo" },
            };

            let retry: any;
            try {
              retry = await this.executeTool(funcName, retryArgs);
            } catch (err: any) {
              retry = { success: false, error: String(err?.message || err) };
            }

            if (retry?.success && Number(retry?.rows) > 0) {
              retry.meta = { fallback: "ultimo_mes -> todo" };
              finalResult = retry;
            } else {
              finalResult = result;
            }
          }
        }

        outputs.push({
          type: "function_call_output",
          call_id: tc.call_id,
          output: JSON.stringify(finalResult),
        });
      }

      const prev = this.context.getLastEntities(params.session_id);
      this.context.setLastEntities(params.session_id, {
        molde_id: params.molde_id || prev.molde_id || null,
        codigo: params.codigo || prev.codigo || null,
        maq: params.maq !== null ? params.maq : (prev.maq ?? null),
      });

      response = await this.responsesCreate({
        instructions: params.systemPrompt,
        input: outputs,
        tools: params.tools,
        tool_choice: "auto",
        temperature: params.temperature,
        max_output_tokens: 1200,
        previous_response_id: response.id,
      });
    }

    // Si llegaste al límite, puede quedar “pendiente” (con function_call). Regresamos tal cual y NO lo persistimos.
    return response;
  }


  async processQuery(preguntaRaw: string, session_id = "default") {
    const pregunta = String(preguntaRaw || "").trim();
    if (!pregunta) return "Por favor, escribe una pregunta válida.";

    const userName = this.context.getUserName(session_id);
    const today = todayLocalStr();

    const systemPrompt = `Eres Atenea, la asistente de IA de Taurus. Experta en producción industrial y moldes de inyección.
FECHA ACTUAL (PLANTA): ${today}
${userName ? `USUARIO: ${userName}` : ""}

REGLAS:
1) Si piden info/ficha de un molde → usa get_molde
2) Si preguntan por scrap/OEE/eficiencia/piezas → usa query_produccion
3) Si buscan un molde sin saber el código → usa buscar_molde
4) Si quieren comparar moldes → usa comparar_moldes
5) Si preguntan QUÉ CÓDIGOS/PIEZAS usa un molde → usa list_codigos_por_molde (NO query_produccion con filters.codigo)
6) Si NO especifican período, query_produccion usa ÚLTIMO MES por defecto (intencional).
7) Si el usuario da un rango (ej. 2024-01-01 a 2025-01-09), usa filters.date_range = ["YYYY-MM-DD","YYYY-MM-DD"].
8) Si el usuario pide histórico completo ("desde el inicio", "todo el histórico"), usa filters.relative="todo".
9) NO uses join a menos que necesites datos del catálogo.
10) NO inventes filtros que el usuario no dio: si no mencionó máquina o código específico, NO los agregues.
11) Explica resultados claro y accionable. Cierra con 1 pregunta breve o 2-3 opciones.`;

    // --- extracción base ---
    let molde_id = extractMoldeId(pregunta);
    const codigo = extractCodigo(pregunta);
    const maq = extractMaq(pregunta);

    const month_filter = extractMonthFilter(pregunta);
    const day_filter = extractDayFilter(pregunta);
    const date_range = extractDateRange(pregunta);
    const full_history = wantsAllHistory(pregunta);

    // --- si viene molde corto (MOL-1234), intenta resolverlo a ID real (si existe) ---
    if (molde_id && isShortMoldeId(molde_id)) {
      try {
        const rr = await this.repo.getMolde(molde_id);
        if (rr?.found && rr?.molde_id) molde_id = rr.molde_id;
      } catch {}
    }

    // ---- Qué pidió el usuario en ESTA pregunta (regla dura) ----
    const asked_molde_explicit =
      !!molde_id ||
      /(?:^|\W)molde(?:\W|$)/i.test(pregunta) ||
      /\b(ese|ese mismo|el mismo)\s+molde\b/i.test(pregunta);

    const asked_codigo_explicit =
      !!codigo ||
      /(?:^|\W)c[oó]digo(?:s)?(?:\W|$)/i.test(pregunta) ||
      /\b(ese|ese mismo|el mismo)\s+c[oó]digo\b/i.test(pregunta);

    const asked_maquina_explicit =
      maq !== null ||
      /(?:^|\W)maq(?:uina)?s?(?:\W|$)/i.test(pregunta) ||
      /\b(esa|esa misma|la misma)\s+maq(?:uina)?\b/i.test(pregunta);

    // Contexto previo
    const last0 = this.context.getLastEntities(session_id);
    const molde_ctx0 = molde_id || last0.molde_id;
    const codigo_ctx0 = codigo || last0.codigo;
    const maq_ctx0 = maq !== null ? maq : last0.maq;

    // --- tool_choice robusto (soporta "ese molde") ---
    let tool_choice: any = "auto";
    if (asked_molde_explicit && molde_ctx0 && wantsMoldeInfo(pregunta)) {
      tool_choice = { type: "function", name: "get_molde" };
    } else if (asked_molde_explicit && molde_ctx0 && wantsCodigosAsociados(pregunta)) {
      tool_choice = { type: "function", name: "list_codigos_por_molde" };
    } else if (
      wantsMetrics(pregunta) &&
      ((asked_molde_explicit && !!molde_ctx0) ||
        (asked_codigo_explicit && !!codigo_ctx0) ||
        (asked_maquina_explicit && (maq_ctx0 !== null && maq_ctx0 !== undefined)) ||
        !!date_range ||
        !!full_history)
    ) {
      tool_choice = { type: "function", name: "query_produccion" };
    }

    // Evita tool calls accidentales en saludos / charla corta
    const isSmallTalk =
      /^[\s!¡.,]*(hola|buenas|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|que\s+tal|qué\s+tal|como\s+estas|cómo\s+estás|gracias|muchas\s+gracias|ok|vale|listo)[\s!¡.,]*$/i.test(
        pregunta
      );

    const toolsForCall = isSmallTalk ? ([] as any[]) : (TOOLS as any);

    // En saludo "puro" no forces tools (y al no pasar tools, el modelo no puede tool-callearnos)
    if (isSmallTalk) {
      tool_choice = "auto";
    }

    const isAnalytical = wantsMetrics(pregunta) || !!molde_id;
    const temperature = isAnalytical ? 0.3 : 0.7;

    const prev_id = this.context.getLastResponseId(session_id);

    try {
      const response: any = await this.runWithTools({
        systemPrompt,
        input: [{ role: "user", content: pregunta }],
        tools: toolsForCall,
        tool_choice,
        temperature,
        prev_id: prev_id || undefined,
        maxLoops: 8,

        session_id,
        pregunta,
        molde_id,
        codigo,
        maq,

        asked_molde_explicit,
        asked_codigo_explicit,
        asked_maquina_explicit,

        month_filter,
        day_filter,
        date_range,
        full_history,
      });

      const respuesta =
        String(response.output_text || "").trim() ||
        "No pude generar una respuesta. ¿Podrías reformular tu pregunta?";

      // Nunca guardes lastResponseId si la respuesta trae function_call (pendiente)
      if (!hasToolCalls(response)) {
        this.context.setLastResponseId(session_id, response.id);
      }

      this.context.add(session_id, pregunta, respuesta);
      return respuesta;
    } catch (e: any) {
      logErr("[asistente] error principal", e, {
        model: MODEL,
        prev_id: prev_id || null,
        tool_choice: tool_choice === "auto" ? "auto" : tool_choice?.name,
      });

      try {
        const msg = String(pickOpenAIError(e)?.message || "");
        if (msg.includes("No tool output found")) {
          this.context.setLastResponseId(session_id, null as any);
        }

        const history = this.context.getMessages(session_id);
        const statelessInput = [...history, { role: "user", content: pregunta }];

        const response: any = await this.runWithTools({
          systemPrompt,
          input: statelessInput,
          tools: toolsForCall,
          tool_choice,
          temperature,
          maxLoops: 8,

          session_id,
          pregunta,
          molde_id,
          codigo,
          maq,

          asked_molde_explicit,
          asked_codigo_explicit,
          asked_maquina_explicit,

          month_filter,
          day_filter,
          date_range,
          full_history,
        });

        const respuesta = String(response.output_text || "").trim() || userFacingError(e);

        if (!hasToolCalls(response)) {
          this.context.setLastResponseId(session_id, response.id);
        }

        this.context.add(session_id, pregunta, respuesta);
        return respuesta;
      } catch (e2: any) {
        logErr("[asistente] error fallback", e2, { model: MODEL });
        return userFacingError(e2);
      }
    }
  }

}

export const TOOLS = [
  {
    type: "function",
    name: "get_molde",
    description: "Obtiene la ficha técnica del molde desde el catálogo. Úsalo cuando pidan info/ficha/datos de un molde específico.",
    parameters: {
      type: "object",
      properties: {
        molde_id: { type: "string", description: "Código del molde, ej: EBA-IN-MOL-158" },
      },
      required: ["molde_id"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "query_produccion",
    description:
      "Consulta métricas de producción (scrap, OEE, eficiencia, piezas). " +
      "Si NO se especifica período, usa ÚLTIMO MES por defecto. " +
      "Soporta rango real con filters.date_range=['YYYY-MM-DD','YYYY-MM-DD'] y " +
      "soporta histórico completo con filters.relative='todo'.",
    parameters: {
      type: "object",
      properties: {
        kpi: {
          type: "string",
          enum: ["scrap_pct", "oee_pct", "eficiencia", "ok", "nok", "total_piezas", "scrap_abs"],
        },
        filters: {
          type: "object",
          properties: {
            molde: { type: "string", minLength: 1 },
            codigo: { type: "string", minLength: 1 },
            maquina: { type: "integer", minimum: 1 },
            maquinas: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1 },
            month: { type: "string", description: "YYYY-MM" },
            year: { type: "string", description: "YYYY" },
            day: { type: "string", description: "YYYY-MM-DD" },
            date_range: {
              type: "array",
              items: { type: "string" },
              minItems: 2,
              maxItems: 2,
              description: "['YYYY-MM-DD','YYYY-MM-DD']",
            },
            relative: {
              type: "string",
              enum: ["ultimo_mes", "ultima_semana", "hoy", "ayer", "todo"],
            },
            ultimos_n_meses: { type: "integer" },
          },
          additionalProperties: false,
        },
        group_by: { type: "array", items: { type: "string" } },
        join: { type: "array", items: { type: "string", enum: ["moldes", "tn_maq", "pt_componentes"] } },
        order_by: {
          type: "array",
          items: {
            type: "object",
            properties: { field: { type: "string" }, dir: { type: "string", enum: ["asc", "desc"] } },
            required: ["field"],
            additionalProperties: false,
          },
        },
        limit: { type: "integer" },
      },
      required: ["kpi"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "buscar_molde",
    description: "Busca moldes por descripción o tonelaje cuando NO se conoce el código exacto.",
    parameters: {
      type: "object",
      properties: {
        descripcion: { type: "string" },
        tonelaje: { type: "number" },
        tonelaje_min: { type: "number" },
        tonelaje_max: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "comparar_moldes",
    description: "Compara el rendimiento de 2 o más moldes en un período (incluye 'todo' para histórico completo).",
    parameters: {
      type: "object",
      properties: {
        moldes: { type: "array", items: { type: "string" } },
        kpi: { type: "string", enum: ["scrap_pct", "oee_pct", "eficiencia", "ok", "nok", "total_piezas"] },
        periodo: { type: "string", enum: ["ultimo_mes", "ultima_semana", "hoy", "ayer", "todo"] },
      },
      required: ["moldes", "kpi"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "list_codigos_por_molde",
    description: "Lista los códigos (piezas) asociados a un molde específico con sus métricas.",
    parameters: {
      type: "object",
      properties: {
        molde_id: { type: "string", minLength: 1 },
        periodo: { type: "string", enum: ["ultimo_mes", "ultima_semana", "todo"] },
        maquinas: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1 },
      },
      required: ["molde_id"],
      additionalProperties: false,
    },
  },
] as const;

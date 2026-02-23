import { DateTime } from "luxon";
import { APP_TZ } from "../../config/env";
import { Filters, ensureDefaultPeriod, resolveRelativeDatesStep, cleanFilters, validateAndNormalizeDates } from "./asistente.filters";

export type KPI =
  | "scrap_pct" | "oee_pct" | "eficiencia" | "ok" | "nok" | "total_piezas" | "scrap_abs";

export type OrderBy = { field: string; dir?: "asc" | "desc" };

const CANON_DIM: Record<string, string> = {
  molde: "molde",
  maquina: "maq",
  maq: "maq",
  equipo: "maq",
  codigo: "codigo",
  pieza: "codigo",
  componente: "codigo",
  operador: "nombre_completo",
  "nombre completo": "nombre_completo",
  descripcion: "descripcion",
  "descripción": "descripcion",
  week: "week",
  semana: "week",
  cat: "cat",
  categoria: "cat",
  fecha: "fecha",
  FECHA: "fecha",
  CODIGO: "codigo",
  MOLDE: "molde",
  MAQ: "maq",
  "NOMBRE COMPLETO": "nombre_completo",
};

function normDim(x: string): string {
  if (!x) return x;
  const k = x.trim();
  return CANON_DIM[k] || CANON_DIM[k.toLowerCase()] || k;
}

function normGroupBy(items: string[]): string[] {
  return (items || []).map(normDim);
}

function normOrderBy(items: OrderBy[]): OrderBy[] {
  if (!items?.length) return [];
  return items.map((ob) => ({ field: normDim(ob.field || ""), dir: (ob.dir || "desc") }));
}

const ALLOWED_BASE_FIELDS = new Set([
  "fecha", "codigo", "molde", "maq", "cavidad", "descripcion", "nombre_completo", "week", "cat"
]);

const ALLOWED_JOIN_FIELDS = new Set([
  "moldes.molde","moldes.descripcion","moldes.tonelaje","moldes.tc","moldes.cavidades","moldes.pc_hora",
  "tn_maq.maq","tn_maq.tn",
  "pt_componentes.pt_codigo","pt_componentes.pieza_codigo","pt_componentes.tipo","pt_componentes.cantidad","pt_componentes.molde"
]);

function safeFieldPath(field: string): string {
  if (ALLOWED_BASE_FIELDS.has(field)) return field;
  if (ALLOWED_JOIN_FIELDS.has(field)) return field;
  throw new Error(`Columna no permitida: ${field}`);
}

function dateRangeFromFilters(f: Filters): { start?: Date; end?: Date } {
  // end = exclusivo (para match limpio)
  const zone = APP_TZ;

  if (f.date_range) {
    const [a, b] = f.date_range;
    const start = DateTime.fromFormat(a, "yyyy-LL-dd", { zone }).startOf("day");
    const end = DateTime.fromFormat(b, "yyyy-LL-dd", { zone }).plus({ days: 1 }).startOf("day");
    return { start: start.toJSDate(), end: end.toJSDate() };
  }

  if (f.day) {
    const start = DateTime.fromFormat(f.day, "yyyy-LL-dd", { zone }).startOf("day");
    const end = start.plus({ days: 1 });
    return { start: start.toJSDate(), end: end.toJSDate() };
  }

  if (f.month) {
    const start = DateTime.fromFormat(f.month + "-01", "yyyy-LL-dd", { zone }).startOf("month");
    const end = start.plus({ months: 1 });
    return { start: start.toJSDate(), end: end.toJSDate() };
  }

  if (f.year) {
    const start = DateTime.fromFormat(f.year + "-01-01", "yyyy-LL-dd", { zone }).startOf("year");
    const end = start.plus({ years: 1 });
    return { start: start.toJSDate(), end: end.toJSDate() };
  }

  return {};
}

export function buildProduccionPipeline(opts: {
  kpi: KPI;
  filters?: Filters;
  group_by?: string[];
  join?: Array<"moldes" | "tn_maq" | "pt_componentes">;
  order_by?: OrderBy[];
  limit?: number;
}) {
  const limit = Math.min(Math.max(Number(opts.limit || 50), 1), 200);

  // 1) fechas default + relative
  let f = ensureDefaultPeriod(opts.filters || {});
  f = resolveRelativeDatesStep(f);
  f = cleanFilters(f);
  f = validateAndNormalizeDates(f);

  // 2) match
  const match: any = {};
  const dr = dateRangeFromFilters(f);
  if (dr.start || dr.end) {
    match.fecha = {};
    if (dr.start) match.fecha.$gte = dr.start;
    if (dr.end) match.fecha.$lt = dr.end;
  }

  if (f.molde) match.molde = String(f.molde).trim().toUpperCase();
  if (f.codigo) match.codigo = String(f.codigo).trim().toUpperCase();
  if (f.maquina) match.maq = Number(f.maquina);
  if (Array.isArray(f.maquinas) && f.maquinas.length) match.maq = { $in: f.maquinas.map(Number) };

  // 3) joins
  const join = (opts.join || []).filter(Boolean);
  const pipeline: any[] = [{ $match: match }];

  if (join.includes("moldes")) {
    pipeline.push(
      { $lookup: { from: "moldes", localField: "molde", foreignField: "molde", as: "moldes" } },
      { $unwind: { path: "$moldes", preserveNullAndEmptyArrays: true } }
    );
  }
  if (join.includes("tn_maq")) {
    pipeline.push(
      { $lookup: { from: "tn_maq", localField: "maq", foreignField: "maq", as: "tn_maq" } },
      { $unwind: { path: "$tn_maq", preserveNullAndEmptyArrays: true } }
    );
  }
  if (join.includes("pt_componentes")) {
    pipeline.push(
      { $lookup: { from: "pt_componentes", localField: "molde", foreignField: "molde", as: "pt_componentes" } }
      // ojo: pt_componentes puede ser array útil; no unwind por default
    );
  }

  // 4) group_by normalizado y seguro
  const group_by = normGroupBy(opts.group_by || []);
  const groupId: any = {};
  const projectIdToFields: any = {};

  for (const g of group_by) {
    const path = safeFieldPath(g);
    const key = g.replace(/\./g, "_");
    if (path === "fecha") {
      // agrupa por día (no timestamp)
      groupId[key] = { $dateToString: { format: "%Y-%m-%d", date: "$fecha", timezone: APP_TZ } };
    } else {
      groupId[key] = `$${path}`;
    }
    projectIdToFields[g] = `$_id.${key}`;
  }

  // 5) acumuladores base
  const groupStage: any = {
    _id: Object.keys(groupId).length ? groupId : null,
    sum_ok: { $sum: { $ifNull: ["$ok", 0] } },
    sum_nok: { $sum: { $ifNull: ["$nok", 0] } },
    avg_oee: { $avg: { $ifNull: ["$oee", null] } },
    avg_ef: { $avg: { $ifNull: ["$eficiencia", null] } },
  };

  pipeline.push({ $group: groupStage });

  // 6) KPI final en project
  const kpi = opts.kpi;
  const kpiExpr: any = (() => {
    if (kpi === "ok") return "$sum_ok";
    if (kpi === "nok") return "$sum_nok";
    if (kpi === "scrap_abs") return "$sum_nok";
    if (kpi === "total_piezas") return { $add: ["$sum_ok", "$sum_nok"] };
    if (kpi === "eficiencia") return "$avg_ef";
    if (kpi === "oee_pct") return { $multiply: [100, "$avg_oee"] };
    if (kpi === "scrap_pct") {
      return {
        $cond: [
          { $eq: [{ $add: ["$sum_ok", "$sum_nok"] }, 0] },
          0,
          { $multiply: [100, { $divide: ["$sum_nok", { $add: ["$sum_ok", "$sum_nok"] }] }] },
        ],
      };
    }
    throw new Error(`KPI no permitido: ${kpi}`);
  })();

  const projectStage: any = { _id: 0, [kpi]: kpiExpr };
  for (const [k, v] of Object.entries(projectIdToFields)) projectStage[k] = v;

  pipeline.push({ $project: projectStage });

  // 7) order + limit
  const order_by = normOrderBy(opts.order_by || []);
  if (order_by.length) {
    const ob = order_by[0];
    const field = ob.field === kpi ? kpi : safeFieldPath(ob.field);
    pipeline.push({ $sort: { [field]: (ob.dir || "desc") === "asc" ? 1 : -1 } });
  }

  pipeline.push({ $limit: limit });

  return pipeline;
}

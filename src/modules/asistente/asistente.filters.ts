import { DateTime } from "luxon";
import { APP_TZ } from "../../config/env";
import { REGEX_META, extractMonthFilter } from "./asistente.extractors";

const YEAR_YYYY_RE = /^20\d{2}$/;

export type DateFilters = {
  month?: string;
  year?: string;
  day?: string;
  date_range?: [string, string];
  relative?: "ultimo_mes" | "ultima_semana" | "hoy" | "ayer" | "todo";
  ultimos_n_meses?: number;
};

export type EntityFilters = {
  molde?: string;
  codigo?: string;
  maquina?: number;
  maquinas?: number[];
};

export type Filters = DateFilters & EntityFilters;

function isBlank(v: any): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

function dayOk(s: any): s is string {
  return typeof s === "string" && /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s);
}
function monthOk(s: any): s is string {
  return typeof s === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
}

export function normalizeMonthValue(val: any): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim().toLowerCase();
  if (dayOk(s)) return s.slice(0, 7);
  if (monthOk(s)) return s;
  return extractMonthFilter(s);
}

export function normalizeDayValue(val: any): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return dayOk(s) ? s : null;
}

export function normalizeDateRangeValue(val: any): [string, string] | null {
  if (!val) return null;
  const arr = Array.isArray(val) ? val : null;
  if (!arr || arr.length !== 2) return null;
  const a = normalizeDayValue(arr[0]);
  const b = normalizeDayValue(arr[1]);
  if (!a || !b) return null;
  return a <= b ? [a, b] : [b, a];
}

export function cleanEmptyDateFilters(f: Filters): Filters {
  const out: any = { ...(f || {}) };

  for (const k of ["month", "year", "day"] as const) {
    if (k in out && isBlank(out[k])) delete out[k];
  }

  if ("ultimos_n_meses" in out && (out.ultimos_n_meses === null || out.ultimos_n_meses === "")) {
    delete out.ultimos_n_meses;
  }

  if ("date_range" in out) {
    const dr = normalizeDateRangeValue(out.date_range);
    if (!dr) delete out.date_range;
    else out.date_range = dr;
  }

  if ("relative" in out && isBlank(out.relative)) delete out.relative;

  return out;
}

/**
 * Blindaje extra:
 * - "158" -> "EBA-IN-MOL-158"
 * - "MOL-158" -> "EBA-IN-MOL-158"
 * - cualquier otro string -> uppercase/trim
 */
function canonicalMoldeId(raw: any): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toUpperCase();
  if (!s) return null;

  // "158" -> "EBA-IN-MOL-158"
  if (/^\d{1,6}$/.test(s)) return `EBA-IN-MOL-${s}`;

  // "MOL-158" -> "EBA-IN-MOL-158"
  if (/^MOL-\d{1,6}$/.test(s)) return `EBA-IN-${s}`; // => EBA-IN-MOL-158

  // ya viene completo o en otro formato; solo normaliza
  return s;
}

export function hasRealDateFilter(f: Filters): boolean {
  const x = f || {};
  if (x.date_range && x.date_range.length === 2) return true;
  if (!isBlank(x.day)) return true;
  if (!isBlank(x.month)) return true;
  if (!isBlank(x.year)) return true;
  if (!isBlank(x.relative)) return true;
  if (x.ultimos_n_meses !== undefined && x.ultimos_n_meses !== null) return true;
  return false;
}

export function cleanFilters(f: Filters): Filters {
  const out: any = cleanEmptyDateFilters(f || {});

  // ---- normaliza molde/codigo (blindaje) ----
  if (typeof out.molde === "string") out.molde = canonicalMoldeId(out.molde);
  if (typeof out.codigo === "string") out.codigo = out.codigo.trim().toUpperCase();

  // borra si quedó vacío (después de canonicalizar)
  if ("molde" in out && !out.molde) delete out.molde;
  if ("codigo" in out && (!out.codigo || !out.codigo.trim())) delete out.codigo;

  if ("maquina" in out) {
    const m = Number(out.maquina);
    if (!Number.isFinite(m) || m <= 0) delete out.maquina;
    else out.maquina = Math.trunc(m);
  }

  // ✅ FIX TS18046: tipa ids como number[]
  if ("maquinas" in out) {
    if (!Array.isArray(out.maquinas)) {
      delete out.maquinas;
    } else {
      const ids: number[] = Array.from(
        new Set(
          (out.maquinas as unknown[])
            .map((x) => Number(x))
            .filter((n): n is number => Number.isFinite(n) && n > 0)
            .map((n) => Math.trunc(n))
        )
      ).sort((a: number, b: number) => a - b);

      if (!ids.length) delete out.maquinas;
      else out.maquinas = ids;
    }
  }

  return out;
}

export function enforceUserDrivenFilters(
  f: Filters,
  opts: { user_asked_codigo: boolean; user_asked_maquina: boolean }
): Filters {
  const out: any = { ...(f || {}) };

  if (!opts.user_asked_codigo) {
    delete out.codigo;
  } else {
    const c = String(out.codigo || "").trim();
    if (!c || REGEX_META.test(c)) delete out.codigo;
  }

  if (!opts.user_asked_maquina) {
    delete out.maquina;
    delete out.maquinas;
  }

  return out;
}

const RELATIVE_ALL = new Set([
  "todo",
  "historico",
  "histórico",
  "desde_inicio",
  "desde el inicio",
  "completo",
  "all",
]);

export function resolveRelativeDatesStep(f: Filters): Filters {
  const out: any = { ...(f || {}) };
  const today = DateTime.now().setZone(APP_TZ).startOf("day");

  const rel = out.relative;
  if (rel === "hoy") {
    out.day = today.toFormat("yyyy-LL-dd");
    delete out.relative;
  } else if (rel === "ayer") {
    out.day = today.minus({ days: 1 }).toFormat("yyyy-LL-dd");
    delete out.relative;
  } else if (rel === "ultimo_mes") {
    const prev = today.minus({ months: 1 });
    out.month = prev.toFormat("yyyy-LL");
    delete out.relative;
  } else if (rel === "ultima_semana") {
    out.date_range = [
      today.minus({ days: 7 }).toFormat("yyyy-LL-dd"),
      today.toFormat("yyyy-LL-dd"),
    ];
    delete out.relative;
  } else if (typeof rel === "string" && RELATIVE_ALL.has(rel.trim().toLowerCase())) {
    delete out.relative;
    delete out.month;
    delete out.year;
    delete out.day;
    delete out.date_range;
    delete out.ultimos_n_meses;
  }

  if (out.ultimos_n_meses !== undefined && out.ultimos_n_meses !== null) {
    const n = Number(out.ultimos_n_meses);
    if (Number.isFinite(n) && n > 0) {
      const start = today.startOf("month").minus({ months: n - 1 });
      out.date_range = [start.toFormat("yyyy-LL-dd"), today.toFormat("yyyy-LL-dd")];
      delete out.ultimos_n_meses;
    } else {
      delete out.ultimos_n_meses;
    }
  }

  return out;
}

export function ensureDefaultPeriod(f: Filters): Filters {
  const out: any = cleanEmptyDateFilters(f || {});
  if (!hasRealDateFilter(out)) out.relative = "ultimo_mes";
  return out;
}

export function validateAndNormalizeDates(f: Filters): Filters {
  const out: any = { ...(f || {}) };

  if (out.month !== undefined) {
    const nm = normalizeMonthValue(out.month);
    if (!nm) throw new Error(`Formato inválido para filters.month: ${out.month}. Usa 'YYYY-MM' (ej. 2025-10).`);
    out.month = nm;
  }

  if (out.day !== undefined) {
    const nd = normalizeDayValue(out.day);
    if (!nd) throw new Error(`Formato inválido para filters.day: ${out.day}. Usa 'YYYY-MM-DD'.`);
    out.day = nd;
  }

  if (out.date_range !== undefined) {
    const dr = normalizeDateRangeValue(out.date_range);
    if (!dr) throw new Error(`Formato inválido para filters.date_range. Usa ['YYYY-MM-DD','YYYY-MM-DD'].`);
    out.date_range = dr;
  }

  if (out.year !== undefined) {
    const y = String(out.year).trim();
    if (!YEAR_YYYY_RE.test(y)) throw new Error(`Formato inválido para filters.year: ${out.year}. Usa 'YYYY' (ej. 2025).`);
    out.year = y;
  }

  return out;
}

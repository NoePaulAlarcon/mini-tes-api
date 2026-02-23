// asistente.extractors.ts

export const MOLDE_PREFIX = "EBA-IN-MOL-";

// Formato completo: ABC-DE-MOL-1234 (incluye tu prefijo real EBA-IN-MOL-158)
export const MOLDE_ID_RE = /\b[A-Z]{3}-[A-Z]{2}-MOL-\d+-?(?=\s|$|[.,;:!?])/i;

// NUEVO: “molde 158”, “molde#158”, “molde: 158”
export const MOLDE_SHORT_RE = /\bmolde\s*#?\s*(\d{1,6})\b/i;

// (opcional) Si también quieres aceptar “MOL-158” como input, lo dejamos:
export const MOLDE_CANON_SHORT_RE = /\bMOL-\d+-?(?=\s|$|[.,;:!?])/i;

export const CODIGO_RE = /\bM\d{8}\b/i;
export const MAQ_RE = /\bmaquina\s*(\d+)\b|\bmaq\s*(\d+)\b|\bmaquina\s*#?\s*(\d+)\b/i;
export const REGEX_META = /[*?\[\]().^$|\\]/;

export const DAY_ISO_RE = /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/;
export const DATE_RANGE_ISO_RE =
  /\b(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b\s*(?:a|al|hasta|to|–|—|-|→)\s*\b(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/i;

const SPANISH_MONTHS: Record<string, string> = {
  enero: "01",
  febrero: "02",
  marzo: "03",
  abril: "04",
  mayo: "05",
  junio: "06",
  julio: "07",
  agosto: "08",
  septiembre: "09",
  setiembre: "09",
  octubre: "10",
  noviembre: "11",
  diciembre: "12",
};

const MONTH_ES_RE =
  /\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s+(?:de\s+)?(20\d{2})\b/i;

const MONTH_NUM_RE_1 = /\b(0?[1-9]|1[0-2])[\-/](20\d{2})\b/; // 10/2025
const MONTH_NUM_RE_2 = /\b(20\d{2})[\-/](0?[1-9]|1[0-2])\b/; // 2025/10

function normalizeMolde(s: string): string {
  let x = String(s || "").trim().toUpperCase();
  // quita un '-' final si viene tipo "...-"
  x = x.replace(/-$/, "");
  return x;
}

export function extractMoldeId(text: string): string | null {
  const t = String(text || "");

  // 1) Formato completo: EBA-IN-MOL-158 (o cualquier ABC-DE-MOL-###)
  const full = t.match(MOLDE_ID_RE);
  if (full?.[0]) return normalizeMolde(full[0]);

  // 2) Formato tipo “MOL-158” -> lo canonizamos a prefijo real
  const canonShort = t.match(MOLDE_CANON_SHORT_RE);
  if (canonShort?.[0]) {
    const n = canonShort[0].match(/\bMOL-(\d{1,6})\b/i);
    if (n?.[1]) return `${MOLDE_PREFIX}${n[1]}`.toUpperCase();
  }

  // 3) Formato corto: “molde 158”
  const short = t.match(MOLDE_SHORT_RE);
  if (short?.[1]) return `${MOLDE_PREFIX}${short[1]}`.toUpperCase();

  return null;
}

export function extractCodigo(text: string): string | null {
  const m = (text || "").match(CODIGO_RE);
  return m?.[0] ? m[0].toUpperCase() : null;
}

export function extractMaq(text: string): number | null {
  const m = (text || "").match(MAQ_RE);
  if (!m) return null;
  for (let i = 1; i < m.length; i++) {
    if (m[i]) {
      const n = Number(m[i]);
      return Number.isFinite(n) ? Math.trunc(n) : null;
    }
  }
  return null;
}

export function extractMonthFilter(text: string): string | null {
  const t = (text || "").trim().toLowerCase();

  const m1 = t.match(MONTH_ES_RE);
  if (m1?.[1] && m1?.[2]) {
    const mm = SPANISH_MONTHS[m1[1].toLowerCase()];
    const yy = m1[2];
    return mm ? `${yy}-${mm}` : null;
  }

  const m2 = t.match(MONTH_NUM_RE_1);
  if (m2?.[1] && m2?.[2]) {
    const mm = Number(m2[1]);
    const yy = m2[2];
    return `${yy}-${String(mm).padStart(2, "0")}`;
  }

  const m3 = t.match(MONTH_NUM_RE_2);
  if (m3?.[1] && m3?.[2]) {
    const yy = m3[1];
    const mm = Number(m3[2]);
    return `${yy}-${String(mm).padStart(2, "0")}`;
  }

  return null;
}

export function extractDayFilter(text: string): string | null {
  const m = (text || "").match(DAY_ISO_RE);
  return m?.[0] || null;
}

export function extractDateRange(text: string): [string, string] | null {
  const m = (text || "").match(DATE_RANGE_ISO_RE);
  if (!m?.[1] || !m?.[2]) return null;
  return [m[1], m[2]];
}

export function wantsAllHistory(text: string): boolean {
  const t = (text || "").toLowerCase();
  return [
    "desde el principio",
    "desde el inicio",
    "histórico completo",
    "historico completo",
    "todo el histórico",
    "todo el historico",
    "todo el historial",
    "completo",
    "hasta la fecha",
    "a la fecha",
    "al día",
    "al dia",
    "desde que existe",
    "desde que hay registros",
  ].some((k) => t.includes(k));
}

export function wantsMoldeInfo(text: string): boolean {
  const t = (text || "").toLowerCase();
  return (
    t.includes("molde") &&
    ["info", "información", "informacion", "ficha", "datos", "detalle", "detalles"].some((k) => t.includes(k))
  );
}

export function wantsMetrics(text: string): boolean {
  const t = (text || "").toLowerCase();
  return ["scrap", "oee", "eficiencia", "rechazo", "defecto", "nok", "rechazadas", "producción", "produccion", "piezas"].some((k) =>
    t.includes(k)
  );
}

export function wantsCodigosAsociados(text: string): boolean {
  const t = (text || "").toLowerCase();
  return (
    (t.includes("codigo") || t.includes("código")) &&
    ["asoci", "match", "relacion", "relación", "corre con", "lista", "usa", "produce"].some((k) => t.includes(k))
  );
}

export function wantsAllMachines(text: string): boolean {
  const t = (text || "").toLowerCase();
  return /\b(en\s+)?todas?\s+las?\s+(maquinas?|máquinas?|maq)\b/.test(t);
}

/* eslint-disable no-console */

export type ManualMatch = {
  id: string;
  model: string;
  url: string; // cdn.shopify.com (PDF)
};

const MANUALS_PAGE =
  process.env.CC_MANUALS_URL || "https://www.taurus.com.mx/pages/manuales";

const CACHE_TTL_MS = Number(process.env.CC_MANUALS_CACHE_TTL_MS ?? String(12 * 60 * 60 * 1000)); // 12h
const LOOKUP_TIMEOUT_MS = Number(process.env.CC_MANUAL_LOOKUP_TIMEOUT_MS ?? "6000"); // 6s

let _cacheAt = 0;
let _catalog: ManualMatch[] | null = null;

function dbg(...args: any[]) {
  if (String(process.env.CC_DEBUG_MANUALS ?? "").toLowerCase() === "true") {
    console.log("[manualCatalog]", ...args);
  }
}

function norm(s: string) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s\-_/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(s: string) {
  return norm(s).replace(/[^\w]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  if (!ms || ms <= 0) return p;
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }).catch((e) => { clearTimeout(t); reject(e); });
  });
}

async function fetchHtml(url: string): Promise<{ status: number; text: string }> {
  if (typeof fetch !== "function") {
    throw new Error("fetch is not available (Node 18+ required).");
  }

  const ua =
    process.env.CC_MANUALS_UA ||
    "mini-tes-customer-care/1.0 (manuals lookup; taurus.com.mx/pages/manuales)";

  const res = await fetch(url, {
    headers: {
      "User-Agent": ua,
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "es-MX,es;q=0.9,en;q=0.5",
    },
  });

  const text = await res.text();
  return { status: res.status, text };
}

function stripScriptsAndStyles(html: string) {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ");
}

function normalizeCdnUrl(u: string) {
  const s = (u || "").trim();
  if (!s) return "";
  if (s.startsWith("//")) return `https:${s}`;
  return s;
}

function htmlToTextInjectLinks(html: string): string {
  const cleaned = stripScriptsAndStyles(html);

  // 1) Inyecta href en el texto (acepta comillas simples y dobles)
  const withLinks = cleaned.replace(
    /<a\b[^>]*href\s*=\s*(["'])([^"']+)\1[^>]*>/gi,
    (_m, _q, href) => `\n LINK:${href} \n`
  );

  // 2) Tag-strip “suave” hacia líneas
  const text = withLinks
    .replace(/<\/(p|div|li|h1|h2|h3|h4|h5|h6|section|article|br|tr|td|th)>/gi, "\n")
    .replace(/<(p|div|li|h1|h2|h3|h4|h5|h6|section|article|br|tr|td|th)\b[^>]*>/gi, "\n")
    .replace(/<\/?[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#35;/g, "#")
    .replace(/&#x23;/gi, "#");

  return text.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim();
}

function looksLikeModelLine(line: string) {
  const t = line.trim();
  if (!t) return false;
  // evita “Descargar/Descarga” y basura
  if (/^descarg/i.test(t)) return false;
  if (/^link:/i.test(t)) return false;
  if (t.length < 2 || t.length > 80) return false;
  // casi todo mayúsculas / números / espacios / acentos
  return /^[A-ZÁÉÍÓÚÜÑ0-9\s&'!.+\-\/]+$/.test(t);
}

function parseManualsFromHtml(html: string): ManualMatch[] {
  const text = htmlToTextInjectLinks(html);
  const lines = text.split("\n").map(l => l.trim()).filter(Boolean);

  const out: ManualMatch[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Encontramos un link a cdn
    const m = line.match(/LINK:\s*((?:https?:)?\/\/cdn\.shopify\.com[^\s]+)\b/i);
    if (!m) continue;

    const url = normalizeCdnUrl(m[1]);

    // Busca hacia atrás el “modelo” más cercano
    let model = "";
    for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
      const prev = lines[j].replace(/^#+\s*/, "").trim(); // si hubiera ### lo limpia
      if (!prev) continue;
      if (/^descarg/i.test(prev)) continue;
      if (/^manuales$/i.test(prev)) continue;

      if (looksLikeModelLine(prev) || prev.length <= 60) {
        model = prev;
        break;
      }
    }

    if (!model || !url) continue;

    out.push({ id: slugify(model), model, url });
  }

  // Dedup por URL
  const seen = new Set<string>();
  const deduped: ManualMatch[] = [];
  for (const it of out) {
    if (!it.url) continue;
    if (seen.has(it.url)) continue;
    seen.add(it.url);
    deduped.push(it);
  }
  return deduped;
}

async function loadCatalog(): Promise<ManualMatch[]> {
  const now = Date.now();
  if (_catalog && (now - _cacheAt) < CACHE_TTL_MS) return _catalog;

  const { status, text } = await withTimeout(fetchHtml(MANUALS_PAGE), LOOKUP_TIMEOUT_MS);
  dbg("fetch status:", status, "bytes:", text.length);

  const parsed = parseManualsFromHtml(text);
  dbg("parsed manuals:", parsed.length, "sample:", parsed.slice(0, 12).map(x => x.model).join(" | "));

  _catalog = parsed;
  _cacheAt = now;
  return parsed;
}

function bestMatch(text: string, catalog: ManualMatch[]): ManualMatch | null {
  const q = norm(text);
  if (!q) return null;

  // contains fuerte
  const hits = catalog.filter(it => q.includes(norm(it.model)));
  if (hits.length >= 1) return hits[0];

  // exacto
  for (const it of catalog) if (norm(it.model) === q) return it;

  // score tokens
  const qTokens = new Set(q.split(" ").filter(Boolean));
  let best: { it: ManualMatch; score: number } | null = null;

  for (const it of catalog) {
    const t = norm(it.model);
    let score = 0;
    for (const tok of qTokens) if (tok.length >= 3 && t.includes(tok)) score += 2;
    if (q.includes(t)) score += 4;
    if (t.includes(q)) score += 2;
    if (!best || score > best.score) best = { it, score };
  }

  return best && best.score >= 4 ? best.it : null;
}

export async function findManualByText(text: string): Promise<ManualMatch | null> {
  try {
    const catalog = await loadCatalog();
    const match = bestMatch(text, catalog);
    dbg("query:", JSON.stringify(text), "->", match ? `${match.model} (${match.url.slice(0, 50)}...)` : "NO MATCH");
    return match;
  } catch (e: any) {
    dbg("lookup failed:", String(e?.message ?? e));
    return null;
  }
}
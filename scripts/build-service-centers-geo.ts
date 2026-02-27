/* eslint-disable no-console */
import fs from "node:fs";
import path from "node:path";

// -------------------- Types --------------------
type CenterParsed = {
  // Group header in page (e.g. "AGUASCALIENTES")
  stateGroup?: string;

  // Best-effort fields (may be empty)
  name?: string;
  addressText?: string;

  cp?: string; // "12345" (optional if missing)
  city?: string;
  state?: string; // normalized "real" state if possible (not "MEXICO")

  phone?: string;
  email?: string;
  mapsUrl?: string;

  // Raw block for future re-parsing / debugging
  rawBlock: string;
};

type GeoHit = { lat: number; lon: number };

type CenterOut = CenterParsed & {
  lat: number | null;
  lon: number | null;
  geocodeStatus: "ok" | "fail" | "missing_cp";
  geocodeQuery?: string;
};

type OutputJson = {
  updatedAt: string;
  sourceUrl: string;
  centers: CenterOut[];
  stats: {
    parsed: number;
    geoOk: number;
    geoFail: number;
    geoMissingCp: number;
  };
};

// -------------------- Helpers --------------------
function normalizeSpaces(s: string) {
  return s.replace(/\s+/g, " ").trim();
}

function stripScriptsAndStyles(html: string) {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ");
}

function extractMainHtml(html: string) {
  // Best-effort extract <main>..</main>. If not found, fallback to full html.
  const m = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  return m ? m[1] : html;
}

function htmlToText(html: string) {
  const noTags = html
    .replace(/<\/(p|div|br|li|h1|h2|h3|h4|h5|h6|section|article|header|footer|tr|td|th)>/gi, "\n")
    .replace(/<(p|div|br|li|h1|h2|h3|h4|h5|h6|section|article|header|footer|tr|td|th)\b[^>]*>/gi, "\n")
    .replace(/<\/?[^>]+>/g, " ");
  return normalizeSpaces(noTags.replace(/\n+/g, "\n")).trim();
}

function isLikelyStateHeader(line: string) {
  const t = line.trim();
  if (!t) return false;
  // Uppercase (incl accents) and spaces only, length reasonable
  if (!/^[A-ZÁÉÍÓÚÜÑ\s.]{4,40}$/.test(t)) return false;

  // Avoid generic words
  const bad = ["TEL", "CORREO", "CP", "MEXICO", "MÉXICO", "SERVICIO", "TECNICO", "TÉCNICO"];
  if (bad.some(b => t.includes(b))) return false;

  // Common MX states allowlist (helps avoid false positives)
  const states = new Set([
    "AGUASCALIENTES",
    "BAJA CALIFORNIA",
    "BAJA CALIFORNIA SUR",
    "CAMPECHE",
    "CHIAPAS",
    "CHIHUAHUA",
    "CIUDAD DE MÉXICO",
    "CDMX",
    "COAHUILA",
    "COLIMA",
    "DURANGO",
    "ESTADO DE MÉXICO",
    "MÉXICO",
    "GUANAJUATO",
    "GUERRERO",
    "HIDALGO",
    "JALISCO",
    "MICHOACÁN",
    "MICHOACAN",
    "MORELOS",
    "NAYARIT",
    "NUEVO LEÓN",
    "NUEVO LEON",
    "OAXACA",
    "PUEBLA",
    "QUERÉTARO",
    "QUERETARO",
    "QUINTANA ROO",
    "SAN LUIS POTOSÍ",
    "SAN LUIS POTOSI",
    "SINALOA",
    "SONORA",
    "TABASCO",
    "TAMAULIPAS",
    "TLAXCALA",
    "VERACRUZ",
    "YUCATÁN",
    "YUCATAN",
    "ZACATECAS",
  ]);

  const norm = t.replace(/\s+/g, " ").trim();
  return states.has(norm);
}

function safeMatch(re: RegExp, text: string): string | undefined {
  const m = text.match(re);
  return m?.[1] ? String(m[1]) : undefined;
}

function extractCpFromText(text: string): string | undefined {
  const m = text.match(/\bCP\s*(\d{5})\b/i) || text.match(/\b(\d{5})\b/);
  return m ? m[1] : undefined;
}

function normalizeStateFromAddress(stateMaybe: string | undefined, stateGroup: string | undefined) {
  const s = (stateMaybe ?? "").trim();
  if (!s) return stateGroup;
  const upper = s.toUpperCase();
  if (upper === "MEXICO" || upper === "MÉXICO") return stateGroup;
  return s;
}

function dedupKey(c: CenterParsed) {
  const cp = (c.cp ?? "").trim();
  const name = (c.name ?? "").trim();
  const addr = (c.addressText ?? "").trim();
  const stg = (c.stateGroup ?? "").trim();
  const maps = (c.mapsUrl ?? "").trim();
  return `${cp}|${name}|${addr}|${stg}|${maps}`.toLowerCase();
}

// -------------------- Parse HTML into centers --------------------
// Approach (simple & robust):
// 1) Keep <main> only
// 2) Find all "Ver ubicación" anchors and split into blocks
// 3) Track current state header from nearby <h3> OR uppercase lines
function parseCentersFromHtml(html: string): CenterParsed[] {
  const cleaned = stripScriptsAndStyles(html);
  const main = extractMainHtml(cleaned);

  // Capture anchor info for maps/tel/mailto
  // We'll split by the "Ver ubicación" anchor (or any maps-like link) to get a "center block".
  const splitterRe =
    /(<a\b[^>]*>(?:\s*Ver\s+ubicaci[oó]n\s*)<\/a>)/gi;

  // If they change the label, we also accept maps.google or goo.gl/maps links as center terminators.
  const fallbackTerminatorRe =
    /(https?:\/\/(?:www\.)?(?:google\.[^\/]+\/maps|maps\.google\.com|goo\.gl\/maps)[^\s"'<>]+)/i;

  // First try strict splitting by "Ver ubicación"
  let parts = main.split(splitterRe).filter(Boolean);

  // If that didn't really split, fallback: split by "Ver ubicación" text anywhere in plain text
  if (parts.length <= 3) {
    const plain = htmlToText(main);
    // This fallback is coarse; we’ll just return a single block to avoid total failure.
    // (Better than crashing; your logs will show parsed=1 and you’ll know template changed)
    if (!/ver ubicaci[oó]n/i.test(plain)) {
      return [
        {
          rawBlock: plain.slice(0, 2000),
        },
      ];
    }
    parts = main.split(/ver\s+ubicaci[oó]n/gi).filter(Boolean);
  }

  const out: CenterParsed[] = [];
  let currentStateGroup: string | undefined = undefined;

  // Extract any <h3> headers from the main content (state headers are often <h3>)
  // We'll use them as hints by scanning text lines of each block too.
  for (let i = 0; i < parts.length; i++) {
    const chunk = parts[i];
    const chunkText = htmlToText(chunk);

    // Update current state if we find a line that looks like a state header
    const lines = chunkText.split("\n").map(l => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (isLikelyStateHeader(line)) {
        currentStateGroup = line.replace(/\s+/g, " ").trim();
        break;
      }
    }

    // We only consider "center blocks" that have some evidence of being a center:
    // - has "Tel" or "Correo" or "CP" or a maps link or a tel/mailto
    const hasSignals =
      /tel[:\s]/i.test(chunkText) ||
      /correo[:\s]/i.test(chunkText) ||
      /\bcp\s*\d{5}\b/i.test(chunkText) ||
      /mailto:/i.test(chunk) ||
      /tel:/i.test(chunk) ||
      fallbackTerminatorRe.test(chunk);

    if (!hasSignals) continue;

    // Extract tel/email/maps url
    const phoneHref = safeMatch(/href\s*=\s*["'](tel:[^"']+)["']/i, chunk);
    const mailHref = safeMatch(/href\s*=\s*["'](mailto:[^"']+)["']/i, chunk);

    const phone =
      phoneHref?.replace(/^tel:/i, "").trim() ||
      safeMatch(/\bTel[:\s]*([+\d()\-\s]{7,25})/i, chunkText);

    const email =
      mailHref?.replace(/^mailto:/i, "").trim() ||
      safeMatch(/\bCorreo[:\s]*([^\s,;]+@[^\s,;]+)/i, chunkText);

    // Maps URL: look for anchor href that contains google maps or has "Ver ubicación"
    const mapsHref =
      safeMatch(/href\s*=\s*["']([^"']*google\.[^"']*\/maps[^"']*)["']/i, chunk) ||
      safeMatch(/href\s*=\s*["']([^"']*maps\.google\.com[^"']*)["']/i, chunk) ||
      safeMatch(/href\s*=\s*["']([^"']*goo\.gl\/maps[^"']*)["']/i, chunk) ||
      safeMatch(/href\s*=\s*["']([^"']+)["'][^>]*>\s*Ver\s+ubicaci[oó]n\s*<\/a>/i, chunk);

    // Parse CP/city/state from text line that contains CP
    const cp = extractCpFromText(chunkText);

    // Try to extract "CP 12345, CITY, STATE, MEXICO" pattern
    const addrLine =
      (chunkText.match(/.{0,200}\bCP\s*\d{5}.{0,200}/i)?.[0] ?? "").trim();

    let city: string | undefined;
    let state: string | undefined;

    // tolerant city/state extraction
    const m =
      addrLine.match(/\bCP\s*\d{5}\s*,\s*([^,]{2,80})\s*,\s*([^,]{2,80})/i) ||
      chunkText.match(/\bCP\s*\d{5}\s*,\s*([^,]{2,80})\s*,\s*([^,]{2,80})/i);

    if (m) {
      city = normalizeSpaces(m[1] ?? "");
      state = normalizeSpaces(m[2] ?? "");
    }

    // Name: best effort - first non-header line, not "Tel/Correo/CP/Ver ubicación"
    let name: string | undefined;
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      if (isLikelyStateHeader(t)) continue;
      if (/^tel[:\s]/i.test(t)) continue;
      if (/^correo[:\s]/i.test(t)) continue;
      if (/\bcp\s*\d{5}\b/i.test(t)) continue;
      if (/ver\s+ubicaci[oó]n/i.test(t)) continue;
      // pick the first "center-like" label
      name = t;
      break;
    }

    // Address text: we keep the CP line if available, else the biggest "address-ish" line
    let addressText: string | undefined;
    if (addrLine) addressText = normalizeSpaces(addrLine);
    else {
      // Try capture a long-ish line that is not Tel/Correo
      const candidate = lines
        .filter(l => !/^tel[:\s]/i.test(l) && !/^correo[:\s]/i.test(l))
        .sort((a, b) => b.length - a.length)[0];
      if (candidate && candidate.length >= 20) addressText = normalizeSpaces(candidate);
    }

    const normalizedState = normalizeStateFromAddress(state, currentStateGroup);

    const center: CenterParsed = {
      stateGroup: currentStateGroup,
      name,
      addressText,
      cp,
      city: city || undefined,
      state: normalizedState || undefined,
      phone: phone || undefined,
      email: email || undefined,
      mapsUrl: mapsHref || undefined,
      rawBlock: chunkText,
    };

    out.push(center);
  }

  // Dedup
  const seen = new Set<string>();
  const deduped: CenterParsed[] = [];
  for (const c of out) {
    const k = dedupKey(c);
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(c);
  }
  return deduped;
}

// -------------------- Fetch HTML --------------------
async function fetchHtml(url: string): Promise<string> {
  const ua = "mini-tes-customer-care/1.0 (service centers builder)";
  const res = await fetch(url, { headers: { "User-Agent": ua } });
  if (!res.ok) throw new Error(`fetch failed ${res.status}`);
  return await res.text();
}

// -------------------- Nominatim geocode (rate-limited) --------------------
let _lastGeoAt = 0;

async function geoRateLimit(minIntervalMs: number) {
  const now = Date.now();
  const wait = Math.max(0, _lastGeoAt + minIntervalMs - now);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  _lastGeoAt = Date.now();
}

async function geocode(query: string): Promise<GeoHit | null> {
  const minIntervalMs = Number(process.env.CC_NOMINATIM_MIN_INTERVAL_MS ?? "1100");
  await geoRateLimit(minIntervalMs);

  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "mx");
  url.searchParams.set("addressdetails", "1");

  const contact = (process.env.CC_NOMINATIM_CONTACT ?? "").trim();
  const ua = contact
    ? `mini-tes-customer-care/1.0 (service centers builder; ${contact})`
    : "mini-tes-customer-care/1.0 (service centers builder)";

  const res = await fetch(url.toString(), {
    headers: {
      "User-Agent": ua,
      ...(contact ? { Referer: contact } : {}),
      Accept: "application/json",
      "Accept-Language": "es-MX,es;q=0.9,en;q=0.5",
    },
  });

  if (!res.ok) {
    console.warn("[geo] http", res.status, "query=", query);
    return null;
  }

  const data: any = await res.json();
  const hit = Array.isArray(data) ? data[0] : null;

  const lat = hit?.lat ? Number(hit.lat) : NaN;
  const lon = hit?.lon ? Number(hit.lon) : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  return { lat, lon };
}

async function geocodeCenter(c: CenterParsed): Promise<{ hit: GeoHit | null; queryUsed?: string }> {
  // 1) Best: rich query using address + CP + city/state
  if (c.cp) {
    const q1 = `${c.addressText ?? ""}, CP ${c.cp}, ${c.city ?? ""}, ${c.stateGroup ?? c.state ?? ""}, México`
      .replace(/\s+/g, " ")
      .trim();
    const h1 = await geocode(q1);
    if (h1) return { hit: h1, queryUsed: q1 };

    // 2) CP-only fallback
    const q2 = `${c.cp} México`;
    const h2 = await geocode(q2);
    if (h2) return { hit: h2, queryUsed: q2 };
  }

  // 3) No CP or CP fails: try name + city + stateGroup
  const q3 = `${c.name ?? ""}, ${c.city ?? ""}, ${c.stateGroup ?? c.state ?? ""}, México`
    .replace(/\s+/g, " ")
    .trim();
  if (q3.replace(/[, ]/g, "").length >= 8) {
    const h3 = await geocode(q3);
    if (h3) return { hit: h3, queryUsed: q3 };
  }

  return { hit: null };
}

// -------------------- Main --------------------
async function main() {
  const sourceUrl =
    process.env.CC_SERVICE_CENTER_URL ?? "https://www.taurus.com.mx/pages/servicio-tecnico";

  const outFile =
    process.env.CC_SERVICE_CENTER_GEO_JSON ??
    "src/modules/customerCare/serviceCenters/service-centers.geo.json";

  console.log("[builder] fetching:", sourceUrl);
  const html = await fetchHtml(sourceUrl);

  const centersParsed = parseCentersFromHtml(html);
  console.log("[builder] parsed centers:", centersParsed.length);

  // Cache geocode results by CP (fast; avoids repeating Nominatim calls)
  const geoByCp = new Map<string, GeoHit>();

  const out: CenterOut[] = [];
  let ok = 0;
  let fail = 0;
  let missingCp = 0;

  for (const c of centersParsed) {
    const cp = (c.cp ?? "").trim();

    if (!cp) {
      missingCp++;
      out.push({
        ...c,
        lat: null,
        lon: null,
        geocodeStatus: "missing_cp",
      });
      continue;
    }

    let geo: GeoHit | undefined = geoByCp.get(cp);

    let queryUsed: string | undefined;
    if (!geo) {
      const r = await geocodeCenter(c);
      queryUsed = r.queryUsed;
      geo = r.hit ?? undefined;
      if (geo) geoByCp.set(cp, geo);
    }

    if (!geo) {
      fail++;
      out.push({
        ...c,
        lat: null,
        lon: null,
        geocodeStatus: "fail",
        geocodeQuery: queryUsed,
      });
      console.log(`[builder] geo FAIL ${cp} (${ok + fail + missingCp}/${centersParsed.length})`);
      continue;
    }

    ok++;
    out.push({
      ...c,
      lat: geo.lat,
      lon: geo.lon,
      geocodeStatus: "ok",
      geocodeQuery: queryUsed,
    });
    console.log(`[builder] geo OK ${cp} (${ok + fail + missingCp}/${centersParsed.length})`);
  }

  console.log("[builder] geo ok:", ok, "geo fail:", fail, "missing cp:", missingCp);

  const payload: OutputJson = {
    updatedAt: new Date().toISOString(),
    sourceUrl,
    centers: out,
    stats: {
      parsed: centersParsed.length,
      geoOk: ok,
      geoFail: fail,
      geoMissingCp: missingCp,
    },
  };

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), "utf-8");
  console.log("[builder] wrote:", outFile);
}

main().catch((e) => {
  console.error("[builder] ERROR:", e?.message ?? e);
  process.exit(1);
});
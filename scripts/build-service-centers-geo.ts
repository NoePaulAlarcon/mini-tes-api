/* eslint-disable no-console */
import fs from "node:fs";
import path from "node:path";

// Builder goal: produce a geo JSON where *every* center has usable lat/lon.
// We still keep validation metadata, but we DO NOT drop lat/lon just because a reverse state/postcode differs.

type CenterGeo = {
  name: string;
  stateGroup?: string;
  tel?: string;
  email?: string;
  addressText?: string;
  cp?: string;
  city?: string;
  state?: string;
  mapsUrl?: string;

  lat: number | null;
  lon: number | null;

  // status here means "we have usable coordinates".
  // - ok: lat/lon present.
  // - fail: could not derive lat/lon.
  geocodeStatus: "ok" | "fail";
  geocodeSource?: "maps" | "postalcode" | "freeText" | "cache" | "none";
  geocodeState?: string;
  geocodePostcode?: string;
  // soft warnings
  geocodeWarning?: string;
};

function normalizeSpaces(s: string) {
  return s.replace(/\s+/g, " ").trim();
}

function stripTagsKeepBreaks(html: string) {
  return html
    .replace(/&nbsp;/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
    .replace(/<\/?[^>]+>/g, " ");
}

function toLines(html: string): string[] {
  const text = stripTagsKeepBreaks(html);
  return text
    .split("\n")
    .map((l) => normalizeSpaces(l))
    .filter((l) => l.length > 0);
}

function pickAddressLine(lines: string[]): string | undefined {
  const withCp =
    lines.find((l) => /\bCP\b/i.test(l) && /\b\d{5}\b/.test(l)) ??
    lines.find((l) => /\b\d{5}\b/.test(l));
  if (withCp) return withCp;

  const addrLike = lines.find((l) => /(calle|av\.?|avenida|col\.?|colonia|blvd|boulevard|km|carretera|no\.?|n[úu]m|#)/i.test(l));
  if (addrLike) return addrLike;

  const longest = [...lines].sort((a, b) => b.length - a.length)[0];
  return longest;
}

function isMexicoWord(s?: string) {
  const x = String(s ?? "").trim().toLowerCase();
  return x === "mexico" || x === "méxico" || x === "mx";
}

function extractCpCityState(addr: string): { cp?: string; city?: string; state?: string } {
  // Prefer pattern with trailing ", MEXICO" so we don't accidentally store "MEXICO" as state.
  const m = addr.match(/\bCP\s*(\d{5})\s*,\s*([^,]{2,80})\s*,\s*([^,]{2,80})\s*,\s*M[ÉE]XICO\b/i);
  if (m) return { cp: m[1], city: normalizeSpaces(m[2]), state: normalizeSpaces(m[3]) };

  const m2 = addr.match(/\b(\d{5})\s*,\s*([^,]{2,80})\s*,\s*([^,]{2,80})\s*,\s*M[ÉE]XICO\b/i);
  if (m2) return { cp: m2[1], city: normalizeSpaces(m2[2]), state: normalizeSpaces(m2[3]) };

  const m3 = addr.match(/\bCP\s*(\d{5})\s*,\s*([^,]{2,80})\s*,\s*([^,]{2,80})/i);
  if (m3) {
    const st = normalizeSpaces(m3[3]);
    return { cp: m3[1], city: normalizeSpaces(m3[2]), state: isMexicoWord(st) ? undefined : st };
  }

  const m4 = addr.match(/\b(\d{5})\s*,\s*([^,]{2,80})\s*,\s*([^,]{2,80})/);
  if (m4) {
    const st = normalizeSpaces(m4[3]);
    return { cp: m4[1], city: normalizeSpaces(m4[2]), state: isMexicoWord(st) ? undefined : st };
  }

  const cp = addr.match(/\b(\d{5})\b/)?.[1];
  return { cp: cp ?? undefined };
}

function keyForCenter(c: { name?: string; cp?: string; addressText?: string }) {
  return `${String(c.name ?? "").trim()}|${String(c.cp ?? "").trim()}|${String(c.addressText ?? "").trim()}`.toLowerCase();
}

function parseCentersFromHtml(html: string): Omit<CenterGeo, "lat" | "lon" | "geocodeStatus">[] {
  const out: Array<any> = [];

  const h2re = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  const h2s: Array<{ idx: number; name: string }> = [];
  let mh2: RegExpExecArray | null;
  while ((mh2 = h2re.exec(html))) {
    const name = normalizeSpaces(stripTagsKeepBreaks(mh2[1]));
    h2s.push({ idx: mh2.index, name });
  }

  const h3re = /<h3[^>]*>([\s\S]*?)<\/h3>/gi;
  const h3s: Array<{ idx: number; name: string; end: number }> = [];
  let mh3: RegExpExecArray | null;
  while ((mh3 = h3re.exec(html))) {
    h3s.push({ idx: mh3.index, name: normalizeSpaces(stripTagsKeepBreaks(mh3[1])), end: h3re.lastIndex });
  }

  for (let i = 0; i < h3s.length; i++) {
    const cur = h3s[i];
    const nextIdx = i + 1 < h3s.length ? h3s[i + 1].idx : html.length;
    const blockHtml = html.slice(cur.end, nextIdx);

    const lines = toLines(blockHtml);

    const prevH2 = [...h2s].reverse().find((x) => x.idx < cur.idx);
    const stateGroup = prevH2?.name;

    const tel = lines.find((l) => /^tel:/i.test(l))?.replace(/^tel:\s*/i, "").trim();
    const correoLine = lines.find((l) => /^correo:/i.test(l));
    const email =
      (correoLine?.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]) ??
      (blockHtml.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]);

    const addrLine = pickAddressLine(lines);
    const { cp, city, state } = addrLine ? extractCpCityState(addrLine) : {};

    const mapsUrl =
      (blockHtml.match(/https?:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9]+/i)?.[0]) ??
      (blockHtml.match(/https?:\/\/www\.google\.com\/maps\/[^"'<> \s]+/i)?.[0]);

    const c = {
      name: cur.name,
      stateGroup,
      tel: tel ? normalizeSpaces(tel) : undefined,
      email: email ? String(email).trim() : undefined,
      addressText: addrLine ? normalizeSpaces(addrLine) : undefined,
      cp,
      city,
      state,
      mapsUrl,
    };

    const key = keyForCenter(c);
    if (!out.some((x: any) => keyForCenter(x) === key)) out.push(c);
  }

  return out;
}

async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": "mini-tes-customer-care/1.0" } });
  if (!res.ok) throw new Error(`fetch failed ${res.status}`);
  return await res.text();
}

function toNum(x: any): number | null {
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

function looksLikeDefaultCdmx(lat: number, lon: number) {
  return Math.abs(lat - 19.4326296) < 0.02 && Math.abs(lon - -99.1331785) < 0.02;
}

// ---- Nominatim (rate-limited + retries)
let _lastGeoAt = 0;
async function geoRateLimit(minIntervalMs: number) {
  const now = Date.now();
  const wait = Math.max(0, _lastGeoAt + minIntervalMs - now);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  _lastGeoAt = Date.now();
}

async function sleep(ms: number) {
  if (ms <= 0) return;
  await new Promise((r) => setTimeout(r, ms));
}

function parseRetryAfterSeconds(v: string | null): number | null {
  if (!v) return null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

async function nominatimFetch(url: string, headers: Record<string, string>, attempt: number): Promise<Response> {
  const res = await fetch(url, { headers });
  if (res.status === 429 || res.status === 503 || res.status === 504) {
    const ra = parseRetryAfterSeconds(res.headers.get("retry-after"));
    const backoffMs = ra !== null ? ra * 1000 : 1200 * Math.pow(2, Math.min(attempt, 3));
    console.warn("[geo] throttled", res.status, "waiting", backoffMs, "ms");
    await sleep(backoffMs);
  }
  return res;
}

type NominatimHit = { lat?: string; lon?: string; address?: { postcode?: string; state?: string } };

async function nominatimSearch(url: URL): Promise<{ hit: NominatimHit | null; status: number }> {
  const minIntervalMs = Number(process.env.CC_NOMINATIM_MIN_INTERVAL_MS ?? "2000");
  await geoRateLimit(minIntervalMs);

  const contact = (process.env.CC_NOMINATIM_CONTACT ?? "").trim();
  const ua = contact
    ? `mini-tes-customer-care/1.0 (service centers builder; ${contact})`
    : "mini-tes-customer-care/1.0 (service centers builder)";

  const headers: Record<string, string> = {
    "User-Agent": ua,
    Accept: "application/json",
    "Accept-Language": "es-MX,es;q=0.9,en;q=0.5",
  };
  if (contact) headers["Referer"] = contact;

  let lastStatus = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await nominatimFetch(url.toString(), headers, attempt);
    lastStatus = res.status;
    if (res.ok) {
      const data: any = await res.json();
      const hit = Array.isArray(data) ? (data[0] as NominatimHit) : null;
      return { hit: hit ?? null, status: lastStatus };
    }
    if (res.status === 429 || res.status === 503 || res.status === 504) continue;
    break;
  }

  return { hit: null, status: lastStatus };
}

async function geocodePostalCodeMx(cp: string): Promise<{ lat: number; lon: number; state?: string; postcode?: string } | null> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("postalcode", cp);
  url.searchParams.set("country", "Mexico");
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "3");
  url.searchParams.set("countrycodes", "mx");
  url.searchParams.set("addressdetails", "1");

  const { hit } = await nominatimSearch(url);
  if (!hit) return null;

  const lat = toNum(hit.lat);
  const lon = toNum(hit.lon);
  if (lat === null || lon === null) return null;
  return { lat, lon, state: hit.address?.state, postcode: hit.address?.postcode };
}

async function geocodeFreeText(query: string): Promise<{ lat: number; lon: number; state?: string; postcode?: string } | null> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "mx");
  url.searchParams.set("addressdetails", "1");

  const { hit } = await nominatimSearch(url);
  if (!hit) return null;

  const lat = toNum(hit.lat);
  const lon = toNum(hit.lon);
  if (lat === null || lon === null) return null;
  return { lat, lon, state: hit.address?.state, postcode: hit.address?.postcode };
}

function parseLatLonFromUrl(u: string): { lat: number; lon: number } | null {
  // common patterns in google maps urls
  // 1) @lat,lon,
  const m1 = u.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m1) return { lat: Number(m1[1]), lon: Number(m1[2]) };
  // 2) !3dlat!4dlon
  const m2 = u.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (m2) return { lat: Number(m2[1]), lon: Number(m2[2]) };
  // 3) q=lat,lon
  const m3 = u.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m3) return { lat: Number(m3[1]), lon: Number(m3[2]) };
  return null;
}

async function resolveMapsLatLon(mapsUrl?: string): Promise<{ lat: number; lon: number } | null> {
  if (!mapsUrl) return null;
  try {
    const res = await fetch(mapsUrl, {
      redirect: "follow",
      headers: { "User-Agent": "mini-tes-customer-care/1.0 (service centers builder maps)" },
    });
    // final URL after redirects
    const finalUrl = (res as any).url ? String((res as any).url) : mapsUrl;
    const fromUrl = parseLatLonFromUrl(finalUrl);
    if (fromUrl && Number.isFinite(fromUrl.lat) && Number.isFinite(fromUrl.lon)) return fromUrl;

    const html = await res.text().catch(() => "");
    const m = html.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (m) return { lat: Number(m[1]), lon: Number(m[2]) };
  } catch {
    // ignore
  }
  return null;
}

function loadOkCache(cacheFile: string) {
  const byCp = new Map<string, { lat: number; lon: number; state?: string; postcode?: string }>();
  const byKey = new Map<string, { lat: number; lon: number; state?: string; postcode?: string }>();

  try {
    if (!fs.existsSync(cacheFile)) return { byCp, byKey };
    const raw = fs.readFileSync(cacheFile, "utf-8");
    const json = JSON.parse(raw);
    const entries: any[] = Array.isArray(json?.entries) ? json.entries : [];
    for (const e of entries) {
      if (!e) continue;
      const lat = Number(e.lat);
      const lon = Number(e.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const cp = String(e.cp ?? "").trim();
      const key = String(e.key ?? "").trim();
      if (cp) byCp.set(cp, { lat, lon, state: e.state, postcode: e.postcode });
      if (key) byKey.set(key, { lat, lon, state: e.state, postcode: e.postcode });
    }
  } catch (e: any) {
    console.warn("[builder] could not load ok-cache:", String(e?.message ?? e ?? ""));
  }
  return { byCp, byKey };
}

function writeOkCache(
  cacheFile: string,
  byKey: Map<string, { lat: number; lon: number; state?: string; postcode?: string }>,
  byCp: Map<string, { lat: number; lon: number; state?: string; postcode?: string }>,
) {
  const entries: any[] = [];
  for (const [key, v] of byKey.entries()) {
    entries.push({ key, cp: "", lat: v.lat, lon: v.lon, state: v.state, postcode: v.postcode });
  }
  for (const [cp, v] of byCp.entries()) {
    entries.push({ key: "", cp, lat: v.lat, lon: v.lon, state: v.state, postcode: v.postcode });
  }
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ updatedAt: new Date().toISOString(), entries }, null, 2), "utf-8");
}

async function main() {
  const sourceUrl = process.env.CC_SERVICE_CENTER_URL ?? "https://www.taurus.com.mx/pages/servicio-tecnico";
  const outFile = process.env.CC_SERVICE_CENTER_GEO_JSON ?? "src/modules/customerCare/serviceCenters/service-centers.geo.json";
  const cacheFile = process.env.CC_SERVICE_CENTER_GEO_OK_CACHE ?? outFile.replace(/\.json$/i, ".ok-cache.json");

  const okCache = loadOkCache(cacheFile);

  console.log("[builder] fetching:", sourceUrl);
  const html = await fetchHtml(sourceUrl);

  const centers = parseCentersFromHtml(html);
  console.log("[builder] parsed centers:", centers.length);

  const out: CenterGeo[] = [];
  let ok = 0,
    fail = 0,
    missingCp = 0;

  const okGeoByCp = new Map<string, { lat: number; lon: number; state?: string; postcode?: string }>(okCache.byCp);
  const okGeoByKey = new Map<string, { lat: number; lon: number; state?: string; postcode?: string }>(okCache.byKey);

  for (const c0 of centers) {
    const c: any = { ...c0 };
    if (!c.cp) missingCp++;

    const k = keyForCenter(c);

    // 0) exact key cache
    const prevK = okGeoByKey.get(k);
    if (prevK) {
      ok++;
      out.push({ ...c, lat: prevK.lat, lon: prevK.lon, geocodeStatus: "ok", geocodeSource: "cache", geocodeState: prevK.state, geocodePostcode: prevK.postcode });
      console.log(`[builder] geo OK (key-cache) ${c.cp ?? "(no-cp)"} (${ok} ok / ${fail} fail / ${centers.length} total)`);
      continue;
    }

    // 1) cp cache
    if (c.cp && okGeoByCp.has(c.cp)) {
      const g = okGeoByCp.get(c.cp)!;
      ok++;
      out.push({ ...c, lat: g.lat, lon: g.lon, geocodeStatus: "ok", geocodeSource: "cache", geocodeState: g.state, geocodePostcode: g.postcode });
      console.log(`[builder] geo OK (cp-cache) ${c.cp} (${ok} ok / ${fail} fail / ${centers.length} total)`);
      continue;
    }

    // 2) mapsUrl (best when present)
    const mapsHit = await resolveMapsLatLon(c.mapsUrl);

    // 3) postalcode if available (do NOT discard lat/lon on mismatch; only avoid phantom CDMX)
    let picked:
      | { lat: number; lon: number; source: CenterGeo["geocodeSource"]; state?: string; postcode?: string; warning?: string }
      | null = null;

    if (c.cp) {
      const r = await geocodePostalCodeMx(c.cp);
      if (r && !looksLikeDefaultCdmx(r.lat, r.lon)) {
        const gotPc = String(r.postcode ?? "").replace(/\D/g, "");
        const expPc = String(c.cp);
        const warning = gotPc && !gotPc.startsWith(expPc) ? `postcode mismatch (got ${gotPc})` : undefined;
        picked = { lat: r.lat, lon: r.lon, source: "postalcode", state: r.state, postcode: r.postcode, warning };
      }
    }

    // 4) free-text (if postalcode missing or phantom)
    if (!picked) {
      const q = `${c.addressText ?? ""}, ${c.city ?? ""}, ${c.state ?? c.stateGroup ?? ""}, México`.replace(/\s+/g, " ").trim();
      if (q.length > 8) {
        const r2 = await geocodeFreeText(q);
        if (r2 && !looksLikeDefaultCdmx(r2.lat, r2.lon)) {
          picked = { lat: r2.lat, lon: r2.lon, source: "freeText", state: r2.state, postcode: r2.postcode };
        }
      }
    }

    // 5) maps fallback (if nominatim fails)
    if (!picked && mapsHit) {
      picked = { lat: mapsHit.lat, lon: mapsHit.lon, source: "maps" };
    }

    // If we got coords but the center has no CP, attempt to fill from geocodePostcode.
    if (picked && (!c.cp || String(c.cp).trim().length === 0)) {
      const pc = String(picked.postcode ?? "").replace(/\D/g, "");
      if (pc.length >= 5) c.cp = pc.slice(0, 5);
    }

    if (picked && Number.isFinite(picked.lat) && Number.isFinite(picked.lon)) {
      ok++;
      out.push({
        ...c,
        lat: picked.lat,
        lon: picked.lon,
        geocodeStatus: "ok",
        geocodeSource: picked.source ?? "none",
        geocodeState: picked.state,
        geocodePostcode: picked.postcode,
        geocodeWarning: picked.warning,
      });

      // promote to cache
      okGeoByKey.set(k, { lat: picked.lat, lon: picked.lon, state: picked.state, postcode: picked.postcode });
      if (c.cp) okGeoByCp.set(String(c.cp).trim(), { lat: picked.lat, lon: picked.lon, state: picked.state, postcode: picked.postcode });

      console.log(`[builder] geo OK ${c.cp ?? "(no-cp)"} (${ok} ok / ${fail} fail / ${centers.length} total)`);
      continue;
    }

    fail++;
    out.push({ ...c, lat: null, lon: null, geocodeStatus: "fail", geocodeSource: "none" });
    console.log(`[builder] geo FAIL ${c.cp ?? "(no-cp)"} (${ok} ok / ${fail} fail / ${centers.length} total)`);
  }

  console.log("[builder] geo ok:", ok, "geo fail:", fail, "missing cp:", missingCp);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({ updatedAt: new Date().toISOString(), sourceUrl, centers: out }, null, 2), "utf-8");
  console.log("[builder] wrote:", outFile);

  writeOkCache(cacheFile, okGeoByKey, okGeoByCp);
  console.log("[builder] wrote ok-cache:", cacheFile);
}

main().catch((e) => {
  console.error("[builder] ERROR:", e?.message ?? e);
  process.exit(1);
});

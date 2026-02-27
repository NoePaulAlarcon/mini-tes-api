import fs from "node:fs";

export type ServiceCenter = {
  // Identification (from builder)
  name?: string;
  stateGroup?: string;
  tel?: string;
  email?: string;
  mapsUrl?: string;

  // Address-ish
  addressText?: string;
  address?: string;
  raw?: string;

  // Location
  cp: string; // required
  city?: string;
  state?: string;

  // Geo (required for geo ranking)
  lat: number;
  lon: number;
};

type GeoHit = { lat: number; lon: number; state?: string };

const GEO_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 días
const DEFAULT_GEO_JSON = "src/modules/customerCare/serviceCenters/service-centers.geo.json";

let _centers: ServiceCenter[] | null = null;

// Cache de geocode SOLO para CPs de clientes (no de centros)
let _geoCache: Map<string, { at: number; hit: GeoHit }> = new Map();
let _lastGeoAt = 0;

function dbg(...args: any[]) {
  if (String(process.env.CC_DEBUG_SERVICE_CENTERS ?? "").toLowerCase() === "true") {
    // eslint-disable-next-line no-console
    console.log("[serviceCenters]", ...args);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  if (!ms || ms <= 0) return p;
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
    p.then((v) => {
      clearTimeout(t);
      resolve(v);
    }).catch((e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

export function getAllCenters(): ServiceCenter[] {
  if (_centers) return _centers;
  const file = process.env.CC_SERVICE_CENTER_GEO_JSON ?? DEFAULT_GEO_JSON;
  const raw = fs.readFileSync(file, "utf-8");
  const json = JSON.parse(raw);
  const centers = Array.isArray(json?.centers) ? (json.centers as ServiceCenter[]) : [];
  _centers = centers
    .filter((c) => c && typeof c.cp === "string" && c.cp.trim().length > 0)
    .map((c) => ({ ...c, cp: String(c.cp).trim() }));
  dbg("loaded geo centers:", _centers.length);
  return _centers;
}

async function geoRateLimit(minIntervalMs: number) {
  const now = Date.now();
  const wait = Math.max(0, (_lastGeoAt + minIntervalMs) - now);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  _lastGeoAt = Date.now();
}

function readGeoCache(cp: string): GeoHit | null {
  const v = _geoCache.get(cp);
  if (!v) return null;
  if (Date.now() - v.at > GEO_TTL_MS) {
    _geoCache.delete(cp);
    return null;
  }
  return v.hit;
}

function writeGeoCache(cp: string, hit: GeoHit) {
  _geoCache.set(cp, { at: Date.now(), hit });
}

async function geocodeCpMx(cp: string): Promise<GeoHit | null> {
  const cached = readGeoCache(cp);
  if (cached) return cached;

  await geoRateLimit(Number(process.env.CC_NOMINATIM_MIN_INTERVAL_MS ?? "1100"));

  const contact = (process.env.CC_NOMINATIM_CONTACT ?? "").trim();
  const ua = contact
    ? `mini-tes-customer-care/1.0 (service centers runtime; ${contact})`
    : "mini-tes-customer-care/1.0 (service centers runtime)";

  // 1) Structured postalcode lookup
  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("postalcode", cp);
    url.searchParams.set("country", "Mexico");
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "1");
    url.searchParams.set("countrycodes", "mx");
    url.searchParams.set("addressdetails", "1");

    const res = await fetch(url.toString(), {
      headers: {
        "User-Agent": ua,
        ...(contact ? { Referer: contact } : {}),
        Accept: "application/json",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.5",
      },
    });

    if (res.ok) {
      const data: any = await res.json();
      const hit = Array.isArray(data) ? data[0] : null;
      const lat = hit?.lat ? Number(hit.lat) : NaN;
      const lon = hit?.lon ? Number(hit.lon) : NaN;
      const state = hit?.address?.state ? String(hit.address.state) : undefined;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const out: GeoHit = { lat, lon, state };
        writeGeoCache(cp, out);
        return out;
      }
    } else {
      dbg("geocodeCpMx postalcode http", res.status, "cp", cp);
    }
  } catch (e: any) {
    dbg("geocodeCpMx postalcode error", cp, String(e?.message ?? e ?? ""));
  }

  // 2) Fallback free-text
  try {
    const url2 = new URL("https://nominatim.openstreetmap.org/search");
    url2.searchParams.set("q", `${cp} México`);
    url2.searchParams.set("format", "json");
    url2.searchParams.set("limit", "1");
    url2.searchParams.set("countrycodes", "mx");
    url2.searchParams.set("addressdetails", "1");

    const res2 = await fetch(url2.toString(), {
      headers: {
        "User-Agent": ua,
        ...(contact ? { Referer: contact } : {}),
        Accept: "application/json",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.5",
      },
    });

    if (!res2.ok) {
      dbg("geocodeCpMx q http", res2.status, "cp", cp);
      return null;
    }

    const data2: any = await res2.json();
    const hit2 = Array.isArray(data2) ? data2[0] : null;

    const lat2 = hit2?.lat ? Number(hit2.lat) : NaN;
    const lon2 = hit2?.lon ? Number(hit2.lon) : NaN;
    const state2 = hit2?.address?.state ? String(hit2.address.state) : undefined;

    if (!Number.isFinite(lat2) || !Number.isFinite(lon2)) return null;

    const out2: GeoHit = { lat: lat2, lon: lon2, state: state2 };
    writeGeoCache(cp, out2);
    return out2;
  } catch (e: any) {
    dbg("geocodeCpMx q error", cp, String(e?.message ?? e ?? ""));
    return null;
  }
}

function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);

  const x = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

export async function findCentersByCp(
  cp: string,
  opts: { limit?: number; excludeCps?: string[] } = {},
) {
  const limit = Number(opts.limit ?? 3);
  const exclude = new Set((opts.excludeCps ?? []).map((x) => String(x).trim()).filter(Boolean));

  const centers = getAllCenters();

  // Exact CP match (rare but possible)
  const exact = centers.filter((c) => c.cp === cp && !exclude.has(c.cp));
  if (exact.length > 0) return { mode: "exact" as const, results: exact.slice(0, limit) };

  const timeoutMs = Number(process.env.CC_SERVICE_CENTER_GEO_TIMEOUT_MS ?? "1800");
  const client = await withTimeout(geocodeCpMx(cp), timeoutMs).catch((e) => {
    dbg("client geocode fail", cp, String((e as any)?.message ?? e));
    return null;
  });

  if (!client) {
    // last resort: return same-stateGroup if possible (based on CP prefix similarity), else first N not excluded
    const ranked = centers.filter((c) => !exclude.has(c.cp)).slice(0, limit);
    return { mode: "approx" as const, results: ranked };
  }

  const usable = centers.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon) && !exclude.has(c.cp));

  const scored = usable
    .map((c) => ({ c, km: haversineKm(client, c) }))
    .sort((a, b) => a.km - b.km);

  const top = scored.slice(0, limit);

  return {
    mode: "geo" as const,
    results: top.map((x) => x.c),
    distancesKm: top.map((x) => Math.round(x.km * 10) / 10),
    clientState: client.state,
  };
}

export function formatCentersForHint(payload: {
  mode: string;
  results: ServiceCenter[];
  distancesKm?: number[];
  clientState?: string;
}) {
  const items = payload.results.map((c, i) => ({
    cp: c.cp,
    name: c.name,
    city: c.city,
    state: c.state || c.stateGroup,
    tel: c.tel,
    email: c.email,
    mapsUrl: c.mapsUrl,
    address: c.addressText || c.address || undefined,
    raw: c.raw,
    distanceKm: payload.distancesKm?.[i],
  }));
  return JSON.stringify({ mode: payload.mode, clientState: payload.clientState, centers: items });
}

export function extractCpFromText(text: string): string | null {
  const m = text.match(/\b(\d{5})\b/);
  return m ? m[1] : null;
}

import { getMongoDb } from "../../config/mongo";
import { buildProduccionPipeline, KPI, OrderBy } from "./asistente.mongo";

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeMoldeInput(raw: string): string {
  let s = String(raw || "").trim().toUpperCase();
  // quita '-' final si viene “...-”
  s = s.replace(/-$/, "");
  // si viene solo número, asume MOL-####
  if (/^\d{1,10}$/.test(s)) s = `MOL-${s}`;
  return s;
}

function isShortMolde(mid: string): boolean {
  return /^MOL-\d+$/i.test(String(mid || "").trim());
}

export class AsistenteRepo {
  async health() {
    const db = await getMongoDb();
    const cols = await db.listCollections().toArray();
    return { ok: true, collections: cols.map((c) => c.name) };
  }

  async getMolde(moldeId: string) {
    const db = await getMongoDb();
    const mid0 = normalizeMoldeInput(moldeId);

    // 1) intento exacto
    const docExact = await db.collection("moldes").findOne({ molde: mid0 }, { projection: { _id: 0 } });
    if (docExact) return { found: true, molde_id: docExact.molde || mid0, molde: docExact };

    // 2) si viene “MOL-1234”, intenta por sufijo (ej. ABC-DE-MOL-1234)
    if (isShortMolde(mid0)) {
      const rx = new RegExp(`${escapeRegex(mid0)}-?$`, "i");
      const docSuffix = await db.collection("moldes").findOne({ molde: { $regex: rx } }, { projection: { _id: 0 } });
      if (docSuffix) return { found: true, molde_id: docSuffix.molde || mid0, molde: docSuffix };
    }

    return { found: false, molde_id: mid0, molde: null };
  }

  async buscarMolde(opts: { descripcion?: string; tonelaje?: number; tonelaje_min?: number; tonelaje_max?: number }) {
    const db = await getMongoDb();
    const q: any = {};

    if (opts.descripcion) {
      q.descripcion = { $regex: escapeRegex(String(opts.descripcion)), $options: "i" };
    }

    if (opts.tonelaje !== undefined && opts.tonelaje !== null) {
      q.tonelaje = Number(opts.tonelaje);
    } else if (opts.tonelaje_min !== undefined || opts.tonelaje_max !== undefined) {
      q.tonelaje = {};
      if (opts.tonelaje_min !== undefined) q.tonelaje.$gte = Number(opts.tonelaje_min);
      if (opts.tonelaje_max !== undefined) q.tonelaje.$lte = Number(opts.tonelaje_max);
    }

    const docs = await db.collection("moldes").find(q, { projection: { _id: 0 } }).limit(20).toArray();
    return { found: docs.length > 0, count: docs.length, moldes: docs };
  }

  async queryProduccion(payload: any) {
    const db = await getMongoDb();
    const pipeline = buildProduccionPipeline({
      kpi: payload.kpi as KPI,
      filters: payload.filters || {},
      group_by: payload.group_by || [],
      join: payload.join || [],
      order_by: payload.order_by || [],
      limit: payload.limit || 50,
    });

    const data = await db.collection("produccion").aggregate(pipeline, { allowDiskUse: true }).toArray();
    return { rows: data.length, data, pipeline };
  }

  async compararMoldes(opts: { moldes: string[]; kpi: KPI; periodo?: string }) {
    const moldes = (opts.moldes || [])
      .map((m) => String(m).trim().toUpperCase())
      .filter(Boolean);

    const dir: "asc" | "desc" =
      opts.kpi === "scrap_pct" || opts.kpi === "scrap_abs" || opts.kpi === "nok" ? "asc" : "desc";

    const order_by: OrderBy[] = [{ field: opts.kpi, dir }];

    const db = await getMongoDb();

    const pipeline = buildProduccionPipeline({
      kpi: opts.kpi,
      filters: { relative: opts.periodo || "ultimo_mes" } as any,
      group_by: ["molde"],
      order_by,
      limit: 200,
    });

    const matchStage = (pipeline.find((s) => s.$match)?.$match ?? {}) as any;
    matchStage.molde = { $in: moldes };
    pipeline[0] = { $match: matchStage };

    const data = await db.collection("produccion").aggregate(pipeline, { allowDiskUse: true }).toArray();
    return { data, pipeline };
  }

  async listCodigosPorMolde(opts: { molde_id: string; periodo?: string; maquinas?: number[] }) {
    const db = await getMongoDb();
    let mid = normalizeMoldeInput(opts.molde_id);

    // Si viene “MOL-1234”, intenta resolver a ID real de catálogo (para que matchee produccion)
    if (isShortMolde(mid)) {
      const rx = new RegExp(`${escapeRegex(mid)}-?$`, "i");
      const doc = await db.collection("moldes").findOne({ molde: { $regex: rx } }, { projection: { _id: 0, molde: 1 } });
      if (doc?.molde) mid = String(doc.molde).toUpperCase();
    }

    const payload: any = {
      kpi: "total_piezas",
      filters: {
        molde: mid,
        relative: opts.periodo || "todo",
      },
      group_by: ["codigo"],
      order_by: [{ field: "total_piezas", dir: "desc" }],
      limit: 200,
    };

    if (opts.maquinas?.length) payload.filters.maquinas = opts.maquinas;

    return this.queryProduccion(payload);
  }
}

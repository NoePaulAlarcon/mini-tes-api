import "dotenv/config";
import { MongoClient } from "mongodb";
import fg from "fast-glob";
import * as XLSX from "xlsx";
import path from "path";
import fs from "fs";

const URI = process.env.MONGODB_URI!;
const DBNAME = process.env.MONGO_DB || "mini_tes";
const RESET = String(process.env.SEED_RESET || "false").toLowerCase() === "true";

const DIR_PROD = process.env.EXCEL_PRODUCCION_DIR!;
const FILE_PT = process.env.EXCEL_PT_FILE!;
const FILE_MOLDES = process.env.EXCEL_MOLDES_FILE!;
const FILE_TCPT = process.env.EXCEL_TCPT_FILE!;
const FILE_PERSONAL = process.env.EXCEL_PERSONAL_FILE!;
const FILE_TNMAQ = process.env.EXCEL_TNMAQ_FILE!;
const FILE_MATRIZ = process.env.EXCEL_MATRIZ_FILE!;

function assertExists(p: string, label: string) {
  if (!p || !fs.existsSync(p)) throw new Error(`No existe ${label}: ${p}`);
}

function sanitizeKey(k: string) {
  return k
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")     // quita acentos
    .replace(/[^a-zA-Z0-9]+/g, "_")                      // espacios/símbolos -> _
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_")
    .toLowerCase();
}

function toNumber(v: any) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

function toDate(v: any) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function sheetToRows(file: string, sheetName: string | number) {
  const wb = XLSX.readFile(file, { cellDates: true });
  const ws =
    typeof sheetName === "number" ? wb.Sheets[wb.SheetNames[sheetName]] : wb.Sheets[sheetName];
  if (!ws) return [];
  return XLSX.utils.sheet_to_json(ws, { defval: null }) as Record<string, any>[];
}

async function ensureIndexes(db: any) {
  await db.collection("produccion").createIndex({ maq: 1 });
  await db.collection("produccion").createIndex({ codigo: 1, fecha: -1 });
  await db.collection("produccion").createIndex({ codigo: 1, maq: 1, tc_real: 1 });

  await db.collection("maquina_molde").createIndex({ maquina: 1, molde: 1 }, { unique: true });

  await db.collection("pt_componentes").createIndex({ pt_codigo: 1, pieza_codigo: 1 }, { unique: true });
  await db.collection("pt_descripciones").createIndex({ pt_codigo: 1 }, { unique: true });

  await db.collection("moldes").createIndex({ molde: 1 }, { unique: true });
  await db.collection("pt_tc").createIndex({ code: 1 }, { unique: true });
  await db.collection("personal").createIndex({ puesto: 1 }, { unique: true });
  await db.collection("tn_maq").createIndex({ maq: 1 }, { unique: true });
}

async function seedProduccion(db: any) {
  const files = await fg(["Produccion_*.xlsx", "produccion_*.xlsx"], {
    cwd: DIR_PROD,
    absolute: true,
    onlyFiles: true,
    ignore: ["**/~$*"],
  });

  const expectedCols = [
    "WEEK","FECHA","X","MAQ","N CTRL","NOMBRE COMPLETO","CODIGO","DESCRIPCIÓN","MOLDE","CAVIDAD",
    "OK","TC REAL","NOK","PLASTA","T PARO 1","CODIGO PARO 1","TIEMPO DISPONIBLE","T PARO 2","CODIGO PARO 2",
    "T PARO 3","CODIGO PARO 3","T PARO 4","CODIGO PARO 4","TIEMPO EFECTIVO","DISPONIB","Eficiencia",
    "CALIDAD","OEE","OBSERVACIONES","Fractura A","Rebaba B","Incompleta C","Rechupe D","Rafaga E","Arranque F",
    "Deformación G","Dif Tono H","Contaminadas I","Mal retrabajo J","Marca de Botador K","Rayadas golpe L",
    "Manchas M","Vibracion N","Otros","CAT","SEMI 0 / AUTO 1","EFICIENCIA OPERADOR","MP1","MP2","MP3",
    "CMP1","CMP2","CMP3","Machine",
  ];

  const col = db.collection("produccion");
  let inserted = 0;

  for (const file of files) {
    const rows = sheetToRows(file, "REGISTRO");
    if (!rows.length) continue;

    const cols = Object.keys(rows[0] || {});
    const missing = expectedCols.filter((c) => !cols.includes(c));
    if (missing.length) {
      console.log(`⚠️ Saltando ${path.basename(file)} (faltan columnas):`, missing);
      continue;
    }

    const batch: any[] = [];
    for (const r of rows) {
      const doc: any = {};
      for (const c of expectedCols) {
        const key = sanitizeKey(c);
        doc[key] = r[c];
      }

      // Normalizaciones clave (para consultas “limpias”)
      doc.codigo = (doc.codigo ?? "").toString().trim().toUpperCase() || null;
      doc.molde = doc.molde ? String(doc.molde).trim() : null;
      doc.maq = toNumber(doc.maq); // MAQ se maneja mejor numérica
      doc.fecha = toDate(doc.fecha);
      doc.ok = toNumber(doc.ok) ?? 0;
      doc.nok = toNumber(doc.nok) ?? 0;
      doc.tc_real = toNumber(doc.tc_real);

      if (!doc.codigo) continue;
      batch.push(doc);

      if (batch.length >= 2000) {
        await col.insertMany(batch, { ordered: false });
        inserted += batch.length;
        batch.length = 0;
      }
    }
    if (batch.length) {
      await col.insertMany(batch, { ordered: false });
      inserted += batch.length;
    }

    console.log(`✅ ${path.basename(file)} cargado. Total acumulado: ${inserted}`);
  }

  console.log(`📦 produccion total insertados: ${inserted}`);
}

async function seedPT(db: any) {
  const rows = sheetToRows(FILE_PT, "PT");
  if (!rows.length) return;

  const comp = db.collection("pt_componentes");
  const desc = db.collection("pt_descripciones");

  const compOps: any[] = [];
  const descMap = new Map<string, any>();

  for (const r of rows) {
    const pt_codigo = String(r["CÓDIGO PT"] ?? "").trim().toUpperCase();
    const pieza_codigo = String(r["CÓDIGO DE CMP"] ?? "").trim().toUpperCase();
    const tipo = r["TIPO"] != null ? String(r["TIPO"]).trim() : null;
    const cantidad = toNumber(r["CANTIDAD"]) ?? 0;
    const molde = r["MOLDE"] != null ? String(r["MOLDE"]).trim() : null;

    const descripcion_pt = r["DESCRIPCIÓN PT"] != null ? String(r["DESCRIPCIÓN PT"]) : null;
    const nivel = toNumber(r["NIV"]) ?? 0;

    if (pt_codigo && pieza_codigo) {
      compOps.push({
        updateOne: {
          filter: { pt_codigo, pieza_codigo },
          update: { $set: { pt_codigo, pieza_codigo, tipo, cantidad, molde } },
          upsert: true,
        },
      });
    }

    if (pt_codigo && !descMap.has(pt_codigo)) {
      descMap.set(pt_codigo, { pt_codigo, descripcion_pt, nivel });
    }
  }

  if (compOps.length) await comp.bulkWrite(compOps, { ordered: false });

  const descOps = Array.from(descMap.values()).map((d) => ({
    updateOne: { filter: { pt_codigo: d.pt_codigo }, update: { $set: d }, upsert: true },
  }));
  if (descOps.length) await desc.bulkWrite(descOps, { ordered: false });

  // colecciones “transaccionales” vacías (como tus tablas)
  await db.collection("movimientos_pts").insertOne({ _seed: true, createdAt: new Date() }).catch(() => {});
  await db.collection("movimientos_piezas").insertOne({ _seed: true, createdAt: new Date() }).catch(() => {});
  await db.collection("conteos_fisicos_pts").insertOne({ _seed: true, createdAt: new Date() }).catch(() => {});
  await db.collection("stock_actual").insertOne({ _seed: true, createdAt: new Date() }).catch(() => {});
  await db.collection("stock_actual_pts").insertOne({ _seed: true, createdAt: new Date() }).catch(() => {});
}

async function seedSimpleTable(db: any, file: string, sheet: string, collection: string, mapRow: (r:any)=>any, uniqueKey: string) {
  const rows = sheetToRows(file, sheet);
  const col = db.collection(collection);

  const ops = rows.map((r) => {
    const doc = mapRow(r);
    if (!doc?.[uniqueKey]) return null;
    return {
      updateOne: { filter: { [uniqueKey]: doc[uniqueKey] }, update: { $set: doc }, upsert: true },
    };
  }).filter(Boolean) as any[];

  if (ops.length) await col.bulkWrite(ops, { ordered: false });
}

async function seedMatriz(db: any) {
  const rows = sheetToRows(FILE_MATRIZ, 0);
  if (!rows.length) return;

  // La matriz trae CODE + columnas numéricas (15..26 etc), “I” = permitido
  const col = db.collection("maquina_molde");
  const ops: any[] = [];

  for (const r of rows) {
    const molde = r["CODE"] != null ? String(r["CODE"]).trim() : null;
    if (!molde) continue;

    for (const [k, v] of Object.entries(r)) {
      if (!/^\d+$/.test(String(k).trim())) continue;
      const maquina = Number(k);
      const valor = String(v ?? "").trim().toUpperCase();
      if (valor === "I") {
        ops.push({
          updateOne: {
            filter: { maquina, molde },
            update: { $set: { maquina, molde, permitido: true } },
            upsert: true,
          },
        });
      }
    }
  }

  if (ops.length) await col.bulkWrite(ops, { ordered: false });
  console.log(`✅ matriz maquina_molde upserts: ${ops.length}`);
}

async function main() {
  assertExists(DIR_PROD, "EXCEL_PRODUCCION_DIR");
  [FILE_PT, FILE_MOLDES, FILE_TCPT, FILE_PERSONAL, FILE_TNMAQ, FILE_MATRIZ].forEach((p, i) =>
    assertExists(p, `archivo excel #${i + 1}`)
  );

  const client = new MongoClient(URI);
  await client.connect();
  const db = client.db(DBNAME);

  if (RESET) {
    const cols = [
      "produccion","pt_componentes","pt_descripciones","movimientos_pts","movimientos_piezas",
      "conteos_fisicos_pts","stock_actual","stock_actual_pts","moldes","pt_tc","personal","tn_maq","maquina_molde",
    ];
    for (const c of cols) {
      await db.collection(c).deleteMany({}).catch(() => {});
    }
  }

  await ensureIndexes(db);

  await seedProduccion(db);
  await seedPT(db);

  await seedSimpleTable(db, FILE_MOLDES, "MOLDES", "moldes",
    (r) => ({
      molde: String(r["MOLDE"] ?? "").trim(),
      descripcion: r["DESCRIPCIÓN"] != null ? String(r["DESCRIPCIÓN"]) : null,
      tonelaje: toNumber(r["TONELAJE"]),
      tc: toNumber(r["TC"]),
      cavidades: toNumber(r["CAVIDADES"]),
      pc_hora: toNumber(r["PC/HORA"]),
    }),
    "molde"
  );

  await seedSimpleTable(db, FILE_TCPT, "TC_PT", "pt_tc",
    (r) => ({
      code: String(r["CODE"] ?? "").trim().toUpperCase(),
      name: r["NAME"] != null ? String(r["NAME"]) : null,
      tc_s: toNumber(r["TC_(S)"]),
      dl: toNumber(r["DL"]),
      piezas: toNumber(r["PIEZAS"]),
      piezas_hh: toNumber(r["PIEZAS HH"]),
    }),
    "code"
  );

  await seedSimpleTable(db, FILE_PERSONAL, "PERSONAL", "personal",
    (r) => ({
      puesto: String(r["PUESTO"] ?? "").trim().toUpperCase(),
      personal_fijo: toNumber(r["PERSONAL FIJO"]),
      m0tores: toNumber(r["M0TORES"]),
      procesos_adicionales: r["PROCESOS ADICIONALES"] != null ? String(r["PROCESOS ADICIONALES"]) : null,
    }),
    "puesto"
  );

  await seedSimpleTable(db, FILE_TNMAQ, "TN_MAQ", "tn_maq",
    (r) => ({
      maq: toNumber(r["MAQ"]),
      tn: toNumber(r["Tn"]),
    }),
    "maq"
  );

  await seedMatriz(db);

  await client.close();
  console.log("✅ Seed Mongo desde Excel terminado.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

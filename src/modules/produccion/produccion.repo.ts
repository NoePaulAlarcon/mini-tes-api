import mongoose from "mongoose";
import { COLLECTIONS, FIELDS } from "./produccion.fields";

type AnyDoc = Record<string, any>;

function col(name: string) {
  return mongoose.connection.collection(name);
}

function asISO(value: any): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function getMaquinasDisponibles(): Promise<number[]> {
  const maquinas = await col(COLLECTIONS.TN_MAQ).distinct(
    FIELDS.TN_MAQ.maquina,
    { [FIELDS.TN_MAQ.tn]: { $gt: 0 } }
  );

  return (maquinas ?? [])
    .filter((x) => x !== null && x !== undefined)
    .map((x) => Number(x))
    .sort((a, b) => a - b);
}

export async function getMoldePorCodigo(
  codigo: string
): Promise<{ molde: string; fecha: string | null } | null> {
  const pipeline = [
    { $match: { [FIELDS.PRODUCCION.codigo]: codigo } },
    { $sort: { [FIELDS.PRODUCCION.fecha]: -1 } },
    { $limit: 1 },
    {
      $project: {
        _id: 0,
        molde: `$${FIELDS.PRODUCCION.molde}`,
        fecha: `$${FIELDS.PRODUCCION.fecha}`,
      },
    },
  ];

  const res = await col(COLLECTIONS.PRODUCCION).aggregate(pipeline).toArray();
  const doc = res?.[0] as AnyDoc | undefined;
  if (!doc?.molde) return null;

  return { molde: String(doc.molde), fecha: asISO(doc.fecha) };
}

export async function isMaquinaMoldePermitido(
  maquina: number,
  molde: string
): Promise<boolean> {
  const doc = await col(COLLECTIONS.MAQUINA_MOLDE).findOne({
    [FIELDS.MAQUINA_MOLDE.maquina]: maquina,
    [FIELDS.MAQUINA_MOLDE.molde]: molde,
  });

  if (!doc) return false;
  return Boolean((doc as AnyDoc)[FIELDS.MAQUINA_MOLDE.permitido]);
}

/**
 * Mejor TC por (codigo, maquina):
 * 1) Calcula desde PRODUCCION: promedio de tc_real agrupado por molde
 * 2) Si no hay suficiente data, fallback a PT_TC (tc_s) por codigo
 */
export async function getMejorTc(
  codigo: string,
  maquina: number,
  minMuestras = 5
): Promise<{
  tc: number;
  muestras: number;
  molde?: string;
  fecha?: string | null;
  fuente: "produccion" | "pt_tc";
} | null> {
  const pipelineProd = [
    {
      $match: {
        [FIELDS.PRODUCCION.codigo]: codigo,
        [FIELDS.PRODUCCION.maquina]: maquina,
        [FIELDS.PRODUCCION.tc]: { $ne: null },
      },
    },
    {
      $group: {
        _id: `$${FIELDS.PRODUCCION.molde}`,
        tcProm: { $avg: `$${FIELDS.PRODUCCION.tc}` },
        muestras: { $sum: 1 },
        fechaMax: { $max: `$${FIELDS.PRODUCCION.fecha}` },
      },
    },
    { $match: { muestras: { $gte: minMuestras } } },
    { $sort: { tcProm: 1 } },
    { $limit: 1 },
    {
      $project: {
        _id: 0,
        molde: "$_id",
        tc: "$tcProm",
        muestras: 1,
        fecha: "$fechaMax",
      },
    },
  ];

  const r = await col(COLLECTIONS.PRODUCCION).aggregate(pipelineProd).toArray();
  const doc = r?.[0] as AnyDoc | undefined;

  if (doc?.tc !== undefined && doc?.tc !== null) {
    return {
      tc: Number(doc.tc),
      muestras: Number(doc.muestras ?? 0),
      molde: doc.molde ? String(doc.molde) : undefined,
      fecha: asISO(doc.fecha),
      fuente: "produccion",
    };
  }

  // Fallback: PT_TC (no está por máquina, pero sirve como estándar)
  const pt = await col(COLLECTIONS.PT_TC).findOne({
    [FIELDS.PT_TC.codigo]: codigo,
  });

  if (!pt?.[FIELDS.PT_TC.tc]) return null;

  return {
    tc: Number((pt as AnyDoc)[FIELDS.PT_TC.tc]),
    muestras: 0,
    fuente: "pt_tc",
  };
}

/**
 * Scrap promedio simple: nok / (ok + nok)
 * (Lo más tradicional/estable para empezar; luego lo refinamos si quieres incluir defectos por tipo)
 */
export async function getScrapPromedio(
  codigo: string,
  maquina: number,
  minMuestras = 5
): Promise<{ scrap: number; muestras: number } | null> {
  const pipeline = [
    {
      $match: {
        [FIELDS.PRODUCCION.codigo]: codigo,
        [FIELDS.PRODUCCION.maquina]: maquina,
      },
    },
    {
      $group: {
        _id: null,
        okSum: { $sum: { $ifNull: [`$${FIELDS.PRODUCCION.ok}`, 0] } },
        nokSum: { $sum: { $ifNull: [`$${FIELDS.PRODUCCION.nok}`, 0] } },
        muestras: { $sum: 1 },
      },
    },
    { $match: { muestras: { $gte: minMuestras } } },
    {
      $project: {
        _id: 0,
        muestras: 1,
        scrap: {
          $cond: [
            { $gt: [{ $add: ["$okSum", "$nokSum"] }, 0] },
            { $divide: ["$nokSum", { $add: ["$okSum", "$nokSum"] }] },
            0,
          ],
        },
      },
    },
  ];

  const r = await col(COLLECTIONS.PRODUCCION).aggregate(pipeline).toArray();
  const doc = r?.[0] as AnyDoc | undefined;
  if (!doc) return null;

  return { scrap: Number(doc.scrap), muestras: Number(doc.muestras) };
}

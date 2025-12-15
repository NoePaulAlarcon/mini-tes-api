import {
  getMaquinasDisponibles,
  getMoldePorCodigo,
  isMaquinaMoldePermitido,
  getMejorTc,
  getScrapPromedio,
} from "../modules/produccion/produccion.repo"; // ✅ ruta correcta

export const produccionResolvers = {
  Query: {
    maquinasDisponibles: async () => getMaquinasDisponibles(),

    moldePorCodigo: async (_: unknown, args: { codigo: string }) => {
      const r = await getMoldePorCodigo(args.codigo);
      if (!r) return null;
      return { codigo: args.codigo, molde: r.molde, fecha: r.fecha };
    },

    maquinaMoldePermitido: async (_: unknown, args: { maquina: number; molde: string }) =>
      isMaquinaMoldePermitido(args.maquina, args.molde),

    mejorTc: async (_: unknown, args: { codigo: string; maquina: number; minMuestras?: number }) => {
      const r = await getMejorTc(args.codigo, args.maquina, args.minMuestras ?? 5);
      if (!r) return null;
      return {
        codigo: args.codigo,
        maquina: args.maquina,
        molde: r.molde ?? null,
        tc: r.tc,
        muestras: r.muestras,
        fecha: r.fecha ?? null,
        fuente: r.fuente,
      };
    },

    scrapPromedio: async (_: unknown, args: { codigo: string; maquina: number; minMuestras?: number }) => {
      const r = await getScrapPromedio(args.codigo, args.maquina, args.minMuestras ?? 5);
      if (!r) return null;
      return { codigo: args.codigo, maquina: args.maquina, scrap: r.scrap, muestras: r.muestras };
    },
  },
};

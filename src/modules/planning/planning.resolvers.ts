import {
  getMaquinasDisponibles,
  getMoldePorCodigo,
  isMaquinaMoldePermitido,
  getMejorTc,
  getScrapPromedio,
} from "../produccion/produccion.repo";

type Item = { codigo: string; demanda: number };
type Input = { items: Item[]; minMuestras?: number };

export const planningResolvers = {
  Mutation: {
    runPlanificadorV1: async (_: unknown, args: { input: Input }) => {
      const minMuestras = args.input.minMuestras ?? 5;
      const warningsGlobal: string[] = [];

      const maquinas = await getMaquinasDisponibles();

      // cache para no recalcular permisos por (molde|maquina)
      const permisoCache = new Map<string, boolean>();

      const asignaciones = await Promise.all(
        args.input.items.map(async (it) => {
          const warnings: string[] = [];

          const moldeInfo = await getMoldePorCodigo(it.codigo);
          if (!moldeInfo?.molde) {
            warnings.push("Sin molde detectado para el código (no hay historial en produccion).");
            return {
              codigo: it.codigo,
              demanda: it.demanda,
              molde: null,
              maquina: null,
              tc: null,
              scrap: null,
              score: null,
              fuenteTc: null,
              warnings,
            };
          }

          const molde = moldeInfo.molde;

          // filtra máquinas permitidas
          const permitidas: number[] = [];
          for (const m of maquinas) {
            const key = `${molde}|${m}`;
            let ok = permisoCache.get(key);
            if (ok === undefined) {
              ok = await isMaquinaMoldePermitido(m, molde);
              permisoCache.set(key, ok);
            }
            if (ok) permitidas.push(m);
          }

          if (!permitidas.length) {
            warnings.push("No hay máquinas disponibles permitidas para este molde.");
            return {
              codigo: it.codigo,
              demanda: it.demanda,
              molde,
              maquina: null,
              tc: null,
              scrap: null,
              score: null,
              fuenteTc: null,
              warnings,
            };
          }

          // evalúa score por máquina
          let best: any = null;

          for (const m of permitidas) {
            const [tcInfo, scrapInfo] = await Promise.all([
              getMejorTc(it.codigo, m, minMuestras),
              getScrapPromedio(it.codigo, m, minMuestras),
            ]);

            if (!tcInfo) continue;

            const tc = tcInfo.tc;
            const scrap = scrapInfo?.scrap ?? 0;

            // score conservador: TC ajustado por rendimiento (scrap)
            // (si scrap=0.10 => tc/(0.90) sube el costo)
            const scoreBase = tc / Math.max(1 - scrap, 0.01);

            // pequeña penalización si el TC viene de pt_tc (menos confiable que histórico real)
            const score = tcInfo.fuente === "pt_tc" ? scoreBase * 1.05 : scoreBase;

            if (!best || score < best.score) {
              best = { maquina: m, tc, scrap, score, fuenteTc: tcInfo.fuente };
            }
          }

          if (!best) {
            warnings.push("No se encontró TC para ninguna máquina permitida.");
            return {
              codigo: it.codigo,
              demanda: it.demanda,
              molde,
              maquina: null,
              tc: null,
              scrap: null,
              score: null,
              fuenteTc: null,
              warnings,
            };
          }

          return {
            codigo: it.codigo,
            demanda: it.demanda,
            molde,
            maquina: best.maquina,
            tc: best.tc,
            scrap: best.scrap,
            score: best.score,
            fuenteTc: best.fuenteTc,
            warnings,
          };
        })
      );

      // warnings globales (resumen)
      for (const a of asignaciones) {
        if (a.warnings?.length) warningsGlobal.push(`${a.codigo}: ${a.warnings.join(" | ")}`);
      }

      return { asignaciones, warnings: warningsGlobal };
    },
  },
};

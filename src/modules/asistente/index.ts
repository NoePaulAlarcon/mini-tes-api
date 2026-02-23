import { HybridAssistantService } from "./asistente.service";
import { AsistenteRepo } from "./asistente.repo";

const service = new HybridAssistantService();
const repo = new AsistenteRepo();

export const asistenteResolvers = {
  Query: {
    asistente: async (_: any, args: { pregunta: string; session_id?: string }) => {
      return service.processQuery(args.pregunta, args.session_id || "default");
    },
    asistenteHealth: async () => {
      const h = await repo.health();
      return { ok: true, collections: h.collections };
    },
  },
};

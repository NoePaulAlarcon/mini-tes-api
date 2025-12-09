import { Checklist } from '../checklists/checklist.model';
import { Action } from '../actions/action.model';

export const dashboardResolvers = {
  Query: {
    dashboardOperacion: async () => {
      // --------- Checklists ----------
      const totalChecklists = await Checklist.countDocuments();
      const completadas = await Checklist.countDocuments({ status: 'COMPLETADA' });
      const enProceso = await Checklist.countDocuments({ status: 'EN_PROCESO' });
      const pendientes = await Checklist.countDocuments({ status: 'PENDIENTE' });

      const pctChecklists =
        totalChecklists > 0 ? (completadas / totalChecklists) * 100 : 0;

      // --------- Actions ----------
      const totalActions = await Action.countDocuments();
      const abiertas = await Action.countDocuments({ status: 'OPEN' });
      const completadasAcciones = await Action.countDocuments({ status: 'COMPLETED' });

      const pctActions =
        totalActions > 0 ? (completadasAcciones / totalActions) * 100 : 0;

      return {
        checklists: {
          total: totalChecklists,
          completadas,
          enProceso,
          pendientes,
          porcentajeCompletas: pctChecklists,
        },
        actions: {
          total: totalActions,
          abiertas,
          completadas: completadasAcciones,
          porcentajeCompletas: pctActions,
        },
      };
    },
  },
};

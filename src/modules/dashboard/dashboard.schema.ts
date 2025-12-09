export const dashboardTypeDefs = `#graphql
  type ChecklistStats {
    total: Int!
    completadas: Int!
    enProceso: Int!
    pendientes: Int!
    porcentajeCompletas: Float!
  }

  type ActionStats {
    total: Int!
    abiertas: Int!
    completadas: Int!
    porcentajeCompletas: Float!
  }

  type DashboardOperacion {
    checklists: ChecklistStats!
    actions: ActionStats!
  }

  extend type Query {
    dashboardOperacion: DashboardOperacion!
  }
`;

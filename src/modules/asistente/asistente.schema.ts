export const asistenteTypeDefs = `#graphql
  extend type Query {
    asistente(pregunta: String!, session_id: String): String!
    asistenteHealth: AsistenteHealth!
  }

  type AsistenteHealth {
    ok: Boolean!
    collections: [String!]!
  }
`;

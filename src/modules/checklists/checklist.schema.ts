export const checklistsTypeDefs = /* GraphQL */ `
  type Checklist {
    id: ID!
    name: String!
    createdAt: String!
    updatedAt: String!
  }

  extend type Query {
    listChecklists(limit: Int = 50): [Checklist!]!
  }

  extend type Mutation {
    createChecklist(name: String!): Checklist!
  }
`;

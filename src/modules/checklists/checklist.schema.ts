export const checklistTypeDefs = `#graphql
  enum ChecklistStatus {
    COMPLETADA
    EN_PROCESO
    PENDIENTE
  }

  type Checklist {
    id: ID!
    name: String!
    area: String!
    status: ChecklistStatus!
    createdAt: String!
  }

  input CreateChecklistInput {
    name: String!
    area: String!
    status: ChecklistStatus = PENDIENTE
  }

  input UpdateChecklistStatusInput {
    id: ID!
    status: ChecklistStatus!
  }

  extend type Query {
    listChecklists: [Checklist!]!
  }

  extend type Mutation {
    createChecklist(input: CreateChecklistInput!): Checklist!
    updateChecklistStatus(input: UpdateChecklistStatusInput!): Checklist!
  }
`;

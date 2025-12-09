export const actionTypeDefs = `#graphql
  enum ActionStatus {
    OPEN
    COMPLETED
  }

  type Action {
    id: ID!
    title: String!
    status: ActionStatus!
    responsibleId: String
    dueDate: String
    createdAt: String!
  }

  input CreateActionInput {
    title: String!
    status: ActionStatus = OPEN
    responsibleId: String
    dueDate: String
  }

  input UpdateActionStatusInput {
    id: ID!
    status: ActionStatus!
  }

  extend type Query {
    listActions: [Action!]!
  }

  extend type Mutation {
    createAction(input: CreateActionInput!): Action!
    updateActionStatus(input: UpdateActionStatusInput!): Action!
  }
`;

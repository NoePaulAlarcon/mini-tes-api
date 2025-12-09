// src/modules/users/user.schema.ts
export const userTypeDefs = `#graphql
  type User {
    id: ID!
    name: String!
    email: String!
    role: String!
    isActive: Boolean!
    createdAt: String!
  }

  input CreateUserInput {
    name: String!
    email: String!
    role: String!
    isActive: Boolean = true
  }

  extend type Query {
    listUsers: [User!]!
  }

  extend type Mutation {
    createUser(input: CreateUserInput!): User!
  }
`;

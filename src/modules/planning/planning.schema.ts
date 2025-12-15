import { gql } from "graphql-tag";

export const planningTypeDefs = gql`
  input PlanificadorItemInput {
    codigo: String!
    demanda: Int!
  }

  input RunPlanificadorV1Input {
    items: [PlanificadorItemInput!]!
    minMuestras: Int
  }

  type PlanificadorAsignacion {
    codigo: String!
    demanda: Int!
    molde: String
    maquina: Int
    tc: Float
    scrap: Float
    score: Float
    fuenteTc: String
    warnings: [String!]!
  }

  type RunPlanificadorV1Payload {
    asignaciones: [PlanificadorAsignacion!]!
    warnings: [String!]!
  }

  extend type Mutation {
    runPlanificadorV1(input: RunPlanificadorV1Input!): RunPlanificadorV1Payload!
  }
`;

import { gql } from "graphql-tag";

export const produccionTypeDefs = gql`
  type MoldeInfo {
    codigo: String!
    molde: String!
    fecha: String
  }

  type TcInfo {
    codigo: String!
    maquina: Int!
    molde: String
    tc: Float!
    muestras: Int!
    fecha: String
    fuente: String!
  }

  type ScrapInfo {
    codigo: String!
    maquina: Int!
    scrap: Float!
    muestras: Int!
  }

  extend type Query {
    maquinasDisponibles: [Int!]!
    moldePorCodigo(codigo: String!): MoldeInfo
    maquinaMoldePermitido(maquina: Int!, molde: String!): Boolean!
    mejorTc(codigo: String!, maquina: Int!, minMuestras: Int): TcInfo
    scrapPromedio(codigo: String!, maquina: Int!, minMuestras: Int): ScrapInfo
  }
`;

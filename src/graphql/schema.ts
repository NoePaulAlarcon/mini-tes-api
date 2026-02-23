import merge from "lodash.merge";

import { userTypeDefs } from "../modules/users/user.schema";
import { userResolvers } from "../modules/users/user.resolvers";

import { checklistsTypeDefs } from "../modules/checklists/checklist.schema";
import { checklistsResolvers } from "../modules/checklists/checklists.resolvers";

import { actionTypeDefs } from "../modules/actions/action.schema";
import { actionResolvers } from "../modules/actions/action.resolvers";

import { dashboardTypeDefs } from "../modules/dashboard/dashboard.schema";
import { dashboardResolvers } from "../modules/dashboard/dashboard.resolvers";

import { produccionTypeDefs } from "./produccion.schema";
import { produccionResolvers } from "./produccion.resolvers";

import { planningTypeDefs } from "../modules/planning/planning.schema";
import { planningResolvers } from "../modules/planning/planning.resolvers";

// ✅ NUEVO: asistente
import { asistenteTypeDefs } from "../modules/asistente/asistente.schema";
import { asistenteResolvers } from "../modules/asistente/asistente.resolvers";


const baseTypeDefs = `#graphql
  type Query {
    hello: String!
  }

  type Mutation {
    _empty: String
  }
`;

const baseResolvers = {
  Query: {
    hello: () => "Hola desde Mini TES GraphQL",
  },
};

export const typeDefs = [
  baseTypeDefs,
  userTypeDefs,
  checklistsTypeDefs,
  actionTypeDefs,
  dashboardTypeDefs,
  produccionTypeDefs,
  planningTypeDefs,
  asistenteTypeDefs, // ✅
];

// ✅ Apollo “feliz”: un solo objeto
export const resolvers = merge(
  {},
  baseResolvers,
  userResolvers,
  checklistsResolvers,
  actionResolvers,
  dashboardResolvers,
  produccionResolvers,
  planningResolvers,
  asistenteResolvers, // ✅
);
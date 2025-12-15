import { userTypeDefs } from '../modules/users/user.schema';
import { userResolvers } from '../modules/users/user.resolvers';

import { checklistTypeDefs } from '../modules/checklists/checklist.schema';
import { checklistResolvers } from '../modules/checklists/checklist.resolvers';

import { actionTypeDefs } from '../modules/actions/action.schema';
import { actionResolvers } from '../modules/actions/action.resolvers';

import { dashboardTypeDefs } from '../modules/dashboard/dashboard.schema';
import { dashboardResolvers } from '../modules/dashboard/dashboard.resolvers';

import { produccionTypeDefs } from './produccion.schema';
import { produccionResolvers } from './produccion.resolvers';

import { planningTypeDefs } from '../modules/planning/planning.schema';
import { planningResolvers } from '../modules/planning/planning.resolvers';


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
    hello: () => 'Hola desde Mini TES GraphQL',
  },
};

export const typeDefs = [
  baseTypeDefs,
  userTypeDefs,
  checklistTypeDefs,
  actionTypeDefs,
  dashboardTypeDefs,
  produccionTypeDefs,
  planningTypeDefs, // ✅
];

export const resolvers = [
  baseResolvers,
  userResolvers,
  checklistResolvers,
  actionResolvers,
  dashboardResolvers,
  produccionResolvers,
  planningResolvers, // ✅
];


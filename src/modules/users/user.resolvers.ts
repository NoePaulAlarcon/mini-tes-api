// src/modules/users/user.resolvers.ts
import { User } from './user.model';

interface CreateUserInput {
  name: string;
  email: string;
  role: string;
  isActive?: boolean;
}

export const userResolvers = {
  Query: {
    listUsers: async () => {
      const users = await User.find().sort({ createdAt: -1 });
      return users;
    },
  },

  Mutation: {
    createUser: async (
      _: unknown,
      { input }: { input: CreateUserInput }
    ) => {
      const user = await User.create(input);
      return user;
    },
  },
};

import { Action } from './action.model';

interface CreateActionInput {
  title: string;
  status?: string;
  responsibleId?: string | null;
  dueDate?: string | null;
}

interface UpdateActionStatusInput {
  id: string;
  status: string;
}

export const actionResolvers = {
  Query: {
    listActions: async () => {
      const docs = await Action.find().sort({ createdAt: -1 });
      return docs;
    },
  },

  Mutation: {
    createAction: async (
      _: unknown,
      { input }: { input: CreateActionInput }
    ) => {
      const { title, status, responsibleId, dueDate } = input;

      const doc = await Action.create({
        title,
        status: status || 'OPEN',
        responsibleId: responsibleId || null,
        dueDate: dueDate ? new Date(dueDate) : null,
      });

      return doc;
    },

    updateActionStatus: async (
      _: unknown,
      { input }: { input: UpdateActionStatusInput }
    ) => {
      const { id, status } = input;
      const doc = await Action.findByIdAndUpdate(
        id,
        { status },
        { new: true }
      );

      if (!doc) {
        throw new Error('Acción no encontrada');
      }

      return doc;
    },
  },
};

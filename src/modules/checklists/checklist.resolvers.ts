import { Checklist } from './checklist.model';

interface CreateChecklistInput {
  name: string;
  area: string;
  status?: string;
}

interface UpdateChecklistStatusInput {
  id: string;
  status: string;
}

export const checklistResolvers = {
  Query: {
    listChecklists: async () => {
      const docs = await Checklist.find().sort({ createdAt: -1 });
      return docs;
    },
  },

  Mutation: {
    createChecklist: async (
      _: unknown,
      { input }: { input: CreateChecklistInput }
    ) => {
      const doc = await Checklist.create(input);
      return doc;
    },

    updateChecklistStatus: async (
      _: unknown,
      { input }: { input: UpdateChecklistStatusInput }
    ) => {
      const { id, status } = input;
      const doc = await Checklist.findByIdAndUpdate(
        id,
        { status },
        { new: true }
      );

      if (!doc) {
        throw new Error('Checklist no encontrada');
      }

      return doc;
    },
  },
};

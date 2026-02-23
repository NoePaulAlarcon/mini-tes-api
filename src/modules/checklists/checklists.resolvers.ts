import { createChecklist, listChecklists } from "./checklists.repo";

function toGql(doc: any) {
  return {
    id: String(doc._id),
    name: doc.name,
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: new Date(doc.updatedAt).toISOString(),
  };
}

export const checklistsResolvers = {
  Query: {
    listChecklists: async (_: any, args: { limit?: number }) => {
      const rows = await listChecklists(args?.limit ?? 50);
      return rows.map(toGql);
    },
  },

  Mutation: {
    createChecklist: async (_: any, args: { name: string }) => {
      const name = String(args?.name ?? "").trim();
      if (!name) throw new Error("name es requerido");

      const doc = await createChecklist(name);
      return toGql(doc);
    },
  },
};

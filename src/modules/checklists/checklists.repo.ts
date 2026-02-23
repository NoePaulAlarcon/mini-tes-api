import mongoose from "mongoose";

type ChecklistDoc = {
  _id: any;
  name: string;
  createdAt: Date;
  updatedAt: Date;
};

function collection() {
  const db = mongoose.connection.db;
  if (!db) throw new Error("MongoDB no conectado (mongoose.connection.db es null).");
  return db.collection<ChecklistDoc>("checklists");
}

export async function createChecklist(name: string): Promise<ChecklistDoc> {
  const now = new Date();
  const doc = { name, createdAt: now, updatedAt: now };

  const res = await collection().insertOne(doc as any);
  return { _id: res.insertedId, ...doc } as ChecklistDoc;
}

export async function listChecklists(limit = 50): Promise<ChecklistDoc[]> {
  return collection()
    .find({})
    .sort({ createdAt: -1 })
    .limit(Math.max(1, Math.min(limit, 200)))
    .toArray();
}

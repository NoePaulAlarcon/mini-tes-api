import mongoose from "mongoose";
import type { Db } from "mongodb";

let _db: Db | null = null;

export async function connectDB(): Promise<Db> {
  if (_db) return _db;

  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("Falta MONGODB_URI en .env");

  await mongoose.connect(uri);

  const nativeDb = mongoose.connection.db;
  if (!nativeDb) throw new Error("Mongoose conectó, pero no hay connection.db");

  _db = nativeDb;
  console.log("✅ Conectado a MongoDB (vía Mongoose)");
  return _db;
}

export function getDB(): Db {
  if (!_db) throw new Error("DB no inicializada. Llama connectDB() primero.");
  return _db;
}
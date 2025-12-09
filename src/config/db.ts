import mongoose from 'mongoose';
import { MONGODB_URI } from './env';

export async function connectDB(): Promise<void> {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log('✅ Conectado a MongoDB');
  } catch (error) {
    console.error('❌ Error al conectar a MongoDB:', error);
    process.exit(1); // Cerramos la app si no hay DB
  }
}

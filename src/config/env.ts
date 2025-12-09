import 'dotenv/config';

export const MONGODB_URI: string =
  process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/mini_tes_dev';

export const PORT: number = Number(process.env.PORT) || 4000;

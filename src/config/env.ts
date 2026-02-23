import "dotenv/config";

export const PORT: number = Number(process.env.PORT) || 4000;

// (si ya tienes otras vars, déjalas igual)
export const OPENAI_API_KEY: string = process.env.OPENAI_API_KEY || "";
export const MONGODB_URI: string =
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
export const MONGO_DB: string = process.env.MONGO_DB || "mini_tes_dev";
export const APP_TZ: string = process.env.APP_TZ || "America/Mexico_City";
export const OPENAI_MODEL: string = process.env.OPENAI_MODEL || "gpt-5";
export const REQUIRE_OPENAI = () => {
  if (!OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY en .env");
};

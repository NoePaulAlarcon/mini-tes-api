import OpenAI from "openai";
import { OPENAI_API_KEY, OPENAI_MODEL, REQUIRE_OPENAI } from "./env";

REQUIRE_OPENAI();

export const openai = new OpenAI({ apiKey: OPENAI_API_KEY });
export const MODEL = OPENAI_MODEL;

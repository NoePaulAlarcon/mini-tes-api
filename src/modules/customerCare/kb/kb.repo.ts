import fs from "node:fs";
import path from "node:path";

export interface KbArticle {
  kbId: string;
  brand: string; // TAURUS | PUREIT | etc.
  title: string;
  body: string;
  tags: string[];
}

function tokenize(s: string): string[] {
  return (s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function loadKb(): KbArticle[] {
  const p =
    process.env.CC_KB_JSON_PATH ||
    path.join(__dirname, "kb.data.json"); // coloca kb.data.json junto a este archivo

  try {
    const raw = fs.readFileSync(p, "utf-8");
    const data = JSON.parse(raw);
    if (Array.isArray(data)) return data as KbArticle[];
  } catch {
    // fallback silencioso
  }

  return [];
}

const KB: KbArticle[] = loadKb();

export async function kbSearch(query: string): Promise<{ best?: KbArticle; score: number }> {
  const qTokens = tokenize(query);
  const q = new Set(qTokens);
  if (!q.size || !KB.length) return { score: 0 };

  const qLower = query.toLowerCase();
  const brandHint =
    qLower.includes("pureit") ? "PUREIT" :
    qLower.includes("taurus") ? "TAURUS" :
    null;

  let best: KbArticle | undefined;
  let bestScore = 0;

  for (const a of KB) {
    if (brandHint && a.brand !== brandHint) continue;

    const docTokens = new Set([
      ...tokenize(a.title),
      ...tokenize(a.body),
      ...(a.tags || []).map((t) => String(t).toLowerCase()),
    ]);

    let hit = 0;
    for (const w of q) if (docTokens.has(w)) hit++;

    // Jaccard
    const denom = (q.size + docTokens.size - hit) || 1;
    const score = hit / denom;

    const finalScore = score;
    if (finalScore > bestScore) {
      bestScore = finalScore;
      best = a;
    }
  }

  return { best, score: bestScore };
}

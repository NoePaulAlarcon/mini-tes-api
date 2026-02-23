import path from "node:path";

export type ManualItem = {
  id: string;            // slug para URL
  brand: "Taurus";
  product: string;
  model: string;         // nombre comercial
  code?: string;         // código interno si aplica
  aliases: string[];     // palabras para match
  filePath: string;      // ruta local al PDF
  fileName: string;      // nombre para descarga
};

// ✅ Como tus PDFs están en: src/modules/customerCare/manuals/
const BASE_DIR = path.resolve(process.cwd(), "src/modules/customerCare/manuals");

export const MANUALS: ManualItem[] = [
  {
    id: "blaze",
    brand: "Taurus",
    product: "Licuadora",
    model: "BLAZE",
    code: "M91215100",
    aliases: ["blaze", "m91215100", "licuadora blaze", "m91215100_blaze_im"],
    filePath: path.join(BASE_DIR, "M91215100_BLAZE_IM.pdf"),
    fileName: "M91215100_BLAZE_IM.pdf",
  },
  {
    id: "ariel-penelope",
    brand: "Taurus",
    product: "Plancha de vapor",
    model: "ARIEL / PENELOPE",
    code: "M91809700",
    aliases: ["ariel", "penelope", "plancha penelope", "plancha ariel", "ariel_penelope_im"],
    filePath: path.join(BASE_DIR, "ARIEL_PENELOPE_IM.pdf"),
    fileName: "ARIEL_PENELOPE_IM.pdf",
  },
  {
    id: "alpha-duo",
    brand: "Taurus",
    product: "Parrilla eléctrica",
    model: "ALPHA DUO",
    code: "M96812200",
    aliases: ["alpha duo", "alpha-duo", "m96812200", "parrilla alpha duo", "m96812200_alpha_duo_v1b_im"],
    filePath: path.join(BASE_DIR, "M96812200_ALPHA_DUO_V1B_IM.pdf"),
    fileName: "M96812200_ALPHA_DUO_V1B_IM.pdf",
  },
  {
    id: "air-force",
    brand: "Taurus",
    product: "Ventilador de pedestal",
    model: "AIR FORCE",
    code: "M94411800",
    aliases: ["air force", "air-force", "airforce", "m94411800", "ventilador air force", "m94411800_airforce_im"],
    filePath: path.join(BASE_DIR, "M94411800_AirForce_IM.pdf"),
    fileName: "M94411800_AirForce_IM.pdf",
  },
];

function norm(s: string): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // quita acentos
    .replace(/[^a-z0-9\s\-_/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ✅ Esto arregla tu error TS2305
export function getManualById(id: string): ManualItem | undefined {
  const k = norm(id);
  return MANUALS.find((m) => norm(m.id) === k);
}

export function findManualByText(text: string): ManualItem | null {
  const t = norm(text);
  return (
    MANUALS.find((m) => m.aliases.some((a) => t.includes(norm(a)))) || null
  );
}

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
  {
    id: "austros-v2",
    brand: "Taurus",
    product: "Ventilador de pedestal",
    model: "AUSTROS (VER. II) / AUSTROS AZUL (VER. II)",
    code: "M94412900",
    aliases: [
      "austros", "austros v2", "austros ver ii", "austros version 2",
      "austros azul", "austros azul v2", "austros azul ver ii",
      "m94412900", "m94413000",
      "ventilador austros", "austrosv2_austrosazulv2_im",
    ],
    filePath: path.join(BASE_DIR, "AustrosV2_AustrosAzulV2_IM.pdf"),
    fileName: "AustrosV2_AustrosAzulV2_IM.pdf",
  },
  {
    id: "austros-v3",
    brand: "Taurus",
    product: "Ventilador de pedestal",
    model: "AUSTROS (VER. III) / AUSTROS AZUL (VER. III)",
    code: "M94412901",
    aliases: [
      "austros v3", "austros ver iii", "austros version 3",
      "austros azul v3", "austros azul ver iii",
      "m94412901", "m94413001",
      "ventilador austros v3", "austros_v3_austros-azul_v3_im_lr",
      "ecojet",
    ],
    filePath: path.join(BASE_DIR, "AUSTROS_V3_AUSTROS-AZUL_V3_IM_LR.pdf"),
    fileName: "AUSTROS_V3_AUSTROS-AZUL_V3_IM_LR.pdf",
  },
  {
    id: "alcinoo",
    brand: "Taurus",
    product: "Alaciadora de cabello",
    model: "ALCINOO",
    code: "M90100000",
    aliases: [
      "alcinoo", "m90100000", "alaciadora alcinoo", "alaciadora de cabello",
      "plancha de cabello", "m90100000_alcinoo_v1t_im",
    ],
    filePath: path.join(BASE_DIR, "M90100000_ALCINOO_V1T_IM.pdf"),
    fileName: "M90100000_ALCINOO_V1T_IM.pdf",
  },

  // --------------------
  // Licuadoras / Blenders
  // --------------------
  {
    id: "granite",
    brand: "Taurus",
    product: "Licuadora",
    model: "GRANITE (VER. I TER)",
    code: "M91208202",
    aliases: [
      "granite",
      "granite ver i",
      "granite ver. i",
      "granite ver i ter",
      "m91208202",
      "licuadora granite",
      "granite_v1t",
    ],
    filePath: path.join(
      BASE_DIR,
      "GRANITE_V1T-EVAN_V1B-HALEY_V1T_IM_LR_ff215b27-4f86-4526-b17c-326ad7dd2f3e.pdf"
    ),
    fileName: "GRANITE_V1T-EVAN_V1B-HALEY_V1T_IM_LR_ff215b27-4f86-4526-b17c-326ad7dd2f3e.pdf",
  },
  {
    id: "evan",
    brand: "Taurus",
    product: "Licuadora",
    model: "EVAN (VER. I BIS)",
    code: "M91202601",
    aliases: [
      "evan",
      "evan ver i",
      "evan ver. i",
      "evan ver i bis",
      "m91202601",
      "licuadora evan",
      "evan_v1b",
    ],
    filePath: path.join(
      BASE_DIR,
      "GRANITE_V1T-EVAN_V1B-HALEY_V1T_IM_LR_ff215b27-4f86-4526-b17c-326ad7dd2f3e.pdf"
    ),
    fileName: "GRANITE_V1T-EVAN_V1B-HALEY_V1T_IM_LR_ff215b27-4f86-4526-b17c-326ad7dd2f3e.pdf",
  },
  {
    id: "haley",
    brand: "Taurus",
    product: "Licuadora",
    model: "HALEY (VER. I TER)",
    code: "M91207401",
    aliases: [
      "haley",
      "haley ver i",
      "haley ver. i",
      "haley ver i ter",
      "m91207401",
      "licuadora haley",
      "haley_v1t",
    ],
    filePath: path.join(
      BASE_DIR,
      "GRANITE_V1T-EVAN_V1B-HALEY_V1T_IM_LR_ff215b27-4f86-4526-b17c-326ad7dd2f3e.pdf"
    ),
    fileName: "GRANITE_V1T-EVAN_V1B-HALEY_V1T_IM_LR_ff215b27-4f86-4526-b17c-326ad7dd2f3e.pdf",
  },
  {
    id: "grandeur-touch",
    brand: "Taurus",
    product: "Licuadora",
    model: "GRANDEUR TOUCH",
    code: "M91214850",
    aliases: [
      "grandeur touch",
      "grandeur-touch",
      "grandeur",
      "m91214850",
      "licuadora grandeur",
      "licuadora grandeur touch",
      "m91214850_grandeur-touch_im",
    ],
    filePath: path.join(BASE_DIR, "M91214850_GRANDEUR-TOUCH_IM.pdf"),
    fileName: "M91214850_GRANDEUR-TOUCH_IM.pdf",
  },
  {
    id: "blender-2go",
    brand: "Taurus",
    product: "Licuadora",
    model: "Blender 2GO!",
    code: "M91214200",
    aliases: [
      "blender 2go",
      "blender2go",
      "2go",
      "2 go",
      "m91214200",
      "licuadora 2go",
      "licuadora blender 2go",
      "m91214200_blender-2go_im",
    ],
    filePath: path.join(BASE_DIR, "M91214200_Blender-2GO_IM-2.pdf"),
    fileName: "M91214200_Blender-2GO_IM-2.pdf",
  },
  {
    id: "valencia",
    brand: "Taurus",
    product: "Licuadora",
    model: "VALENCIA (VER. I TER)",
    code: "M91216200",
    aliases: [
      "valencia",
      "valencia ver i",
      "valencia ver. i",
      "valencia ver i ter",
      "m91216200",
      "licuadora valencia",
      "valencia_v1t",
    ],
    filePath: path.join(
      BASE_DIR,
      "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf"
    ),
    fileName: "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf",
  },
  {
    id: "valencia-eco",
    brand: "Taurus",
    product: "Licuadora",
    model: "VALENCIA ECO",
    code: "M91214900",
    aliases: [
      "valencia eco",
      "valencia-eco",
      "m91214900",
      "licuadora valencia eco",
      "valencia_eco",
    ],
    filePath: path.join(
      BASE_DIR,
      "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf"
    ),
    fileName: "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf",
  },
  {
    id: "granada",
    brand: "Taurus",
    product: "Licuadora",
    model: "GRANADA (VER. I BIS)",
    code: "M91207901",
    aliases: [
      "granada",
      "granada ver i",
      "granada ver. i",
      "granada ver i bis",
      "m91207901",
      "licuadora granada",
      "granada_v2",
    ],
    filePath: path.join(
      BASE_DIR,
      "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf"
    ),
    fileName: "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf",
  },
  {
    id: "gaudi",
    brand: "Taurus",
    product: "Licuadora",
    model: "GAUDÍ (VER. II)",
    code: "M91214910",
    aliases: [
      "gaudi",
      "gaudi ver ii",
      "gaudi ver. ii",
      "m91214910",
      "licuadora gaudi",
      "gaudi_v2",
    ],
    filePath: path.join(
      BASE_DIR,
      "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf"
    ),
    fileName: "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf",
  },
  {
    id: "vitra-10",
    brand: "Taurus",
    product: "Licuadora",
    model: "VITRA 10 (VER. II)",
    code: "M91205710",
    aliases: [
      "vitra 10",
      "vitra10",
      "vitra-10",
      "vitra 10 ver ii",
      "m91205710",
      "licuadora vitra 10",
      "vitra_10_v2",
    ],
    filePath: path.join(
      BASE_DIR,
      "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf"
    ),
    fileName: "VALENCIA_V1T-VALENCIA_ECO-GRANADA_V2-GAUDI_V2-VITRA_10_V2_IM.pdf",
  },

  // --------------------
  // Ventilación
  // --------------------
  {
    id: "eolo",
    brand: "Taurus",
    product: "Circulador de aire",
    model: "EOLO",
    code: "M94407800",
    aliases: [
      "eolo",
      "m94407800",
      "circulador eolo",
      "circulador de aire eolo",
      "m94407800_eolo_im",
    ],
    filePath: path.join(BASE_DIR, "M94407800_EOLO_IM.pdf"),
    fileName: "M94407800_EOLO_IM.pdf",
  },
  {
    id: "boreal",
    brand: "Taurus",
    product: "Ventilador de pedestal",
    model: "BOREAL",
    code: "M94409600",
    aliases: [
      "boreal",
      "m94409600",
      "ventilador boreal",
      "boreal_im",
    ],
    filePath: path.join(BASE_DIR, "M94409600_BOREAL_IM.pdf"),
    fileName: "M94409600_BOREAL_IM.pdf",
  },
  {
    id: "bolt-v3",
    brand: "Taurus",
    product: "Ventilador de pared",
    model: "BOLT (VER. III)",
    code: "M94410101",
    aliases: [
      "bolt",
      "bolt v3",
      "bolt ver iii",
      "bolt ver. iii",
      "m94410101",
      "ventilador bolt",
      "ventilador de pared bolt",
      "m94410101_bolt",
    ],
    filePath: path.join(BASE_DIR, "M94410101_BOLT_V3_IM_LR.pdf"),
    fileName: "M94410101_BOLT_V3_IM_LR.pdf",
  },

  // --------------------
  // Cocina
  // --------------------
  {
    id: "caronte",
    brand: "Taurus",
    product: "Hervidor de agua",
    model: "CARONTE (VER. I TER)",
    code: "M95802400",
    aliases: [
      "caronte",
      "caronte ver i",
      "caronte ver. i",
      "caronte ver i ter",
      "m95802400",
      "hervidor caronte",
      "tetera caronte",
      "m95802400_caronte",
    ],
    filePath: path.join(BASE_DIR, "M95802400_CARONTE_V1T_IM_LowRes-2.pdf"),
    fileName: "M95802400_CARONTE_V1T_IM_LowRes-2.pdf",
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
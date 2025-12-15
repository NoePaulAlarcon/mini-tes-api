export const COLLECTIONS = {
  PRODUCCION: "produccion",
  MAQUINA_MOLDE: "maquina_molde",
  PT_TC: "pt_tc",
  TN_MAQ: "tn_maq",
} as const;

export const FIELDS = {
  PRODUCCION: {
    codigo: "codigo",
    molde: "molde",
    fecha: "fecha",
    maquina: "maq",
    tc: "tc_real",
    ok: "ok",
    nok: "nok",
  },
  MAQUINA_MOLDE: {
    maquina: "maquina",
    molde: "molde",
    permitido: "permitido",
  },
  PT_TC: {
    codigo: "code",
    tc: "tc_s",
  },
  TN_MAQ: {
    maquina: "maq",
    tn: "tn",
  },
} as const;

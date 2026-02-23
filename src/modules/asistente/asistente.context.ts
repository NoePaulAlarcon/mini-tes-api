export type ChatTurn = { pregunta: string; respuesta: string };

export type SessionState = {
  history: ChatTurn[];
  user_name: string | null;
  last_response_id: string | null;
  last_molde_id: string | null;
  last_codigo: string | null;
  last_maq: number | null;
};

export class SmartContext {
  private maxTurns: number;
  private sessions: Record<string, SessionState>;

  constructor(maxTurns = 10) {
    this.maxTurns = maxTurns;
    this.sessions = {};
  }

  private getSession(sessionId: string): SessionState {
    if (!this.sessions[sessionId]) {
      this.sessions[sessionId] = {
        history: [],
        user_name: null,
        last_response_id: null,
        last_molde_id: null,
        last_codigo: null,
        last_maq: null,
      };
    }
    return this.sessions[sessionId];
  }

  add(sessionId: string, pregunta: string, respuesta: string) {
    const s = this.getSession(sessionId);

    if (!s.user_name) {
      const m = (pregunta || "").toLowerCase().match(/(?:soy|me llamo|mi nombre es)\s+(\w+)/i);
      if (m?.[1]) s.user_name = m[1].charAt(0).toUpperCase() + m[1].slice(1);
    }

    s.history.push({ pregunta, respuesta });
    if (s.history.length > this.maxTurns) s.history = s.history.slice(-this.maxTurns);
  }

  getMessages(sessionId: string) {
    const s = this.getSession(sessionId);
    const msgs: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const h of s.history) {
      msgs.push({ role: "user", content: h.pregunta });
      msgs.push({ role: "assistant", content: h.respuesta });
    }
    return msgs;
  }

  getUserName(sessionId: string) {
    return this.getSession(sessionId).user_name;
  }

  getLastResponseId(sessionId: string) {
    return this.getSession(sessionId).last_response_id;
  }

  setLastResponseId(sessionId: string, rid: string | null) {
    this.getSession(sessionId).last_response_id = rid;
  }

  getLastEntities(sessionId: string) {
    const s = this.getSession(sessionId);
    return { molde_id: s.last_molde_id, codigo: s.last_codigo, maq: s.last_maq };
  }

  setLastEntities(
    sessionId: string,
    opts: { molde_id?: string | null; codigo?: string | null; maq?: number | null }
  ) {
    const s = this.getSession(sessionId);

    if (opts.molde_id && String(opts.molde_id).trim()) s.last_molde_id = String(opts.molde_id).trim().toUpperCase();
    if (opts.codigo && String(opts.codigo).trim()) s.last_codigo = String(opts.codigo).trim().toUpperCase();

    if (opts.maq !== undefined && opts.maq !== null) {
      const m = Number(opts.maq);
      if (Number.isFinite(m) && m > 0) s.last_maq = Math.trunc(m);
    }
  }
}

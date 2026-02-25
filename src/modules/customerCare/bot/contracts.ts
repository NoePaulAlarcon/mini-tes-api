// contracts.ts
export type Channel = "whatsapp" | "demo";

export type LockMode = "BOT" | "HUMAN";
export type BotState = "FAQ" | "INTAKE" | "CONFIRM"; // ✅ NEW

export type ProtocolFlags = {
  offeredServiceCenters: boolean;
  awaitingManualCheck: boolean;
  warrantyIntakeStarted?: boolean;
};

export interface InboundMessage {
  tenantId: string;
  channelId: string;

  channel: Channel;

  waId: string;              // 521...
  ticketId?: string;         // si ya lo tienes a la mano en el worker
  providerMessageId: string; // wamid...
  text: string;
  timestamp: number;         // epoch seconds
}

export interface ConversationState {
  lockMode: LockMode;
  state: BotState;
  fields: {
    producto?: string;
    modelo?: string;
    problema?: string;
    fecha_compra?: string;

    // ✅ NEW (metadatos internos para CONFIRM / corrección)
    __confirmStage?: "confirm" | "choose_field";
    __editField?: "producto" | "modelo" | "problema" | "fecha_compra";

    [k: string]: any;
  };
  missing: string[];
  turnCount: number;
}

export type BotAction =
  | { type: "reply"; text: string }
  | { type: "ask"; field: string; prompt: string }
  | { type: "handoff_human"; reason: string }
  | { type: "ticket_ready"; payload: Record<string, any> };

export interface BotResult {
  actions: BotAction[];
  nextState?: Partial<ConversationState>;
}

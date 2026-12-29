// Types for the Freebuff Sites realtime browser SDK (realtime.js).

export interface RealtimeMember {
  connectionId: string;
  userId: string;
  data?: { s?: string; n?: string } | unknown;
}

export interface RealtimeMessage {
  type: string;
  event?: string;
  data?: unknown;
  members?: RealtimeMember[];
  userId?: string;
  connectionId?: string;
}

export interface RealtimeConnection {
  broadcast(event: string, data: unknown): boolean;
  presence(data: unknown): boolean;
  close(): void;
}

export function connectRealtime(options: {
  room: string;
  ticketUrl?: string;
  headers?: Record<string, string>;
  onMessage?: (message: RealtimeMessage) => void;
  onStatus?: (status: string) => void;
  websocketUrl?: (url: string) => string;
}): RealtimeConnection;

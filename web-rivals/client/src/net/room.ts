// Freebuff Sites port: moves the game's WebSocket protocol onto a Sites realtime
// room. The room's creator (the GameCenter host) runs the authoritative Room in
// the browser; everyone else is a peer that sends input and reads snapshots.
//
// Wire frames (one realtime broadcast event per frame):
//   peer -> host  { k: 'c', s: session, n: name, d: protocolJSON }
//   host -> peer  { k: 's', to: session | null, d: protocolJSON }
// `to: null` means everyone. The protocol itself is unchanged.

import {
  DEFAULT_MAP_ID,
  TUNING,
  decode,
  encode,
  sanitizeName,
  type ClientMessage,
  type ServerMessage,
} from '@rivals/shared';
import { Room, type RoomSink } from '../../../server/src/room';
import type { Transport } from './transport';
import { connectRealtime, type RealtimeConnection, type RealtimeMember, type RealtimeMessage } from './realtime.js';

const EVENT = 'wr';

export interface RoomOptions {
  code: string;
  name: string;
  pid: string; // stable player id from localStorage (D1 membership + ticket)
  session: string; // this tab's id inside the room
  host: boolean;
}

interface Frame {
  k: 'c' | 's';
  s?: string;
  to?: string | null;
  n?: string;
  d: string;
}

/** Shared plumbing: callbacks, open/close, and the realtime connection. */
abstract class BaseRoom implements Transport {
  protected conn: RealtimeConnection | null = null;
  protected opened = false;
  protected messageCb: ((data: string) => void) | null = null;
  protected openCb: (() => void) | null = null;
  protected closeCb: (() => void) | null = null;

  constructor(protected readonly opts: RoomOptions) {}

  get isOpen(): boolean {
    return this.opened;
  }

  onMessage(cb: (data: string) => void): void {
    this.messageCb = cb;
  }

  onOpen(cb: () => void): void {
    this.openCb = cb;
  }

  onClose(cb: () => void): void {
    this.closeCb = cb;
  }

  /** Connect to the room's realtime channel and publish this tab's presence. */
  protected connectRealtime(onPresence: (members: RealtimeMember[]) => void): void {
    if (this.conn) return;
    this.conn = connectRealtime({
      room: 'match:' + this.opts.code,
      ticketUrl: `/api/rooms/${this.opts.code}/ticket`,
      headers: { 'x-player-id': this.opts.pid },
      onStatus: (status) => {
        if (status === 'connected') {
          this.conn?.presence({ s: this.opts.session, n: this.opts.name });
          this.onConnected();
        }
        if (status === 'unauthorized') this.fail();
      },
      onMessage: (message) => this.onRealtimeMessage(message, onPresence),
    });
  }

  /** Realtime is up; the base opens the transport the first time only. */
  protected onConnected(): void {
    if (this.opened) return;
    this.opened = true;
    this.openCb?.();
  }

  protected abstract onRealtimeMessage(
    message: RealtimeMessage,
    onPresence: (members: RealtimeMember[]) => void,
  ): void;

  /** Fatal room error (not a member / closed): tell the caller once. */
  protected fail(): void {
    if (!this.opened) this.opened = false;
    this.conn?.close();
    this.conn = null;
    this.closeCb?.();
  }

  protected read(frame: unknown): Frame | null {
    if (!frame || typeof frame !== 'object') return null;
    const f = frame as Partial<Frame>;
    if (f.k !== 's' && f.k !== 'c') return null;
    if (typeof f.d !== 'string') return null;
    return f as Frame;
  }

  protected sendFrame(frame: Frame): void {
    this.conn?.broadcast(EVENT, frame);
  }

  close(): void {
    this.conn?.close();
    this.conn = null;
    this.opened = false;
    this.closeCb?.();
  }
}

/** A normal player: sends input to the host and reads its messages. */
export class PeerRoom extends BaseRoom {
  constructor(opts: RoomOptions) {
    super(opts);
    this.connectRealtime(() => {});
  }

  send(data: string): void {
    this.sendFrame({ k: 'c', s: this.opts.session, n: this.opts.name, d: data });
  }

  protected onRealtimeMessage(message: RealtimeMessage): void {
    if (message.type !== 'broadcast' || message.event !== EVENT) return;
    const frame = this.read(message.data);
    if (!frame || frame.k !== 's') return;
    if (frame.to && frame.to !== this.opts.session) return;
    this.messageCb?.(frame.d);
  }
}

/**
 * The room creator: owns the authoritative Room in this browser tab and relays
 * its messages over the realtime room. It is also a player, so it feeds its own
 * protocol traffic straight into the room without a network round trip.
 */
export class HostRoom extends BaseRoom implements RoomSink {
  private room: Room | null = null;
  private readonly idBySession = new Map<string, number>();
  private readonly sessionById = new Map<number, string>();
  private readonly known = new Set<string>();
  private nextId = 1;

  constructor(opts: RoomOptions) {
    super(opts);
  }

  /** Build the arena, open for play, then attach the realtime channel. */
  async start(): Promise<void> {
    const room = await Room.create(this.opts.code, DEFAULT_MAP_ID, () => performance.now());
    room.setSink(this);
    room.start();
    this.room = room;
    this.opened = true;
    this.openCb?.();
    this.connectRealtime((members) => this.onPresence(members));
  }

  send(data: string): void {
    this.ingest(this.opts.session, this.opts.name, data);
  }

  // ---- RoomSink: everything the room sends leaves through here ----

  broadcast(data: string): void {
    this.messageCb?.(data);
    this.sendFrame({ k: 's', to: null, d: data });
  }

  sendTo(id: number, data: string): void {
    const session = this.sessionById.get(id);
    if (!session) return;
    if (session === this.opts.session) {
      this.messageCb?.(data);
      return;
    }
    this.sendFrame({ k: 's', to: session, d: data });
  }

  private push(session: string, msg: ServerMessage): void {
    const data = encode(msg);
    if (session === this.opts.session) this.messageCb?.(data);
    else this.sendFrame({ k: 's', to: session, d: data });
  }

  // ---- client traffic ----

  private ingest(session: string, name: string, data: string): void {
    const room = this.room;
    if (!room) return;

    let msg: ClientMessage;
    try {
      msg = decode<ClientMessage>(data);
    } catch {
      return;
    }

    const existing = this.idBySession.get(session);
    if (existing === undefined) {
      // The first message from a session must be `hello` (same rule as server).
      if (msg.t !== 'hello') return;
      if (room.isFull) return;
      const id = this.nextId++;
      const socket = {
        send: (frame: string) => this.sendTo(id, frame),
        close: () => this.drop(session),
      };
      const player = room.addPlayer(socket as never, id, sanitizeName(msg.name));
      if (!player) return;
      this.idBySession.set(session, id);
      this.sessionById.set(id, session);
      this.push(session, {
        t: 'joined',
        playerId: id,
        roomId: room.id,
        mapId: room.mapId,
        serverTime: performance.now(),
        youAreReady: room.playerCount >= TUNING.world.warmupMinPlayers,
      });
      room.sendRosterTo(id);
      return;
    }

    switch (msg.t) {
      case 'input':
        room.ingestInput(existing, msg);
        break;
      case 'shoot':
        room.ingestShoot(existing, msg);
        break;
      case 'ping':
        room.ingestPing(existing, msg);
        break;
    }
  }

  protected onRealtimeMessage(
    message: RealtimeMessage,
    onPresence: (members: RealtimeMember[]) => void,
  ): void {
    if (message.type === 'presence') {
      onPresence(message.members ?? []);
      return;
    }
    if (message.type !== 'broadcast' || message.event !== EVENT) return;
    const frame = this.read(message.data);
    if (!frame || frame.k !== 'c' || !frame.s) return;
    this.ingest(frame.s, frame.n || 'Player', frame.d);
  }

  /** Drop a player whose tab left the room (presence says it is gone). */
  private onPresence(members: RealtimeMember[]): void {
    const seen = new Set<string>();
    for (const member of members) {
      const session = (member.data as { s?: string } | undefined)?.s;
      if (!session || session === this.opts.session) continue;
      seen.add(session);
      this.known.add(session);
    }
    for (const session of [...this.idBySession.keys()]) {
      if (session === this.opts.session) continue;
      if (this.known.has(session) && !seen.has(session)) this.drop(session);
    }
  }

  private drop(session: string): void {
    const id = this.idBySession.get(session);
    this.idBySession.delete(session);
    this.known.delete(session);
    if (id === undefined) return;
    this.sessionById.delete(id);
    this.room?.removePlayer(id);
    if (this.room?.playerCount === 0) this.room.destroy();
  }

  close(): void {
    this.room?.destroy();
    this.room = null;
    super.close();
  }
}

/** Read the room code the hub put in the URL (?room=ABC123). */
export function roomCodeFromUrl(): string {
  return (new URLSearchParams(location.search).get('room') || '').toUpperCase();
}

/** Our player id, shared with every other GameCenter game page. */
export function playerId(): string {
  const KEY = 'gc_pid';
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
  }
  return id;
}

/** True when this tab created the room, so it must run the authoritative room. */
export async function isRoomHost(code: string, pid: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/rooms/${code}`, { cache: 'no-store' });
    if (!response.ok) return false;
    const body = (await response.json()) as { result?: { host_id?: string } };
    return body.result?.host_id === pid;
  } catch {
    return false;
  }
}

/** Join the room in D1 first: the realtime ticket checks membership. */
export async function joinRoom(code: string, name: string, pid: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-player-id': pid },
      body: JSON.stringify({ name }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

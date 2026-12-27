import { Client, type Room, type SeatReservation } from "colyseus.js";
import {
  MSG_FIRE_EVENT,
  MSG_ORDER_ACK,
  MSG_SIM_EVENT,
  MSG_MATCH_STATS,
  MAPS_FROM_ROOM,
  createLogger,
  type FireEventMessage,
  type OrderAckMessage,
  type SimEventMessage,
  type MatchStatsMessage,
} from "@space-arena/shared";
import { wsServerUrl } from "../core/serverConfig.js";

const log = createLogger("NetClient");

export interface ArenaJoinOptions {
  gamemode: string;
  arena?: string;
  /** {@link MAPS_FROM_ROOM}: set by {@link NetClient.reserve}, never by a caller. */
  maps?: number;
  shipId?: string;
  /**
   * Saved fitting id (`/api/fittings`) to spawn with. `ArenaRoom.resolveFitting`
   * (server/src/rooms/ArenaRoom.ts) loads it — ship + hardpointMap — when the
   * joining user owns it; falls back to `shipId`'s `defaultFitting` otherwise.
   * Additive client-side option: the server has accepted this since Phase 3
   * (see `ArenaRoom.test.ts`), the client just didn't send it yet (Hangar 4.5).
   */
  fittingId?: string;
  /**
   * Paint to fly in (`cosmetic.*`). Omitted ⇒ the server uses the account's
   * saved selection for the spawned hull. The room validates ownership and
   * target and quietly flies the base skin on anything else, so this is a
   * request, never an instruction.
   */
  cosmeticId?: string;
  /** Access token for authenticated join; omitted for DEV_ALLOW_ANON solo testing. */
  token?: string;
}

/**
 * What the link to the room is doing.
 *
 *  - `connected`: joined, or back after a drop.
 *  - `reconnecting`: the socket died; the server is still holding our seat.
 *  - `closed`: over for good. The room ended normally, refused us, or could not
 *    be reached again inside the reconnection window.
 */
export type ConnectionState = "connected" | "reconnecting" | "closed";

/** WebSocket close codes that mean "somebody decided this", not "the link broke". */
const CLOSE_CONSENTED = 4000;
/** `ArenaRoom`'s order-spam kick. The seat is gone, so there is nothing to rejoin. */
const CLOSE_RATE_LIMIT_KICK = 4290;
/** Colyseus matchmaking error: the room itself no longer exists. */
const ROOM_GONE = 4212;

/** Waits between reconnection attempts; the last one repeats until the window closes. */
const RECONNECT_BACKOFF_MS = [250, 1000, 2000, 4000] as const;
/** Just inside the server's own 30 s hold (`ArenaRoom` RECONNECT_WINDOW_S). */
const RECONNECT_WINDOW_MS = 28_000;

/** A seat in a room, and the map that room plays on where it says so. */
export interface ReservedSeat {
  reservation: SeatReservation;
  arenaId: string | undefined;
}

/** Thin Colyseus lifecycle wrapper; state decoding belongs to NetGameSession. */
export class NetClient {
  room: Room | null = null;
  connected = false;
  onOrderAck: ((message: OrderAckMessage) => void) | null = null;
  onFireEvent: ((message: FireEventMessage) => void) | null = null;
  onSimEvent: ((message: SimEventMessage) => void) | null = null;
  onMatchStats: ((message: MatchStatsMessage) => void) | null = null;
  /** Raw room state, on every patch — of the original room and of any rejoined one. */
  onState: ((state: unknown) => void) | null = null;
  onConnection: ((state: ConnectionState) => void) | null = null;
  /** Asked when the link breaks. False once the match is over: there is nothing to go back to. */
  shouldReconnect: () => boolean = () => true;

  /**
   * Whether anything sent now can still get out. Narrower than {@link connected}:
   * a socket that has started closing only says so through `onLeave` once the
   * close completes, and a send in between is lost and logged as an error.
   */
  get canSend(): boolean {
    return this.connected && this.room?.connection?.isOpen !== false;
  }

  private client: Client | null = null;
  private disposed = false;

  /**
   * Find a room and hold a seat in it, without going in yet: the first half of
   * `joinOrCreate`, stopped where the room's map is known and nothing is built.
   */
  static async reserve(options: ArenaJoinOptions, url = wsServerUrl()): Promise<ReservedSeat> {
    const { data } = await new Client(url).http.post<SeatReservation & { error?: string }>("matchmake/joinOrCreate/arena", {
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ ...options, maps: MAPS_FROM_ROOM }),
    });
    if (data.error) throw new Error(data.error);
    const arenaId = (data.room as { metadata?: { arenaId?: unknown } } | undefined)?.metadata?.arenaId;
    return { reservation: data, arenaId: typeof arenaId === "string" ? arenaId : undefined };
  }

  async connect(options: ArenaJoinOptions, url = wsServerUrl(), reservation?: SeatReservation): Promise<Room> {
    const client = new Client(url);
    this.client = client;
    const room = reservation
      ? await client.consumeSeatReservation(reservation)
      : await client.joinOrCreate("arena", options);
    this.adopt(room);
    return room;
  }

  /** Wire a freshly joined (or rejoined) room up to this client's callbacks. */
  private adopt(room: Room): void {
    this.room = room;
    this.connected = true;
    room.onMessage(MSG_ORDER_ACK, (m: OrderAckMessage) => this.onOrderAck?.(m));
    room.onMessage(MSG_FIRE_EVENT, (m: FireEventMessage) => this.onFireEvent?.(m));
    room.onMessage(MSG_SIM_EVENT, (m: SimEventMessage) => this.onSimEvent?.(m));
    room.onMessage(MSG_MATCH_STATS, (m: MatchStatsMessage) => this.onMatchStats?.(m));
    room.onStateChange((state: unknown) => this.onState?.(state));
    room.onLeave((code) => this.handleLeave(room, code));
    this.onConnection?.("connected");
  }

  private handleLeave(room: Room, code: number): void {
    if (this.disposed || this.room !== room) return;
    this.connected = false;
    const token = room.reconnectionToken;
    const decided = code === CLOSE_CONSENTED || code === CLOSE_RATE_LIMIT_KICK;
    if (decided || !token || !this.shouldReconnect()) {
      log.info("room closed", { code });
      this.onConnection?.("closed");
      return;
    }
    log.warn("connection lost — trying to rejoin", { code });
    this.onConnection?.("reconnecting");
    void this.reconnect(token);
  }

  /**
   * Take the held seat back. Every failure except "that room is gone" is worth
   * another try: a browser can notice a dead link before the server does, and
   * until the server has, it answers that the token is not (yet) valid.
   */
  private async reconnect(token: string): Promise<void> {
    const deadline = Date.now() + RECONNECT_WINDOW_MS;
    for (let attempt = 0; Date.now() < deadline; attempt++) {
      await delay(RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)]!);
      if (this.disposed || !this.client) return;
      try {
        const room = await this.client.reconnect(token);
        if (this.disposed) {
          // The player gave up while this attempt was in the air: hand the seat back.
          void room.leave(true).catch(() => {});
          return;
        }
        log.info("rejoined the match", { attempt: attempt + 1 });
        this.adopt(room);
        return;
      } catch (err) {
        log.debug("rejoin attempt failed", err);
        if ((err as { code?: number } | null)?.code === ROOM_GONE) break;
      }
    }
    if (this.disposed) return;
    log.warn("could not rejoin the match");
    this.onConnection?.("closed");
  }

  /**
   * Leave the room and make sure nothing this client owns can be called again.
   *
   * Order matters. The listeners come off FIRST: `leave()` is asynchronous, and
   * a patch or a message that lands in the window before the socket actually
   * closes would otherwise decode into a session the app has already thrown
   * away (schema callbacks included — `removeAllListeners` clears the decoder's
   * too). The local callbacks are nulled for the same reason, and because they
   * hold the dead session alive through this object.
   *
   * The leave is always CONSENTED: a user-initiated quit must not leave the
   * server holding a reconnection window with a ghost ship in the arena
   * (`ArenaRoom.onLeave` → `removePlayer`). The room itself keeps running for
   * everyone else. A room that has already closed (every finished match) is not
   * told anything: there is no socket left to say it on. Idempotent, and never
   * throws into a teardown sequence.
   */
  dispose(): void {
    const room = this.room;
    const canSend = this.canSend;
    this.disposed = true;
    this.room = null;
    this.client = null;
    this.connected = false;
    this.onOrderAck = null;
    this.onFireEvent = null;
    this.onSimEvent = null;
    this.onMatchStats = null;
    this.onState = null;
    this.onConnection = null;
    if (room) {
      try {
        room.removeAllListeners();
        if (canSend) void room.leave(true).catch((err: unknown) => log.warn("room.leave failed", err));
      } catch (err) {
        log.warn("room teardown failed", err);
      }
    }
    log.debug("disposed");
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

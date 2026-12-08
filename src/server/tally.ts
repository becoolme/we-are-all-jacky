import { DurableObject } from "cloudflare:workers";

/** The running total as stored in D1 (`total`, one row). `ver` only ever grows. */
export interface TotalRow {
  n: number;
  ver: number;
}

/**
 * One global Durable Object that holds the live total in memory and fans it out
 * to every open page over hibernatable WebSockets. D1 stays the source of truth:
 * on wake the total is reloaded from its single row, and every update carries the
 * absolute count plus a version, so repeats and reordering are harmless.
 */
export class Tally extends DurableObject<Env> {
  private cur: TotalRow = { n: 0, ver: 0 };
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      const row = await this.env.DB.prepare("SELECT n, ver FROM total WHERE id = 1").first<TotalRow>();
      if (row) this.cur = row;
    });
  }

  /** JSON snapshot: {t: total, v: version}. */
  snapshot(): string {
    return JSON.stringify({ t: this.cur.n, v: this.cur.ver });
  }

  /** Apply an absolute total read from D1 in the same transaction as the write. */
  apply(row: TotalRow): string {
    if (row.ver > this.cur.ver) {
      this.cur = { n: row.n, ver: row.ver };
      this.scheduleFlush();
    }
    return this.snapshot();
  }

  /** Coalesce bursts of votes into at most ~4 broadcasts per second. */
  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const msg = this.snapshot();
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(msg);
        } catch {
          // socket already gone
        }
      }
    }, 250);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.send(this.snapshot());
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage() {
    // Clients only send "ping", which the auto-response handles.
  }

  webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code);
    } catch {
      // already closed
    }
  }
}

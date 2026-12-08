import { Tally, type TotalRow } from "./server/tally";

export { Tally };

const VOTER_COOKIE = "jv";
const VOTED_COOKIE = "jv_voted"; // readable by the page, only drives the button state
const MAX_VOTES_PER_IP = 20;
const STATS_TTL = 5; // seconds; the live socket covers the rest

function tally(env: Env) {
  return env.TALLY.get(env.TALLY.idFromName("global"));
}

function json(body: string | object, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { ...init, headers });
}

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("Cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const YEAR = 60 * 60 * 24 * 365;
function cookies(voterId: string, secure: boolean) {
  const s = secure ? "; Secure" : "";
  return [
    `${VOTER_COOKIE}=${voterId}; Path=/; Max-Age=${YEAR}; HttpOnly; SameSite=Lax${s}`,
    `${VOTED_COOKIE}=1; Path=/; Max-Age=${YEAR}; SameSite=Lax${s}`,
  ];
}

/**
 * The unit we rate-limit on. IPv4 as is; IPv6 reduced to its /64, since one
 * household usually gets a whole /64 and can rotate addresses inside it.
 */
function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":") + "::/64";
}

async function ipHash(ip: string, salt: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return [...new Uint8Array(sig).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function country(request: Request): string {
  const cc = (request.cf?.country as string | undefined)?.toUpperCase() ?? "";
  // XX = unknown, T1 = Tor; keep only real ISO codes.
  return /^[A-Z]{2}$/.test(cc) && cc !== "XX" && cc !== "T1" ? cc : "ZZ";
}

function sameOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  return origin !== null && origin === new URL(request.url).origin;
}

async function stats(request: Request, env: Env, ctx: ExecutionContext) {
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(new URL("/api/stats", request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = json(await tally(env).snapshot(), {
    headers: { "Cache-Control": `public, max-age=${STATS_TTL}, stale-while-revalidate=30` },
  });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function vote(request: Request, env: Env) {
  if (!sameOrigin(request)) return json({ error: "bad_origin" }, { status: 403 });
  const secure = new URL(request.url).protocol === "https:";
  let voterId = readCookie(request, VOTER_COOKIE);
  if (!voterId || !/^[0-9a-f-]{36}$/.test(voterId)) voterId = crypto.randomUUID();

  const cc = country(request);
  const ip = request.headers.get("CF-Connecting-IP") ?? "0.0.0.0";
  // Only a keyed one-way hash is stored; the raw address never touches D1 or logs.
  const hash = await ipHash(ipKey(ip), env.IP_SALT ?? "unset");

  // Insert (unless this voter already voted or the IP hit its limit) and read the
  // new total in the same transaction.
  const [ins, cnt] = await env.DB.batch<{ country: string } & TotalRow>([
    env.DB.prepare(
      `INSERT INTO votes (voter_id, country, ip_hash)
       SELECT ?1, ?2, ?3
       WHERE (SELECT COUNT(*) FROM votes WHERE ip_hash = ?3) < ?4
       ON CONFLICT(voter_id) DO NOTHING
       RETURNING country`,
    ).bind(voterId, cc, hash, MAX_VOTES_PER_IP),
    env.DB.prepare("SELECT n, ver FROM total WHERE id = 1"),
  ]);

  const headers = new Headers();
  if (ins.results.length === 0) {
    const existing = await env.DB.prepare("SELECT 1 FROM votes WHERE voter_id = ?1").bind(voterId).first();
    if (!existing) return json({ error: "limit" }, { status: 429 });
    for (const c of cookies(voterId, secure)) headers.append("Set-Cookie", c);
    return json(`{"voted":true,"stats":${await tally(env).snapshot()}}`, { headers });
  }

  const row = cnt.results[0];
  const snap = row ? await tally(env).apply(row) : await tally(env).snapshot();
  for (const c of cookies(voterId, secure)) headers.append("Set-Cookie", c);
  return json(`{"voted":true,"stats":${snap}}`, { headers });
}

/** Withdraw: delete this browser's vote (if any) and forget its cookies. */
async function unvote(request: Request, env: Env) {
  if (!sameOrigin(request)) return json({ error: "bad_origin" }, { status: 403 });
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const headers = new Headers();
  for (const name of [VOTER_COOKIE, VOTED_COOKIE]) {
    headers.append("Set-Cookie", `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`);
  }
  const voterId = readCookie(request, VOTER_COOKIE);
  if (!voterId) return json(`{"voted":false,"stats":${await tally(env).snapshot()}}`, { headers });

  // The delete trigger adjusts the total; read the absolute value back in the same batch.
  const [del, cnt] = await env.DB.batch<TotalRow>([
    env.DB.prepare("DELETE FROM votes WHERE voter_id = ?1 RETURNING 1").bind(voterId),
    env.DB.prepare("SELECT n, ver FROM total WHERE id = 1"),
  ]);
  const row = del.results.length ? cnt.results[0] : undefined;
  const snap = row ? await tally(env).apply(row) : await tally(env).snapshot();
  return json(`{"voted":false,"stats":${snap}}`, { headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        switch (url.pathname) {
          case "/api/stats":
            if (request.method === "GET") return stats(request, env, ctx);
            break;
          case "/api/vote":
            if (request.method === "POST") return await vote(request, env);
            if (request.method === "DELETE") return await unvote(request, env);
            break;
          case "/api/live":
            if (request.headers.get("Upgrade") === "websocket") return tally(env).fetch(request);
            return json({ error: "upgrade_required" }, { status: 426 });
        }
        return json({ error: "not_found" }, { status: 404 });
      } catch (err) {
        console.error(err);
        return json({ error: "server_error" }, { status: 500 });
      }
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

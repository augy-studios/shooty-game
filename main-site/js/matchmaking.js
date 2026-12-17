// Online matches: find other players who are searching too, through this
// app's POST /api/match, then hand over to the app's own peer to peer pairing.
//
// The server keeps one queue for every uwugames app (uwugames_matchmaking in
// the shared database; see migrations/*_uwugames_matchmaking.sql). A search
// polls about every two seconds. Players are matched with others who picked
// the same mini-game (`game`, a game id: each game has its own queue) and
// the same match size, by skill first (a percentile from each player's own
// ranked leaderboard history, worked out on the server), widening until,
// after 30 seconds, anyone matches. The longest waiting player hosts, with
// their code and their options; everyone else joins that code.
//
// Usage:
//   const search = new MatchSearch({ clientKey, game, size, code, name, settings });
//   search.addEventListener("status", ({ detail }) => ...);  // searching
//   search.addEventListener("matched", ({ detail }) => ...); // { role, code, size, players, settings, matchId }
//   search.addEventListener("error", ({ detail }) => ...);   // { message }
//   search.start();  ...  search.cancel();
//
// `code` is the pairing code this device would host under if it ends up the
// host: a fresh generateCode() from the app's pairing module.

export const MATCH_ENDPOINT = "/api/match";
const POLL_MS = 2000;
const FETCH_TIMEOUT_MS = 8000;
// Polls in a row that fail before the search gives up.
const MAX_FAILURES = 4;

export const MATCH_UNAVAILABLE = "Online matches are not available right now. Hosting with a code still works.";

export class MatchSearch extends EventTarget {
  constructor({ clientKey, game, size = 2, code, name = "", settings = {}, endpoint = MATCH_ENDPOINT }) {
    super();
    this.clientKey = clientKey;
    this.game = game;
    this.size = size;
    this.code = code;
    this.name = name;
    this.settings = settings;
    this.endpoint = endpoint;
    this.ticket = null;
    this.timer = null;
    this.active = false;
    this.failures = 0;
    this.onPageHide = () => this.cancel();
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.ticket = null;
    this.failures = 0;
    window.addEventListener("pagehide", this.onPageHide);
    this.emit("status", { status: "searching", waitedMs: 0, searching: 0 });
    this.poll();
  }

  // Leaving the queue. Sent with keepalive so it still goes out as the page
  // closes; if it never arrives, the ticket lapses on its own in seconds.
  cancel() {
    if (!this.active) return;
    this.stop();
    if (!this.ticket) return;
    const ticket = this.ticket;
    this.ticket = null;
    fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel", client_key: this.clientKey, ticket, game: this.game }),
      keepalive: true,
    }).catch(() => {});
  }

  stop() {
    this.active = false;
    clearTimeout(this.timer);
    window.removeEventListener("pagehide", this.onPageHide);
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async poll() {
    if (!this.active) return;
    let reply = null;
    const controller = new AbortController();
    const abort = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "poll",
          client_key: this.clientKey,
          ticket: this.ticket,
          game: this.game,
          size: this.size,
          code: this.code,
          name: this.name,
          settings: this.settings,
        }),
        signal: controller.signal,
      });
      if (res.ok) reply = await res.json();
      else if (res.status === 429) reply = { status: "slow" };
    } catch {
      // Counted below.
    } finally {
      clearTimeout(abort);
    }
    if (!this.active) return;

    if (!reply || typeof reply.status !== "string") {
      this.failures += 1;
      if (this.failures >= MAX_FAILURES) {
        this.stop();
        this.emit("error", { message: MATCH_UNAVAILABLE });
        return;
      }
    } else {
      this.failures = 0;
      if (reply.status === "expired") {
        this.ticket = null; // lapsed: search again from the start
      } else if (reply.status === "waiting") {
        this.ticket = typeof reply.ticket === "string" ? reply.ticket : null;
        this.emit("status", {
          status: "searching",
          waitedMs: Math.max(0, Number(reply.waited_ms) || 0),
          searching: Math.max(0, Math.floor(Number(reply.searching) || 0)),
        });
      } else if (reply.status === "matched") {
        this.stop();
        this.ticket = null;
        this.emit("matched", cleanMatch(reply));
        return;
      }
    }
    this.timer = setTimeout(() => this.poll(), POLL_MS);
  }
}

// The server's answer, checked before the app acts on it.
function cleanMatch(reply) {
  const players = Array.isArray(reply.players)
    ? reply.players.slice(0, 16).map((p) => ({ name: String(p?.name ?? "").slice(0, 40), host: p?.host === true }))
    : [];
  const settings = reply.settings && typeof reply.settings === "object" && !Array.isArray(reply.settings) ? reply.settings : {};
  return {
    matchId: String(reply.match_id ?? ""),
    role: reply.role === "host" ? "host" : "guest",
    code: String(reply.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12),
    size: Math.max(2, Math.min(16, Math.floor(Number(reply.size) || 2))),
    players,
    settings,
  };
}

// "0:07" from milliseconds, for "Searching… 0:07".
export function formatWait(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/* ---- reopening a match after a reload ---- */

// An online match is remembered for the tab (sessionStorage) so that a reload
// reopens it as an ordinary party: the host hosts the same code again and the
// guests join it again. One key; cleared when the player leaves, cancels or
// the party ends, and ignored once it is older than this.
export const RESUME_MAX_AGE_MS = 15 * 60 * 1000;

// What was stored, checked, or null when it is missing, malformed or stale.
// `games` is the list of valid game ids.
export function parseResume(raw, games, now = Date.now()) {
  let v = null;
  try {
    v = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const at = Number(v.at);
  if (!Number.isFinite(at) || now - at > RESUME_MAX_AGE_MS || at - now > 60000) return null;
  if (v.role !== "host" && v.role !== "guest") return null;
  const code = typeof v.code === "string" ? v.code.toUpperCase() : "";
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return null;
  if (typeof v.game !== "string" || !games.includes(v.game)) return null;
  const size = Number(v.size);
  if (!Number.isInteger(size) || size < 2 || size > 16) return null;
  const players = Array.isArray(v.players)
    ? v.players.slice(0, 16).map((p) => ({ name: String(p?.name ?? "").slice(0, 40), host: p?.host === true }))
    : [];
  const settings = {};
  if (v.settings && typeof v.settings === "object" && !Array.isArray(v.settings)) {
    for (const [k, x] of Object.entries(v.settings).slice(0, 8)) {
      if (/^[A-Za-z0-9_]{1,24}$/.test(k) && (typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)))) {
        settings[k] = typeof x === "string" ? x.slice(0, 40) : x;
      }
    }
  }
  return { role: v.role, code, game: v.game, size, players, settings, at };
}

export function serialiseResume({ role, code, game, size, players, settings }, now = Date.now()) {
  return JSON.stringify({ role, code, game, size, players, settings, at: now });
}

/* ---- reopening a hosted game after a reload ---- */

// A host that reloads saves its code for this long, in this tab only.
export const RELOAD_MAX_AGE_MS = 15 * 60 * 1000;

export function packReload(code, now = Date.now()) {
  return JSON.stringify({ code, at: now });
}

// The saved code, or null when missing, malformed or stale.
export function readReload(text, isValidCode, now = Date.now()) {
  let v;
  try {
    v = JSON.parse(text ?? "null");
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || typeof v.code !== "string" || !isValidCode(v.code)) return null;
  if (!Number.isFinite(v.at) || now - v.at > RELOAD_MAX_AGE_MS || v.at > now + 60000) return null;
  return v.code;
}

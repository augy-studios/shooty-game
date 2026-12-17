#!/usr/bin/env node
// api/match.js and api/_lib/skill.js without Supabase: fetch is stubbed, so
// nothing leaves this machine. Checks game (allowlist, queue app, cancel), size, code, ticket and settings
// validation, what reaches the queue, and that a missing skill function
// leaves a search unrated.
//
// Run: node scripts/test-match.mjs

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.SUPABASE_URL = "https://stub.invalid";
process.env.SUPABASE_SERVICE_KEY = "stub";
const API = join(dirname(fileURLToPath(import.meta.url)), "..", "main-site", "api");
const { default: handler } = await import(pathToFileURL(join(API, "match.js")).href);

let skillReply = { ok: true, body: 0.75 };
let rpcs = [];
globalThis.fetch = async (url, init) => {
  const name = String(url).split("/rpc/")[1];
  const args = JSON.parse(init.body);
  rpcs.push({ name, args });
  if (name === "uwushooty_match_skill") {
    const text = skillReply.ok ? JSON.stringify(skillReply.body) : "nope";
    return { ok: skillReply.ok, status: skillReply.ok ? 200 : 404, text: async () => text };
  }
  return { ok: true, status: 200, text: async () => JSON.stringify({ status: "waiting", ticket: "t" }) };
};

async function call(body, method = "POST") {
  let status = 0;
  let json = null;
  const res = {
    headersSent: false,
    setHeader() {},
    status(n) { status = n; return this; },
    json(v) { json = v; this.headersSent = true; },
  };
  await handler({ method, body, headers: {}, socket: {} }, res);
  return { status, json };
}

let failed = 0;
function check(label, ok) {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failed++;
}

const KEY = "abcdefghijklmnopqrstuv";
const base = { action: "poll", client_key: KEY, game: "darts", size: 2, code: "BCDFGH", name: "Ann", settings: { game: "Darts" } };

check("GET is 405", (await call(base, "GET")).status === 405);
check("bad client key is 400", (await call({ ...base, client_key: "x" })).status === 400);
check("size 1 is 400", (await call({ ...base, size: 1 })).json?.error === "bad_size");
check("size 11 is 400", (await call({ ...base, size: 11 })).json?.error === "bad_size");
check("size 2.5 is 400", (await call({ ...base, size: 2.5 })).json?.error === "bad_size");
check("missing game is 400", (await call({ ...base, game: undefined })).json?.error === "bad_game");
check("unknown game is 400", (await call({ ...base, game: "chess" })).json?.error === "bad_game");
check("game of the wrong type is 400", (await call({ ...base, game: ["darts"] })).json?.error === "bad_game");
check("inherited names are not games", (await call({ ...base, game: "constructor" })).json?.error === "bad_game");
check("cancel without a game is 400", (await call({ action: "cancel", client_key: KEY, ticket: "123e4567-e89b-12d3-a456-426614174000" })).json?.error === "bad_game");
check("cancel with an unknown game is 400", (await call({ action: "cancel", client_key: KEY, game: "chess", ticket: "123e4567-e89b-12d3-a456-426614174000" })).json?.error === "bad_game");
for (const game of ["archery", "darts", "hoops", "kicks", "bowling"]) {
  rpcs = [];
  const r = await call({ ...base, game });
  const app = rpcs.find((x) => x.name === "uwugames_match_poll")?.args.p_app;
  check(`${game} queues under shooty-${game}`, r.status === 200 && app === `shooty-${game}` && /^[a-z0-9-]{2,32}$/.test(app));
}
check("bad code is 400", (await call({ ...base, code: "a b" })).json?.error === "bad_code");
check("bad ticket is 400", (await call({ ...base, ticket: "nope" })).json?.error === "bad_ticket");
check("bad action is 400", (await call({ ...base, action: "x" })).json?.error === "bad_action");

rpcs = [];
const ok = await call({ ...base, size: 10, code: "bcdfgh", name: " <b>Ann</b>  ", settings: { game: "Darts", "bad key": 1, n: 3, f: true, o: {}, long: "x".repeat(99) } });
const poll = rpcs.find((r) => r.name === "uwugames_match_poll")?.args;
check("size 10 is accepted", ok.status === 200);
check("queue gets app, upper case code, skill", poll?.p_app === "shooty-darts" && poll.p_code === "BCDFGH" && poll.p_skill === 0.75 && poll.p_size === 10);
check("name is cleaned", poll?.p_name === "bAnn/b");
check("settings are cleaned", JSON.stringify(Object.keys(poll?.p_settings ?? {})) === JSON.stringify(["game", "n", "f", "long"]) && poll.p_settings.long.length === 40);

rpcs = [];
await call({ ...base, ticket: "123e4567-e89b-12d3-a456-426614174000" });
check("a poll with a ticket does not work out skill again", !rpcs.some((r) => r.name === "uwushooty_match_skill"));

skillReply = { ok: false };
rpcs = [];
const unrated = await call(base);
check("skill function missing: searches unrated", unrated.status === 200 && rpcs.find((r) => r.name === "uwugames_match_poll")?.args.p_skill === null);

skillReply = { ok: true, body: null };
rpcs = [];
await call(base);
check("no history: unrated", rpcs.find((r) => r.name === "uwugames_match_poll")?.args.p_skill === null);

rpcs = [];
const cancelled = await call({ action: "cancel", client_key: KEY, game: "bowling", ticket: "123e4567-e89b-12d3-a456-426614174000" });
check("cancel", cancelled.json?.status === "cancelled" && rpcs[0]?.name === "uwugames_match_cancel");
check("cancel uses the same app as the poll", rpcs[0]?.args.p_app === "shooty-bowling");

// Reopening a match after a reload (js/matchmaking.js).
const { parseResume, serialiseResume, RESUME_MAX_AGE_MS } = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "main-site", "js", "matchmaking.js")).href);
const GAMES = ["archery", "darts", "hoops", "kicks", "bowling"];
const t0 = 1_000_000_000_000;
const stored = serialiseResume({ role: "host", code: "BCDFGH", game: "bowling", size: 4, players: [{ name: "Ann", host: true }], settings: { game: "Bowling", n: 3 } }, t0);
const back = parseResume(stored, GAMES, t0 + 60000);
check("resume keeps role, code, game, size and players", back?.role === "host" && back.code === "BCDFGH" && back.game === "bowling" && back.size === 4 && back.players[0].name === "Ann" && back.settings.n === 3);
check("resume is dropped after 15 minutes", parseResume(stored, GAMES, t0 + RESUME_MAX_AGE_MS + 1) === null && parseResume(stored, GAMES, t0 + RESUME_MAX_AGE_MS) !== null);
check("resume with an unknown game is dropped", parseResume(stored.replace("bowling", "chess"), GAMES, t0) === null);
check("resume with a bad code, role or size is dropped", ["BC DFGH", "x"].every((c) => parseResume(stored.replace("BCDFGH", c), GAMES, t0) === null) && parseResume(stored.replace('"host"', '"boss"'), GAMES, t0) === null && parseResume(stored.replace('"size":4', '"size":1'), GAMES, t0) === null);
check("resume from the future or not JSON is dropped", parseResume(stored, GAMES, t0 - 3_600_000) === null && parseResume("{nope", GAMES, t0) === null && parseResume(null, GAMES, t0) === null);

if (failed) {
  console.error(`match test failed: ${failed}`);
  process.exit(1);
}
console.log("match ok: games, sizes 2 to 10, codes, tickets, settings and names checked; skill falls back to unrated.");

// A hosted game's reload record.
{
  const { packReload, readReload, RELOAD_MAX_AGE_MS } = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "main-site", "js", "matchmaking.js")).href);
  const okCode = (c) => /^[A-Z0-9]{6}$/.test(c);
  const t0 = 1_000_000;
  if (readReload(packReload("ABC123", t0), okCode, t0 + 1000) !== "ABC123") throw new Error("fresh reload record not read");
  if (readReload(packReload("ABC123", t0), okCode, t0 + RELOAD_MAX_AGE_MS + 1) !== null) throw new Error("stale reload record read");
  if (readReload("{", okCode, t0) !== null || readReload(packReload("no", t0), okCode, t0) !== null || readReload(null, okCode, t0) !== null) throw new Error("bad reload record read");
  console.log("reload record ok");
}

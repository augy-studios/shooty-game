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

if (failed) {
  console.error(`match test failed: ${failed}`);
  process.exit(1);
}
console.log("match ok: games, sizes 2 to 10, codes, tickets, settings and names checked; skill falls back to unrated.");

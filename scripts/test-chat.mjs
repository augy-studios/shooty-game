#!/usr/bin/env node
// Live chat without a browser: js/chat-core.js (filter, limits) and the
// host's relay and removal list in js/chat.js, which import without the DOM.
//
// Run: node scripts/test-chat.mjs

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const JS = join(dirname(fileURLToPath(import.meta.url)), "..", "main-site", "js");
const core = await import(pathToFileURL(join(JS, "chat-core.js")).href);
const { makeChatRelay, makeBanList, loadBannedPids, saveBannedPids } = await import(pathToFileURL(join(JS, "chat.js")).href);

let failed = 0;
const check = (name, ok) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
};

// The shared file is the same in every game; this repo's copy must not drift
// from the kit's exports.
check("chat-core exports", ["cleanChat", "makeRateLimit", "QUICK_CHAT", "CHAT_MAX", "CHAT_KEEP", "chatEnabled", "setChatEnabled"].every((k) => k in core));

check("plain text passes", core.cleanChat("hello there") === "hello there");
check("whitespace collapses", core.cleanChat("  lots   of\nspace  ") === "lots of space");
check("swearing is masked", core.cleanChat("what the fuck") === "what the f***");
check("leet swearing is masked", !core.cleanChat("sh1t happens").includes("sh1t"));
check("links become [link]", core.cleanChat("see https://x.y/z") === "see [link]");
check("ordinary words pass", core.cleanChat("classic assessment") === "classic assessment");
check("capped at 140", Array.from(core.cleanChat("x".repeat(200)) ?? "").length <= core.CHAT_MAX);
check("empty is null", core.cleanChat("   ") === null);

const rl = core.makeRateLimit();
const got = [0, 1, 2, 3].map((i) => rl.allow("a", 1000 + i));
check("rate limit: 3 then refused", got.join() === "true,true,true,false");
check("rate limit is per sender", rl.allow("b", 1004));
check("rate limit recovers", rl.allow("a", 7000));

// The relay.
function relayHarness(names) {
  const out = { sent: [], shown: [], slow: [] };
  const relay = makeChatRelay({
    nameOf: (k) => names[k] ?? null,
    deliver: (m) => out.shown.push(m),
    broadcast: (m) => out.sent.push(m),
    slow: (k) => out.slow.push(k),
  });
  return { relay, out };
}
{
  const { relay, out } = relayHarness({ host: "Hana", c1: "Bob" });
  check("guest message relayed with the host's name", relay.post("c1", "hi all", 1) === "ok" && out.sent[0].name === "Bob" && out.sent[0].from === "c1" && out.shown.length === 1);
  check("unknown sender dropped", relay.post("zz", "hi", 2) === "dropped");
  check("non-string dropped", relay.post("c1", { text: "x" }, 3) === "dropped");
  check("the relayed text is the filtered text", relay.post("c1", "you bitch", 4) === "ok" && out.sent.at(-1).text === "you b****");
  check("blank message dropped, not relayed", relay.post("c1", "   ", 4) === "dropped" && out.sent.length === 2);
  check("the name is the host's, whatever the message says", (relay.post("c1", "hey", 5), out.sent.at(-1).name === "Bob"));
  check("fourth message in 5 s is slowed", relay.post("c1", "four", 7) === "slow" && out.slow[0] === "c1" && out.sent.length === 3);
  check("the host's own go through the same path", relay.post("host", "gg", 8) === "ok" && out.sent.at(-1).name === "Hana");
  relay.forget("c1");
  check("forgotten sender may send again", relay.post("c1", "back", 9) === "ok");
}

// Removal.
{
  const bans = makeBanList();
  check("nobody banned at first", !bans.has({ id: "p1", client: "c1" }));
  bans.add({ id: "p1", client: "c1" });
  check("refused by broker id", bans.has({ id: "p1", client: "other" }));
  check("refused by client key under a new id", bans.has({ id: "p9", client: "c1" }));
  check("others still welcome", !bans.has({ id: "p2", client: "c2" }));
  bans.clear();
  check("list clears when the session ends", !bans.has({ id: "p1", client: "c1" }));
}

// The hidden player id (js/player-id.js), with a stubbed localStorage.
{
  const mem = new Map();
  const stub = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  Object.defineProperty(globalThis, "localStorage", { value: stub, configurable: true, writable: true });
  const url = pathToFileURL(join(JS, "player-id.js")).href;
  const a = await import(url + "?a");
  const id = a.getPlayerId();
  check("player id is valid and stable across calls", a.validPlayerId(id) === id && a.getPlayerId() === id);
  check("player id is kept in localStorage", mem.get("uwugames.playerId") === id);
  check("a reload (fresh module) reads the same id", (await import(url + "?b")).getPlayerId() === id);
  mem.set("uwugames.playerId", "not valid!!");
  const fresh = (await import(url + "?c")).getPlayerId();
  check("a junk stored id is replaced", fresh !== "not valid!!" && a.validPlayerId(fresh) === fresh && mem.get("uwugames.playerId") === fresh);
  check("it is not the leaderboard key", !mem.has("uwushooty.client") && id !== fresh);
  const bad = [undefined, null, 5, {}, [], "", "short", "x".repeat(65), "has space 123456", "semi;colon-12345", "emoji-\u{1F600}-12345"];
  check("validPlayerId rejects non-strings, short, long and bad chars", bad.every((v) => a.validPlayerId(v) === null));
  check("validPlayerId accepts a uuid", a.validPlayerId("123e4567-e89b-12d3-a456-426614174000") !== null);
}

// Bans by hidden id, through a reload of the same code.
{
  const pid = "123e4567-e89b-12d3-a456-426614174000";
  const bans = makeBanList();
  bans.add({ id: "p1", client: "c1", pid });
  check("a banned pid is refused with a new peer id and client key", bans.has({ id: "p9", client: "c9", pid }));
  check("another pid is welcome", !bans.has({ id: "p9", client: "c9", pid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }));
  check("no pid does not match", !bans.has({ id: "p9", client: "c9", pid: null }));
  const mem = new Map();
  const ss = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  saveBannedPids(ss, "uwushooty", "ABCD", bans.pids());
  check("stored as a JSON array under <prefix>.bannedPids", JSON.stringify(JSON.parse(mem.get("uwushooty.bannedPids"))) === JSON.stringify([pid]));
  const after = makeBanList(); // the host reloads
  after.restore(loadBannedPids(ss, "uwushooty", "ABCD"));
  check("bans survive a host reload with the same code", after.has({ id: "x", client: "y", pid }));
  const other = makeBanList();
  other.restore(loadBannedPids(ss, "uwushooty", "WXYZ"));
  check("a different code starts clean", !other.has({ pid }) && !mem.has("uwushooty.bannedPids"));
  const many = makeBanList();
  for (let i = 0; i < 60; i++) many.add({ pid: `pid-number-${String(i).padStart(4, "0")}` });
  check("at most 50 kept, newest last", many.pids().length === 50 && many.pids().at(-1) === "pid-number-0059" && !many.has({ pid: "pid-number-0000" }));
  bans.clear();
  check("clear forgets pids", !bans.has({ pid }) && bans.pids().length === 0);
}

// The wiring in party.js: the types the host and guest handle exist.
const party = readFileSync(join(JS, "party.js"), "utf8");
check("party handles chat, chatSlow and kicked", ['case "chat"', 'message.type === "chat"', '"chatSlow"', '"kicked"'].every((t) => party.includes(t)));
check("chat is rendered with textContent only", !/innerHTML/.test(readFileSync(join(JS, "chat.js"), "utf8").replace(/\/\/.*$/gm, "")));

check("the hidden id is sent only in the hello, never in the metadata", /hello: \{[^}]*pid: getPlayerId\(\)/.test(party) && !/client: clientId\(\)[^}]*pid/.test(party));
check("a banned hello is answered with kicked", /banned\.has\(\{ id: from, client, pid \}\)\) \{\s*P\.host\.send\(\{ type: "kicked" \}/.test(party));
check("a link with no hello is dropped", party.includes("PENDING_MS"));

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("all chat checks passed");

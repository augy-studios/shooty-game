#!/usr/bin/env node
// Ranked online matches (migration 005), against an in-memory stand-in for
// the Supabase REST calls, so nothing leaves this machine:
//
//   - joining a race: the host's seed and settings, the seat cap, a reload
//     gets the same ticket, ten minutes to join, a lost seat given back
//   - seats are bound by the HOST alone, from its map of seat to ticket id
//     at the end of the match: a guest cannot take a seat, and a bad map
//     (a seat outside the match, a row twice, a row from another race, a bot)
//     is refused
//   - a guest is scored from the host's record, for its bound seat, even when
//     its own record differs (the reply says record_differs); before the host
//     has reported, or before a seat is bound, it gets host_pending
//   - each person is scored for their own seat, in a two player game and in
//     a Bowling party with lanes, bots and all
//   - the Online board is separate from the solo one
//
// The stand-in's SQL functions repeat what migrations/005 does, so this
// tests the API and the rule in api/_lib/race.js; the SQL itself is run by
// nobody here and is the part to read twice.
//
// Run: node scripts/test-race.mjs

import { dirname, join as pathJoin } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

process.env.SUPABASE_URL = "https://stub.invalid";
process.env.SUPABASE_SERVICE_KEY = "stub";
const ROOT = pathJoin(dirname(fileURLToPath(import.meta.url)), "..", "main-site");
const load = (p) => import(pathToFileURL(pathJoin(ROOT, p)).href);
const start = (await load("api/game/start.js")).default;
const finish = (await load("api/game/finish.js")).default;
const submit = (await load("api/game/submit.js")).default;
const board = (await load("api/leaderboard/index.js")).default;
const { createLateSeats } = await load("js/late-seats.js");
const { cleanSeatMap, guestSeat, recordDiffers, canon, RACE_FRESH_MS } = await load("api/_lib/race.js");
const { newMatch, advance, feed } = await load("js/sim.js");
const { newLanes, feedLane, cleanSeating, spread, LEVELS } = await load("js/lanes.js");
const { newSeed } = await load("js/seed.js");
const { RULES_VERSION } = await load("js/rules.js");

let failed = 0;
const check = (label, ok) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failed++;
};

/* ---- the stand-in database ---- */

let games = [];
let online = [];
let rpcs = [];
let lastInsert = null;
const DEFAULTS = { race_id: null, race_host: false, race_size: null, race_seat: null, record: null, finished_at: null };

function rows(url) {
  const q = new URL(url).searchParams;
  let list = games;
  for (const [k, v] of q) if (v.startsWith("eq.") && k in { id: 1, race_id: 1, client_key: 1 }) list = list.filter((g) => String(g[k]) === decodeURIComponent(v.slice(3)));
  return [...list].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

// migrations/005, in JavaScript.
const UUIDRE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function bindSql(host, seats) {
  if (!host.race_host) return "bad_seats";
  if (!seats || !Object.keys(seats).length) return "ok";
  const seen = [];
  const entries = Object.entries(seats);
  for (const [k, id] of entries) {
    if (!/^[1-9]$/.test(k) || Number(k) >= (host.race_size ?? 2) || !UUIDRE.test(id) || id === host.id || seen.includes(id)) return "bad_seats";
    seen.push(id);
    const row = games.find((g) => g.id === id);
    if (!row || row.race_id !== host.race_id || row.race_host) return "bad_seats";
    if (row.race_seat !== null && row.race_seat !== Number(k)) return "seat_taken";
    if (row.race_seat === null && games.some((g) => g.race_id === host.race_id && g.race_seat === Number(k) && g.id !== id)) return "seat_taken";
  }
  for (const [k, id] of entries) {
    const row = games.find((g) => g.id === id);
    if (row.race_seat === null) row.race_seat = Number(k);
  }
  return "ok";
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function raceFinish(a) {
  const g = games.find((x) => x.id === a.p_game_id);
  if (!g) return [{ status: "not_found" }];
  if (g.client_key !== a.p_client_key) return [{ status: "not_yours" }];
  if (!g.race_id) return [{ status: "not_race" }];
  if (!g.race_host) return [{ status: "ok", created_at: g.created_at, finished_at: g.finished_at ?? new Date().toISOString() }];
  if (g.record && !same(g.record, a.p_record)) return [{ status: "mismatch" }];
  const b = bindSql(g, a.p_seats);
  if (b !== "ok") return [{ status: b }];
  if (!g.record) {
    g.record = a.p_record;
    g.finished_at = new Date().toISOString();
  }
  return [{ status: "ok", created_at: g.created_at, finished_at: g.finished_at }];
}
function onlineSubmit(a) {
  const g = games.find((x) => x.id === a.p_game_id);
  const bad = (status) => [{ status }];
  if (!g) return bad("not_found");
  if (g.client_key !== a.p_client_key) return bad("not_yours");
  if (!g.race_id) return bad("not_race");
  if (online.some((o) => o.game_id === g.id)) return bad("already_submitted");
  if (g.race_host) {
    if (a.p_seat !== 0) return bad("seat_taken");
    if (!g.record) {
      g.record = a.p_record;
      g.finished_at = new Date().toISOString();
    } else if (!same(g.record, a.p_record)) return bad("mismatch");
  } else {
    const host = games.find((x) => x.race_id === g.race_id && x.race_host);
    if (!host?.record || g.race_seat === null) return bad("host_pending");
    if (g.race_seat !== a.p_seat) return bad("seat_taken");
  }
  online.push({ game_id: g.id, game: g.game, name: a.p_name, score: a.p_score, result: a.p_result, seat: a.p_seat });
  return [{ status: "ok", best_score: a.p_score, rank: 1, total: a.p_score, matches: 1, total_rank: 1 }];
}

globalThis.fetch = async (url, init) => {
  const path = String(url).split("/rest/v1/")[1];
  const method = init.method ?? "GET";
  const reply = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });
  const body = init.body ? JSON.parse(init.body) : undefined;
  if (path.startsWith("rpc/")) {
    const name = path.slice(4);
    rpcs.push(name);
    if (name === "uwushooty_hit") return reply(true);
    if (name === "uwushooty_race_finish") return reply(raceFinish(body));
    if (name === "uwushooty_online_submit") return reply(onlineSubmit(body));
    if (name === "uwushooty_prune") return reply(null);
    throw new Error(`unexpected rpc ${name}`);
  }
  if (path.startsWith("uwushooty_games")) {
    if (method === "POST") {
      lastInsert = body;
      const row = { ...DEFAULTS, id: randomUUID(), created_at: new Date().toISOString(), ...body };
      if (row.race_host && games.some((g) => g.race_id === row.race_id && g.race_host)) throw new Error("unique race host");
      games.push(row);
      return reply([row]);
    }
    if (method === "DELETE") {
      const id = new URL(url).searchParams.get("id").slice(3);
      games = games.filter((g) => g.id !== id);
      return reply(null);
    }
    return reply(rows(url));
  }
  throw new Error(`unexpected ${method} ${path}`);
};

async function call(handler, body, method = "POST", query = {}) {
  let status = 0;
  let json = null;
  const res = { headersSent: false, setHeader() {}, status(n) { status = n; return this; }, json(v) { json = v; this.headersSent = true; } };
  await handler({ method, body, query, headers: {}, socket: {} }, res);
  return { status, json };
}

/* ---- matches ---- */

const key = (n) => `${n}`.padEnd(24, "k");
const KEYS = { host: key("host"), a: key("guestA"), b: key("guestB"), c: key("guestC") };
const r = (a, b) => a + Math.floor(Math.random() * (b - a));
const SETTINGS = { game: "archery", difficulty: "medium", length: "short", clock: 0 };

// A two player archery match, both seats played by a stand-in person.
function playTwo(seed) {
  const state = newMatch(seed, { ...SETTINGS, mode: "party" });
  const shots = [];
  for (;;) {
    const turn = advance(state);
    if (!turn) break;
    const draw = r(200, 600);
    const shot = [draw, draw + r(1500, 3500), r(-150, 150), r(-150, 150)];
    if (feed(state, shot).error) throw new Error("feed");
    shots.push(shot);
  }
  return { v: RULES_VERSION, game: "archery", mode: "party", seed, difficulty: "medium", length: "short", clock: 0, shots, names: ["Hana", "Ben"] };
}

// A Bowling party: `humans` people then bots, on `lanes` lanes.
function playBowling(seed, humans, bots, lanes) {
  const n = humans + bots;
  const where = spread(n, lanes);
  const players = Array.from({ length: n }, (_, k) => ({ bot: k >= humans, level: LEVELS[k % 3], bumpers: false, lane: where[k] }));
  const seating = cleanSeating(players, lanes);
  const settings = { game: "bowling", mode: "party", difficulty: "medium", length: "short", clock: 0, players: seating, lanes };
  const live = newLanes(seed, settings);
  const laneShots = live.map(() => []);
  for (let guard = 0; guard < 5000; guard++) {
    let best = -1;
    for (let l = 0; l < live.length; l++) {
      const turn = advance(live[l].state);
      if (turn && (best < 0 || turn.aimStart < advance(live[best].state).aimStart)) best = l;
    }
    if (best < 0) break;
    const press = r(200, 500);
    const shot = [press, press + r(300, 900), r(200, 280), r(-60, 10), r(600, 850), r(-700, -400)];
    if (feedLane(live, best, shot).error) throw new Error("feed");
    laneShots[best].push(shot);
  }
  return { v: RULES_VERSION, game: "bowling", mode: "party", seed, difficulty: "medium", length: "short", clock: 0, shots: [], players: seating, lanes, names: seating.map((p, k) => `P${k}`), laneShots };
}

// Opening a race and joining it, as the clients do.
async function open(game, size, settings = SETTINGS) {
  const out = await call(start, { client_key: KEYS.host, ...settings, game, race: true, race_size: size });
  return out;
}
const joinRace = (who, race) => call(start, { client_key: KEYS[who], race_id: race });
const old = () => games.forEach((g) => (g.created_at = new Date(Date.now() - 3 * 3600 * 1000).toISOString()));
const fin = (who, id, record, seats) => call(finish, { client_key: KEYS[who], game_id: id, record, ...(seats ? { seats } : {}) });
const sub = (who, id, record) => call(submit, { client_key: KEYS[who], game_id: id, record, name: who });

/* ---- the rules, alone ---- */
{
  const throws = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };
  const U = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  const host = { id: U(0), race_id: U(9), race_host: true, race_size: 4, race_seat: 0, record: { seed: "AAAA-BBBB", shots: [[1, 2]], names: ["x"] } };
  const g1 = { id: U(1), race_id: U(9), race_host: false, race_seat: null, record: null };
  const g2 = { id: U(2), race_id: U(9), race_host: false, race_seat: null, record: null };
  const other = { id: U(3), race_id: U(8), race_host: false };
  const rows = [host, g1, g2, other];
  const all = () => true;
  check("seats: a good map is taken", JSON.stringify(cleanSeatMap({ 1: U(1), 2: U(2) }, host, rows, all)) === JSON.stringify({ 1: U(1), 2: U(2) }));
  check("seats: no map is an empty one", Object.keys(cleanSeatMap(undefined, host, rows, all)).length === 0);
  check("seats: a row named twice is refused", throws(() => cleanSeatMap({ 1: U(1), 2: U(1) }, host, rows, all)) === "bad_seats");
  check("seats: the host's own row is refused", throws(() => cleanSeatMap({ 1: U(0) }, host, rows, all)) === "bad_seats");
  check("seats: seat 0 can't be named", throws(() => cleanSeatMap({ 0: U(1) }, host, rows, all)) === "bad_seats");
  check("seats: a seat past race_size is refused", throws(() => cleanSeatMap({ 4: U(1) }, host, rows, all)) === "bad_seats");
  check("seats: a row from another race is refused", throws(() => cleanSeatMap({ 1: U(3) }, host, rows, all)) === "bad_seats");
  check("seats: a row that does not exist is refused", throws(() => cleanSeatMap({ 1: U(7) }, host, rows, all)) === "bad_seats");
  check("seats: a bot's or empty seat is refused", throws(() => cleanSeatMap({ 1: U(1) }, host, rows, () => false)) === "bad_seats");
  check("seats: a ticket that is not a uuid is refused", throws(() => cleanSeatMap({ 1: "nope" }, host, rows, all)) === "bad_seats");
  check("guest: waits while the host has not reported", throws(() => guestSeat([{ ...host, record: null }, g1], g1)) === "host_pending");
  check("guest: waits while its seat is not bound", throws(() => guestSeat(rows, g1)) === "host_pending");
  check("guest: has the seat the host bound", guestSeat(rows, { ...g1, race_seat: 2 }).seat === 2);
  check("record: equal ignoring names and key order", !recordDiffers(host, { shots: [[1, 2]], names: ["p"], seed: "AAAA-BBBB" }));
  check("record: a different one differs", recordDiffers(host, { ...host.record, shots: [[1, 3]] }));
  check("record: none sent is not a difference", !recordDiffers(host, undefined));
}

/* ---- joining ---- */
let race = null;
let host = null;
{
  const solo = await call(start, { client_key: KEYS.host, ...SETTINGS });
  check("a solo ticket carries no race", solo.status === 200 && !solo.json.race_id && !Object.keys(lastInsert).some((k) => k.startsWith("race_")));
  check("race size 3 is refused in Archery", (await open("archery", 3)).json?.error === "bad_race_size");
  check("race size 1 is refused", (await open("archery", 1)).json?.error === "bad_race_size");
  check("race: 'yes' is refused", (await call(start, { client_key: KEYS.host, ...SETTINGS, race: "yes" })).json?.error === "bad_race");

  const o = await open("archery", 2);
  host = o.json;
  race = host.race_id;
  const row = games.find((g) => g.id === host.game_id);
  check("the host's ticket is a race row, seat 0", o.status === 200 && row.race_host && row.race_seat === 0 && row.race_size === 2);

  const j = await joinRace("a", race);
  check("a guest gets its own ticket on the host's seed and settings", j.status === 200 && j.json.game_id !== host.game_id && j.json.seed === host.seed && j.json.difficulty === "medium" && j.json.game === "archery");
  check("the same browser asking again gets the same ticket", (await joinRace("a", race)).json.game_id === j.json.game_id);
  check("a third person is turned away: the race is full", (await joinRace("b", race)).json?.error === "race_full");
  check("an unknown race is 404", (await joinRace("a", randomUUID())).json?.error === "no_race");
  check("a bad race id is 400", (await call(start, { client_key: KEYS.a, race_id: "nope" })).json?.error === "bad_race_id");
  games.find((g) => g.id === host.game_id).created_at = new Date(Date.now() - RACE_FRESH_MS - 1000).toISOString();
  check("a race can only be joined for ten minutes", (await joinRace("c", race)).json?.error === "race_over");
  host.guest = j.json;
}

/* ---- two players ---- */
{
  old();
  const A = playTwo(host.seed);
  const other = playTwo(host.seed); // the same seed, other shots: another match
  const hostGame = host.game_id;
  const guestGame = host.guest.game_id;

  check("a guest has nothing to report: its finish changes nothing", (await fin("a", guestGame, A)).status === 200 && games.find((g) => g.id === guestGame).record === null);
  check("host_pending before the host has reported", (await sub("a", guestGame, A)).json?.error === "host_pending");
  check("a guest can't bind seats: only the host's report does", (await fin("a", guestGame, A, { 1: guestGame })).status === 200 && games.find((g) => g.id === guestGame).race_seat === null);

  // The host's report, with bad maps first.
  check("a map naming the host's own row is refused", (await fin("host", hostGame, A, { 1: hostGame })).json?.error === "bad_seats");
  check("a map with a seat outside the match is refused", (await fin("host", hostGame, A, { 2: guestGame })).json?.error === "bad_seats");
  check("a map with a row twice is refused", (await fin("host", hostGame, A, { 1: guestGame, 2: guestGame })).json?.error === "bad_seats");
  check("a map naming a row of another race is refused", (await fin("host", hostGame, A, { 1: randomUUID() })).json?.error === "bad_seats");
  check("nothing was stored by the refused reports", games.find((g) => g.id === hostGame).record === null && games.find((g) => g.id === guestGame).race_seat === null);
  check("a guest can't report as the host", (await fin("a", hostGame, A, { 1: guestGame })).json?.error === "not_yours");
  check("the host reports with its map", (await fin("host", hostGame, A, { 1: guestGame })).status === 200);
  check("the guest's seat is bound by the host", games.find((g) => g.id === guestGame).race_seat === 1);
  check("another map can't move a bound seat", (await fin("host", hostGame, A, { 1: guestGame })).status === 200 && games.find((g) => g.id === guestGame).race_seat === 1);
  check("a different record from the host is a mismatch", (await fin("host", hostGame, other, { 1: guestGame })).json?.error === "mismatch");

  const g = await sub("a", guestGame, A);
  check("the guest is scored for its seat on the Online board", g.status === 200 && g.json.board === "online" && g.json.seat === 1 && g.json.record_differs === false && online.some((o) => o.game_id === guestGame && o.seat === 1));
  const h = await sub("host", hostGame, A);
  check("the host's own result is accepted too, as seat 0", h.status === 200 && h.json.seat === 0 && online.some((o) => o.game_id === hostGame && o.seat === 0));
  check("the two seats are scored separately", g.json.result !== h.json.result || g.json.result === "draw");
  check("nothing went on the solo board", !rpcs.includes("uwushooty_submit"));
  check("a second submit is refused", (await sub("a", guestGame, A)).json?.error === "already_submitted");

  // A guest whose own record differs: still scored from the host's.
  const o2 = await open("archery", 2);
  const j2 = await joinRace("b", o2.json.race_id);
  old();
  const P = playTwo(o2.json.seed);
  check("before the host reports, a guest waits", (await sub("b", j2.json.game_id, other)).json?.error === "host_pending");
  await fin("host", o2.json.game_id, P, { 1: j2.json.game_id });
  const cheat = playTwo(o2.json.seed);
  const differs = await sub("b", j2.json.game_id, cheat);
  const truth = await call(submit, { client_key: KEYS.host, game_id: o2.json.game_id, record: P, name: "h2" });
  check("a guest sending another record is still scored from the host's", differs.status === 200 && differs.json.record_differs === true && differs.json.seat === 1);
  check("its score is the host record's, not its own", differs.json.score >= 0 && (truth.json.result !== differs.json.result || differs.json.result === "draw"));

  // A guest that sends nothing at all.
  const o3 = await open("archery", 2);
  const j3 = await joinRace("c", o3.json.race_id);
  old();
  const Q = playTwo(o3.json.seed);
  await fin("host", o3.json.game_id, Q, { 1: j3.json.game_id });
  const none = await call(submit, { client_key: KEYS.c, game_id: j3.json.game_id, name: "c" });
  check("a guest need not send a record", none.status === 200 && none.json.record_differs === undefined);

  // The seat is the host's word, not the guest's.
  const o4 = await open("archery", 2);
  const j4 = await joinRace("a", o4.json.race_id);
  old();
  const R = playTwo(o4.json.seed);
  await fin("host", o4.json.game_id, R, {});
  check("with no seat bound the guest waits", (await sub("a", j4.json.game_id, R)).json?.error === "host_pending");
  check("the guest can't ask for a seat in its submit", (await call(submit, { client_key: KEYS.a, game_id: j4.json.game_id, record: R, seat: 0, name: "a" })).json?.error === "host_pending");

  // Solo and race rows do not mix.
  const soloRow = await call(start, { client_key: KEYS.c, ...SETTINGS });
  old();
  check("a party record on a solo ticket is refused", (await sub("c", soloRow.json.game_id, A)).json?.error === "not_this_game");
  check("a bot record on a race ticket is refused", (await call(submit, { client_key: KEYS.host, game_id: hostGame, record: { ...A, mode: "bot" }, name: "host" })).status !== 200);
}

/* ---- a Bowling party with lanes and bots ---- */
{
  games = [];
  online = [];
  const settings = { ...SETTINGS, game: "bowling" };
  const o = await open("bowling", 4, settings);
  const race = o.json.race_id;
  const tickets = { host: o.json };
  for (const who of ["a", "b", "c"]) tickets[who] = (await joinRace(who, race)).json;
  check("four people hold seats in a Bowling race of four", Object.values(tickets).every((t) => t.game_id) && tickets.a.seed === o.json.seed);
  check("a fifth is turned away", (await call(start, { client_key: key("late"), race_id: race })).json?.error === "race_full");

  old();
  const rec = playBowling(o.json.seed, 4, 2, 3); // 4 people and 2 bots on 3 lanes
  check("the party record has lanes", Array.isArray(rec.laneShots) && rec.lanes === 3);
  // Host-bound seats: the guests ticket order is not the seat order.
  const map = { 1: tickets.c.game_id, 2: tickets.a.game_id, 3: tickets.b.game_id };
  check("a map naming a bot's seat is refused", (await fin("host", tickets.host.game_id, rec, { 4: tickets.a.game_id })).json?.error === "bad_seats");
  check("the host reports with its map", (await fin("host", tickets.host.game_id, rec, map)).status === 200);
  const seatOf = { c: 1, a: 2, b: 3 };
  for (const who of ["a", "b", "c"]) {
    const out = await sub(who, tickets[who].game_id, rec);
    check(`guest ${who} is scored for the seat the host gave it (${seatOf[who]})`, out.status === 200 && out.json.seat === seatOf[who] && Number.isInteger(out.json.score));
  }
  check("the host is scored for seat 0", (await sub("host", tickets.host.game_id, rec)).json?.seat === 0);
  check("four results on the Online board", online.length === 4 && new Set(online.map((x) => x.seat)).size === 4);

  // The host can't give two tickets one seat, nor a seat twice.
  games = [];
  online = [];
  const o2 = await open("bowling", 3, settings);
  const g2 = (await joinRace("a", o2.json.race_id)).json;
  const g3 = (await joinRace("b", o2.json.race_id)).json;
  old();
  const rec2 = playBowling(o2.json.seed, 3, 2, 2);
  check("a seat can't be given to two tickets", (await fin("host", o2.json.game_id, rec2, { 1: g2.game_id, 2: g3.game_id, 3: g3.game_id })).json?.error === "bad_seats");
  check("a bot's seat can't be given", (await fin("host", o2.json.game_id, rec2, { 1: g2.game_id, 2: g3.game_id, 3: randomUUID() })).json?.error === "bad_seats");
  check("a guest's own submit can't claim a seat before the host binds", (await sub("a", g2.game_id, rec2)).json?.error === "host_pending");
  await fin("host", o2.json.game_id, rec2, { 1: g2.game_id, 2: g3.game_id });
  const altered = JSON.parse(JSON.stringify(rec2));
  altered.laneShots[0][0][2] += 5;
  const out = await sub("a", g2.game_id, altered);
  check("a guest's altered record is still scored from the host's, seat 1", out.status === 200 && out.json.seat === 1 && out.json.record_differs === true);
  check("the other guest has seat 2", (await sub("b", g3.game_id, rec2)).json?.seat === 2);
}

/* ---- a late ticket: the host reports again (js/late-seats.js) ---- */
{
  games = [];
  online = [];
  const o = await open("bowling", 3, { ...SETTINGS, game: "bowling" });
  const hostId = o.json.game_id;
  const A = (await joinRace("a", o.json.race_id)).json;
  const B = (await joinRace("b", o.json.race_id)).json;
  old();
  const rec = playBowling(o.json.seed, 3, 0, 1);
  // The host's side: seat 1 told its ticket before the end, seat 2 after.
  const told = { 1: A.game_id };
  const calls = [];
  const warns = [];
  const timers = [];
  const send = async (id, record, map) => {
    calls.push({ record, map });
    const out = await fin("host", id, record, map);
    if (out.status !== 200) throw Object.assign(new Error("finish"), { code: out.json?.error });
  };
  const mk = (extra = {}) => createLateSeats({ id: hostId, record: rec, seats: { 1: A.game_id }, seatTickets: () => ({ ...told }), send, warn: (...a) => warns.push(a), setTimer: (f) => timers.push(f) - 1, clearTimer: (t) => { if (t !== null) timers[t] = null; }, ...extra });
  check("the host's first report binds seat 1", (await fin("host", hostId, rec, { 1: A.game_id })).status === 200 && games.find((g) => g.id === A.game_id).race_seat === 1);
  check("before a late ticket, seat 2 waits", (await sub("b", B.game_id, rec)).json?.error === "host_pending");

  const late = mk();
  check("a ticket for an already-bound seat triggers no resend", late.ticket() === false && timers.length === 0 && calls.length === 0);
  told[1] = randomUUID(); // the same seat naming another ticket: still nothing
  check("a bound seat naming another ticket triggers no resend", late.ticket() === false && calls.length === 0);
  told[1] = A.game_id;
  told[2] = B.game_id;
  check("a late ticket starts the debounce", late.ticket() === true && timers.length === 1);
  late.ticket(); // a batch: the timer restarts, one call
  check("a second late ticket restarts the delay", timers.length === 2 && timers[0] === null);
  timers[1]();
  await late.settled();
  check("one resend, with the same record and the full map", calls.length === 1 && calls[0].record === rec && JSON.stringify(calls[0].map) === JSON.stringify({ 1: A.game_id, 2: B.game_id }));
  check("the late seat is now bound, the first unchanged", games.find((g) => g.id === B.game_id).race_seat === 2 && games.find((g) => g.id === A.game_id).race_seat === 1);
  check("the late guest is scored for its seat", (await sub("b", B.game_id, rec)).json?.seat === 2);
  check("it is not resent again for a seat already reported", late.ticket() === false);

  // A resend never changes a bound seat: the server refuses a different seat for a bound ticket.
  const swap = await fin("host", hostId, rec, { 1: B.game_id, 2: A.game_id });
  check("a resend can't change a bound seat", swap.json?.error === "seat_taken" && games.find((g) => g.id === A.game_id).race_seat === 1 && games.find((g) => g.id === B.game_id).race_seat === 2);
  check("a resend with another record is a mismatch", (await fin("host", hostId, playBowling(o.json.seed, 3, 0, 1), { 1: A.game_id, 2: B.game_id })).json?.error === "mismatch");

  // A failed resend is logged once and not retried; stop ends it.
  told[1] = A.game_id;
  const bad = createLateSeats({ id: hostId, record: rec, seats: { 1: A.game_id }, seatTickets: () => ({ 1: A.game_id, 2: B.game_id, 3: randomUUID() }), send, warn: (...a) => warns.push(a), setTimer: (f) => timers.push(f) - 1, clearTimer: () => {} });
  const before = calls.length;
  const timersBefore = timers.length;
  bad.ticket();
  timers[timers.length - 1]();
  await bad.settled();
  check("a failed resend is logged, once, and not retried", calls.length === before + 1 && warns.length === 1 && timers.length === timersBefore + 1);
  const stopped = mk();
  told[1] = A.game_id;
  stopped.ticket();
  stopped.stop();
  const n = timers.length;
  check("after stop, nothing is resent", stopped.ticket() === false && timers.length === n && calls.length === before + 1);
}

/* ---- the Online board is its own ---- */
{
  rpcs = [];
  const seen = [];
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push(String(url));
    return { ok: true, status: 200, text: async () => "[]" };
  };
  const solo = await call(board, null, "GET", { game: "darts", board: "best" });
  const on = await call(board, null, "GET", { game: "darts", board: "total", scope: "online" });
  check("the solo board reads the solo views", solo.status === 200 && seen[0].includes("uwushooty_leaderboard_best"));
  check("scope=online reads the online views", on.status === 200 && seen[1].includes("uwushooty_online_total") && on.json.scope === "online");
  check("an unknown scope is 400", (await call(board, null, "GET", { game: "darts", scope: "x" })).json?.error === "bad_scope");
  globalThis.fetch = prev;
}

if (failed) {
  console.error(`race test failed: ${failed}`);
  process.exit(1);
}
console.log("race ok: joins, seats, the host's record rules, own-seat scores in two player and lane parties, a separate Online board.");

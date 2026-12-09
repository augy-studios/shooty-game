#!/usr/bin/env node
// Plays bowling parties of two to ten players on one to ten lanes through
// js/lanes.js, as a host would: every lane on the one clock, people's
// shots fed to their own lane as they come. Checks that:
//
//   - each lane plays its own players in turn, ten frames or fewer each
//   - the record, cleaned, plays back to the same standings
//   - a record with lanes is refused where lanes are not asked for, and
//     packs into a link and back without changing
//   - every lane finishes, and the party's winner is the top score
//
// Run: node scripts/test-lanes.mjs

import { newLanes, runLanes, feedLane, lanesOver, standings, spread, cleanSeating, seatsOf, ordinal, LEVELS } from "../main-site/js/lanes.js";
import { advance, runRecord } from "../main-site/js/sim.js";
import { cleanRecord, packRecord, unpackRecord } from "../main-site/js/record.js";
import { newSeed } from "../main-site/js/seed.js";
import { RULES_VERSION } from "../main-site/js/rules.js";

const failures = [];
const fail = (msg) => failures.push(msg);
const r = (a, b) => a + Math.floor(Math.random() * (b - a));
const shotFor = () => {
  const press = r(200, 500);
  return [press, press + r(300, 900), r(200, 280), r(-60, 10), r(600, 850), r(-700, -400)];
};

function party(n, lanes, bots, length) {
  const players = Array.from({ length: n }, (_, k) => ({ bot: k > 0 && k <= bots, level: LEVELS[r(0, 3)], bumpers: Math.random() < 0.4 }));
  const where = spread(n, lanes);
  players.forEach((p, k) => (p.lane = where[k]));
  const seating = cleanSeating(players, lanes);
  if (!seating) throw new Error(`seating refused: ${n} on ${lanes}`);
  const seed = newSeed();
  const settings = { game: "bowling", mode: "party", difficulty: "medium", length, clock: 0, bumpers: Math.random() < 0.5, players: seating, lanes };
  const live = newLanes(seed, settings);
  const laneShots = live.map(() => []);
  // The host's loop: whichever lane's person is up soonest goes next.
  for (let guard = 0; guard < 5000; guard++) {
    let best = -1;
    for (let l = 0; l < live.length; l++) {
      const turn = advance(live[l].state);
      if (turn && (best < 0 || turn.aimStart < advance(live[best].state).aimStart)) best = l;
    }
    if (best < 0) break;
    const shot = shotFor();
    const out = feedLane(live, best, shot);
    if (out.error) {
      fail(`feed refused: ${out.error}`);
      return null;
    }
    laneShots[best].push(shot);
  }
  const names = seating.map((p, k) => (p.bot ? `Bot ${k}` : `P${k}`));
  const record = { v: RULES_VERSION, game: "bowling", mode: "party", seed, difficulty: "medium", length, clock: 0, ...(settings.bumpers ? { bumpers: true } : {}), shots: [], players: seating, lanes, names, laneShots };
  return { live, record, seating };
}

let played = 0;
let longest = 0;
for (let m = 0; m < 60; m++) {
  const n = r(2, 11);
  const lanes = r(1, n + 1);
  const bots = r(0, n);
  const length = ["short", "standard", "long"][m % 3];
  const out = party(n, lanes, bots, length);
  if (!out) continue;
  played += 1;
  const { live, record, seating } = out;
  const over = lanesOver(live);
  if (!over) {
    fail(`party ${n} on ${lanes} did not end`);
    continue;
  }
  const count = { short: 3, standard: 5, long: 10 }[length];
  live.forEach((lane, l) => {
    const st = lane.state;
    if (st.turns.some((t) => t.frame >= count)) fail(`lane ${l} bowled past frame ${count}`);
    // Players on a lane take turns frame by frame.
    let lastPlayer = -1;
    for (const t of st.turns) {
      if (t.ball === 0 && t.player === lastPlayer && st.humans.length > 1) fail(`lane ${l}: player ${t.player} bowled two frames running`);
      if (t.ball === 0) lastPlayer = t.player;
    }
    if (lane.seats.length !== seatsOf(seating, lanes)[l].length) fail("seats");
  });
  const table = standings(live);
  if (table.length !== n) fail(`standings has ${table.length}, not ${n}`);
  if (over.winner !== null && table[0].player !== over.winner) fail("winner is not the top score");
  if (over.winner === null && table.filter((x) => x.rank === 1).length < 2) fail("no winner without a tie");

  // Cleaned and played back.
  const clean = cleanRecord(JSON.parse(JSON.stringify(record)), { lanes: true });
  if (!clean) {
    fail("party record refused by cleanRecord");
    continue;
  }
  const run = runLanes(clean);
  if (run.error) {
    fail(`replay failed: ${run.error}`);
    continue;
  }
  const again = standings(run.lanes);
  if (JSON.stringify(again.map((x) => [x.player, x.score, x.points])) !== JSON.stringify(table.map((x) => [x.player, x.score, x.points]))) fail("replay standings differ");
  if (cleanRecord(record) !== null) fail("a party record with lanes passed without { lanes: true }");
  if (runRecord(clean).error !== "lanes") fail("runRecord played a party record with lanes");
  const token = packRecord(clean);
  const back = unpackRecord(token);
  if (JSON.stringify(back) !== JSON.stringify(clean)) fail(`link round trip changed the record (${token.length} chars)`);
  longest = Math.max(longest, token.length);
}

// Seating rules.
if (cleanSeating([{ bot: true, level: "easy", lane: 0 }, { bot: true, level: "easy", lane: 0 }], 1)) fail("all bots allowed");
if (cleanSeating([{ bot: false, level: "easy", lane: 0 }, { bot: true, level: "easy", lane: 0 }], 2)) fail("empty lane allowed");
if (cleanSeating([{ bot: false, level: "huge", lane: 0 }, { bot: true, level: "easy", lane: 0 }], 1)) fail("bad level allowed");
if (JSON.stringify(spread(7, 3)) !== "[0,0,0,1,1,2,2]") fail(`spread(7, 3) = ${spread(7, 3)}`);
if (ordinal(1) !== "1st" || ordinal(2) !== "2nd" || ordinal(3) !== "3rd" || ordinal(11) !== "11th" || ordinal(22) !== "22nd") fail("ordinal");

if (failures.length) {
  console.error(`lanes FAILED (${failures.length}):\n  ${[...new Set(failures)].slice(0, 20).join("\n  ")}`);
  process.exit(1);
}
console.log(`lanes ok: ${played} parties of 2 to 10 on 1 to 10 lanes, every one replays to the same standings; longest link ${longest} characters.`);

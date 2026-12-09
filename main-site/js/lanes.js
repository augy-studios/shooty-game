// A bowling party: two to ten players on one to ten lanes, every lane
// bowling at once. Two people on one device play as a party of two on one
// lane (mode "local"), which is how each has their own gutter guide.
//
// Each lane is a match of its own through js/sim.js, with the players on
// it taking turns as they would at any alley, and all of them on the one
// game clock: every lane starts at 0 and the turns on each come at their
// own pace. A lane waiting on a person waits; the others carry on. The
// party is over when the last lane finishes, and the players are ranked
// across all the lanes by their bowling score.
//
// The record (js/record.js) of a party with lanes holds, on top of a
// match's fields:
//
//   players: [{ bot, level, bumpers, lane }, ...]
//                                          everyone, in seat order: a person
//                                          or a bot, their ball (a
//                                          difficulty's), their gutter
//                                          guide, and their lane
//   lanes: 3                               how many lanes
//   names: ["Ana", "Ben", "Bot 1", ...]    one a player
//   laneShots: [[...], [...], [...]]       each lane's people's shots, in
//                                          that lane's turn order
//   shots: []                              unused, for the fields' sake
//
// A lane's own record, laneRecord(), is an ordinary party record whose
// `players` are the ones on it, in seat order, and `lane` its index: what
// js/sim.js plays.

import { newMatch, advance, feed, runRecord, quit, cleanPlayers, MAX_PLAYERS, MAX_LANES, LEVELS } from "./sim.js";

export { MAX_PLAYERS, MAX_LANES, LEVELS };

// Whether a record or settings describe a party with lanes.
export const hasLanes = (value) => Array.isArray(value?.players) && Number.isInteger(value?.lanes);

// The seat list checked: players with a lane each, every lane used, at
// least two players and one of them a person. Null if it does not hold.
export function cleanSeating(players, lanes) {
  if (!Number.isInteger(lanes) || lanes < 1 || lanes > MAX_LANES) return null;
  if (!Array.isArray(players) || players.length < 2 || players.length > MAX_PLAYERS) return null;
  const clean = cleanPlayers(players);
  if (!clean) return null;
  const out = clean.map((p, k) => ({ ...p, lane: players[k].lane }));
  if (!out.every((p) => Number.isInteger(p.lane) && p.lane >= 0 && p.lane < lanes)) return null;
  for (let l = 0; l < lanes; l++) if (!out.some((p) => p.lane === l)) return null;
  if (!out.some((p) => !p.bot)) return null;
  return out;
}

// Seat indices on each lane, in seat order: seats[l][k] is the player
// who is player k on lane l.
export function seatsOf(players, lanes) {
  const seats = Array.from({ length: lanes }, () => []);
  players.forEach((p, k) => seats[p.lane].push(k));
  return seats;
}

// Where a player bowls: their lane and their place on it.
export function placeOf(players, lanes, player) {
  const seats = seatsOf(players, lanes);
  for (let l = 0; l < lanes; l++) {
    const k = seats[l].indexOf(player);
    if (k >= 0) return { lane: l, k };
  }
  return null;
}

// Spread players over `lanes` lanes as evenly as they go, in seat order:
// with 7 players on 3 lanes, 3, 2 and 2, the first three on lane 0.
export function spread(count, lanes) {
  const out = [];
  const per = Math.floor(count / lanes);
  const extra = count % lanes;
  for (let l = 0; l < lanes; l++) for (let k = 0; k < per + (l < extra ? 1 : 0); k++) out.push(l);
  return out;
}

// The settings js/sim.js plays lane l by.
export function laneSettings(settings, l) {
  const players = settings.players.filter((p) => p.lane === l).map(({ bot, level, bumpers }) => ({ bot, level, bumpers }));
  return { ...settings, players, lane: l };
}

// Lane l's own record, from the party's.
export function laneRecord(record, l) {
  const out = { ...laneSettings(record, l), shots: record.laneShots[l] ?? [] };
  delete out.laneShots;
  delete out.lanes;
  delete out.names;
  return out;
}

// A new party's lanes, each at its first turn: [{ state, seats }].
export function newLanes(seed, settings) {
  const seats = seatsOf(settings.players, settings.lanes);
  return seats.map((list, l) => {
    const state = newMatch(seed, laneSettings(settings, l));
    advance(state);
    return { state, seats: list };
  });
}

// A whole party record played through, every lane. Returns { lanes } or
// { error }; `partial` allows lanes that have not finished.
export function runLanes(record, { partial = false } = {}) {
  if (!hasLanes(record) || !Array.isArray(record.laneShots) || record.laneShots.length !== record.lanes) return { error: "bad_lanes" };
  const seats = seatsOf(record.players, record.lanes);
  const lanes = [];
  for (let l = 0; l < record.lanes; l++) {
    const run = runRecord(laneRecord(record, l), { partial });
    if (run.error) return { error: run.error };
    lanes.push({ state: run.state, seats: seats[l] });
  }
  return { lanes };
}

// Any record played through: { lanes } for a party with lanes, { state }
// for any other match, or { error }.
export function playRecord(record, options = {}) {
  return hasLanes(record) ? runLanes(record, options) : runRecord(record, options);
}

// A person's shot on lane l. Returns what js/sim.js's feed() does.
export function feedLane(lanes, l, shot) {
  const lane = lanes[l];
  if (!lane) return { error: "no_lane" };
  return feed(lane.state, shot);
}

// Stops every lane still going, at game time `at`.
export function quitLanes(lanes, at) {
  for (const lane of lanes) quit(lane.state, at);
}

// Whether every lane is done, when the last one finished, and the overall
// winner (a seat index), or null for a tie at the top or a party stopped
// part way.
export function lanesOver(lanes) {
  if (!lanes.every((lane) => lane.state.over)) return null;
  const at = Math.max(...lanes.map((lane) => lane.state.over.at));
  const quitted = lanes.some((lane) => lane.state.over.by === "quit");
  const table = standings(lanes);
  const top = table.filter((r) => r.rank === 1);
  return { at, by: quitted ? "quit" : "done", winner: quitted || top.length !== 1 ? null : top[0].player };
}

// Everyone's bowling score as it stood at game time t (the end, if t is
// left out), best first, with ranks that ties share:
// [{ player, lane, k, score, points, frames, totals, rank }].
export function standings(lanes, t = Infinity) {
  const rows = [];
  lanes.forEach((lane, l) => {
    const state = lane.state;
    let board = null;
    for (let j = state.turns.length - 1; j >= 0; j--) {
      if (state.turns[j].impact <= t) {
        board = state.turns[j].board;
        break;
      }
    }
    const points = state.points.map(() => 0);
    for (const turn of state.turns) {
      if (turn.impact > t) break;
      turn.points.forEach((v, p) => (points[p] += v));
    }
    lane.seats.forEach((player, k) => {
      rows.push({
        player,
        lane: l,
        k,
        score: board ? board.scores[k] : 0,
        points: points[k],
        frames: board ? board.frames[k] : [],
        totals: board ? board.totals[k] : [],
        count: board?.count ?? 0,
      });
    });
  });
  rows.sort((a, b) => b.score - a.score || a.player - b.player);
  let rank = 0;
  rows.forEach((r, j) => {
    if (j === 0 || r.score !== rows[j - 1].score) rank = j + 1;
    r.rank = rank;
  });
  return rows;
}

// "1st", "2nd", "3rd", "4th" ...
export function ordinal(n) {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

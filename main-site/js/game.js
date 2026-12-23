// The game screen: picking a game and its settings, playing a match, the
// result, the replay, submitting, sharing, and shared replays.
//
// A match runs on game time, which only moves while the match is on
// screen and not paused. js/sim.js says what happens when; this file
// turns the hands into shots at the right moments, and draws the match at
// whatever moment is showing, live or in the replay.

import { GAMES, DIFFICULTIES, LENGTHS, CLOCKS, RULES_VERSION, cleanGame, matchScore } from "./rules.js";
import { newMatch, advance, feed, preview, runRecord, scoreOf, resultFor, boardAt, pointsAt, turnAt, windDegrees } from "./sim.js";
import { sway } from "./sim-shared.js";
import { cleanSeed, newSeed } from "./seed.js";
import { packRecord } from "./record.js";
import { hasLanes, cleanSeating, newLanes, runLanes, feedLane, lanesOver, standings, ordinal, placeOf, spread as spreadLanes } from "./lanes.js";
import { pathMs } from "./physics.js";
import { initStage, useWorld, render, capture, setQuality, setMode } from "./scene.js";
import { prepare as prepareShot, layout as shotLayout, caption, save as saveShot } from "./shot.js";
import { createControls, shareable, cleanShared } from "./controls.js";
import { createReplay } from "./replay.js";
import { api } from "./api.js";
import { getSettings, saveSettings, saveGameSettings, onSettings } from "./settings.js";
import { openLeaderboard } from "./leaderboard.js";
import { getStoredMode } from "./theme.js";
import { copyText, escapeHtml, hydrateIcons, store } from "./ui.js";
import { play, twang, heartbeat, setWind, setRain, setRoll, thunder, unlockAudio, buzz, setMuted } from "./audio.js";
import { marks, BALL_R } from "./sim-bowling.js";
import { pathAt } from "./physics.js";
import { thunderBetween } from "./weather.js";
import { createLateSeats } from "./late-seats.js";
import { initGlass } from "./glass.js";

const BEST_KEY = "uwushooty.best";
// How long a ticket may take before the match starts unscored.
const TICKET_MS = 3000;
// The camera's look at the end before the replay starts by itself.
const OVERVIEW_MS = 1200;

const $ = (id) => document.getElementById(id);

const S = {
  game: "archery",
  screen: "menu",
  match: null,
  record: null,
  t: 0,
  paused: false,
  world: null,
  controls: null,
  ticket: null,
  unscored: null,
  names: ["You", "Bot"],
  // Which players this device plays: both on one device, one each over
  // the network.
  mine: [true, false],
  ownTurn: -1,
  announced: { release: -1, impact: -1 },
  keepPreview: null,
  submitted: false,
  finishing: null,
  shared: null,
  lastFrame: 0,
  lastBeat: 0,
  callout: 0,
  party: null,
  remoteLive: null,
  starting: false,
  // A bowling party (js/lanes.js): every lane's match, which seat this
  // device bowls as, where that is, and the lane showing big. S.match
  // follows the lane showing, so the per-turn code reads it as it always
  // has; what a person may do is read from their own lane (myState()).
  lanes: null,
  local: false,
  me: -1,
  myLane: -1,
  myK: -1,
  view: 0,
  laneLive: {},
  heard: [],
  matchSettings: null,
  snapped: -1,
  standingsOpen: null,
  // A watcher has no seat: a party match joined only to look on.
  watcher: false,
  // The seat whose lane the big view follows (-1: nobody), and the turn of
  // this device's own that has the view held on its lane until its ball is
  // done, so the follow can resume after it.
  follow: -1,
  holdTurn: -1,
};

// Whether the other lanes show their live picture (the lane_views setting).
let laneViewsOn = getSettings().lane_views !== false;

const replay = createReplay({
  describe: {
    turn: (state, turn, t) => describeTurn(state, turn, t),
    end: (state) => endLine(state),
  },
});

/* ---- small helpers ---- */

function show(id, on) {
  $(id).classList.toggle("hidden", !on);
}

let toastTimer = null;
export function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

function sheets(which) {
  for (const id of ["menu", "setup", "friend", "party", "result"]) show(id, id === which);
}

const fmt = (n) => Number(n).toLocaleString("en");

function bests() {
  return store.getJSON(BEST_KEY) ?? {};
}

function saveBest(game, score) {
  const all = bests();
  if (score <= (all[game] ?? 0)) return false;
  all[game] = score;
  store.set(BEST_KEY, all);
  return true;
}

function pick(groupId, attr, value) {
  document.querySelectorAll(`#${groupId} [data-${attr}]`).forEach((el) => {
    el.setAttribute("aria-checked", String(el.dataset[attr] === String(value)));
  });
}

export const currentGame = () => S.game;

/* ---- the menu and a game's settings ---- */

function renderMenu() {
  const all = bests();
  document.querySelectorAll("[data-best]").forEach((el) => {
    const b = all[el.dataset.best];
    el.textContent = b ? `Best ${fmt(b)}` : "";
  });
}

export function showMenu() {
  leaveMatch();
  S.screen = "menu";
  sheets("menu");
  show("hud", false);
  show("playControls", false);
  show("tapHint", false);
  renderMenu();
}

function lengthLabel(game, length) {
  const n = GAMES[game].lengths[length];
  const unit = GAMES[game].lengthUnit;
  return unit ? `${n} ${unit.split(" ")[0]}` : String(n);
}

function renderSetup() {
  const game = S.game;
  const g = getSettings().games[game];
  $("setupTitle").textContent = GAMES[game].label;
  $("setupLead").textContent = GAMES[game].lead;
  pick("difficultyPick", "difficulty", g.difficulty);
  pick("lengthPick", "length", g.length);
  pick("clockPick", "clock", g.clock);
  document.querySelectorAll("#lengthPick [data-length]").forEach((el) => {
    el.textContent = lengthLabel(game, el.dataset.length);
  });
  $("lengthLabel").textContent = game === "darts" ? "Starting score" : "Match length";
  const pct = Math.round((DIFFICULTIES[g.difficulty].percent * LENGTHS[g.length].percent * CLOCKS[g.clock].percent) / 10000);
  const bowl = game === "bowling";
  $("scoreNote").textContent = bowl
    ? `A ${BALL_LB[g.difficulty]} lb ball. Scores ${pct}% on every ball, more on the balls that decide it, and a quarter more for beating the bot.`
    : `Scores ${pct}% on every shot, more in stronger wind and on the shots that decide it, and a quarter more for beating the bot.`;
  show("bumperGroup", bowl);
  if (bowl) {
    pick("bumperPick", "bumpers", g.bumpers ? "on" : "off");
    $("bumperNote").textContent = g.bumpers
      ? "Rails up for you only; the bot bowls without them. 8 points a pin instead of 10."
      : "Rails come up out of the gutters for you only, so your ball cannot go in; the bot bowls without them. 8 points a pin instead of 10.";
  }
  seedNote();
}

function seedNote() {
  const raw = $("seedInput").value.trim();
  const seed = cleanSeed(raw);
  $("seedNote").textContent = !raw
    ? ""
    : seed
      ? "That seed's match: the same wind, the same bot. Matches on a chosen seed are not added to the leaderboard."
      : "A seed is eight letters and numbers, like BXK4-M9TR.";
}

export function showSetup(game = S.game) {
  leaveMatch();
  S.game = cleanGame(game);
  S.screen = "setup";
  sheets("setup");
  show("hud", false);
  show("playControls", false);
  show("tapHint", false);
  renderSetup();
  useWorld(S.game).then((w) => {
    if (w && w.module.id === S.game) S.world = w;
  });
}

function setupSettings() {
  const g = getSettings().games[S.game];
  return { game: S.game, difficulty: g.difficulty, length: g.length, clock: g.clock, bumpers: S.game === "bowling" && g.bumpers === true };
}

// The settings a finished or running match was played under, to play again.
const againSettings = (s) => ({ game: s.game, difficulty: s.difficulty, length: s.length, clock: s.clock, bumpers: s.bumpers === true });

// The ball's weight on each difficulty, as js/sim-bowling.js has it.
const BALL_LB = { easy: 10, medium: 13, hard: 16 };

/* ---- starting a match ---- */

// A start ticket from the API, which is what lets a match go on the
// leaderboard, and its seed. Null, with the reason, if it does not come.
async function askForTicket(settings) {
  try {
    const t = await Promise.race([
      api.start(settings),
      new Promise((_, reject) => setTimeout(() => reject(new Error("slow")), TICKET_MS)),
    ]);
    return { ticket: { id: t.game_id, seed: t.seed }, reason: null };
  } catch (err) {
    const reason = err.code === "not_configured" ? "The leaderboard is not set up on this copy of the site." : err.code === "offline" ? "Started offline." : "The leaderboard could not be reached when it started.";
    return { ticket: null, reason };
  }
}

export async function startMatch({ mode = "bot", names = null, seed = null, settings = setupSettings(), party = null, mine = null, me = 0, ticket = null, unranked = null } = {}) {
  const watcher = mode === "party" && me < 0;
  if (S.starting) return;
  S.starting = true;
  unlockAudio();
  leaveMatch();
  S.game = settings.game;
  // Bowling with friends plays every lane through js/lanes.js, even two
  // people on one lane, so each has their own gutter guide.
  const seating = S.game === "bowling" && mode !== "bot" && hasLanes(settings) ? cleanSeating(settings.players.map((p) => ({ ...p, lane: p.lane ?? 0 })), settings.lanes) : null;
  if (S.game === "bowling" && mode !== "bot" && hasLanes(settings) && !seating) {
    S.starting = false;
    toast("That match could not be set up.");
    return;
  }
  const world = await useWorld(S.game);
  if (!world) {
    S.starting = false;
    show("noWebgl", true);
    return;
  }
  S.world = world;
  S.controls = createControls(S.game, world);

  let chosen = cleanSeed(seed);
  S.chosenSeed = Boolean(chosen) && mode === "bot";
  S.ticket = null;
  S.unscored = null;
  if (mode === "party") {
    // An online match is ranked when it has a ticket of its own for this
    // seed (js/party.js asked for it); otherwise it is played Unranked.
    if (ticket && ticket.race && ticket.seed === chosen) S.ticket = ticket;
    else S.unscored = `Unranked${unranked ? `: ${unranked}` : "."}`;
    if (me < 0) S.ticket = null;
  } else if (mode !== "bot") S.unscored = "Two people on one device are not added to the leaderboard.";
  else if (chosen) S.unscored = "Matches on a chosen seed are not added to the leaderboard.";
  else {
    $("playBotBtn").disabled = true;
    const out = await askForTicket(settings);
    $("playBotBtn").disabled = false;
    S.ticket = out.ticket;
    chosen = out.ticket?.seed ?? null;
    S.unscored = out.reason;
  }
  const matchSeed = chosen ?? newSeed();

  S.party = party;
  S.watcher = watcher;
  S.follow = -1;
  S.holdTurn = -1;
  S.mine = watcher ? [false, false] : mine ?? (mode === "local" ? [true, true] : [true, false]);
  if (seating) {
    S.local = mode === "local";
    S.names = Array.from({ length: seating.length }, (_, k) => names?.[k] ?? `Player ${k + 1}`);
    S.me = S.local ? 0 : me;
    // A watcher has no lane: the view starts on lane 0 and the auto director
    // takes it from there.
    const place = watcher ? { lane: -1, k: -1 } : placeOf(seating, settings.lanes, S.me) ?? { lane: 0, k: 0 };
    S.myLane = place.lane;
    S.myK = place.k;
    S.view = Math.max(0, S.myLane);
    S.matchSettings = { game: S.game, difficulty: settings.difficulty, length: settings.length, clock: settings.clock, players: seating, lanes: settings.lanes };
    S.lanes = newLanes(matchSeed, { ...S.matchSettings, mode });
    S.match = S.lanes[S.view].state;
    S.record = {
      v: RULES_VERSION, game: S.game, mode, seed: matchSeed, difficulty: settings.difficulty, length: settings.length, clock: settings.clock,
      shots: [], players: seating, lanes: settings.lanes, names: [...S.names], laneShots: Array.from({ length: settings.lanes }, () => []),
    };
  } else {
    S.lanes = null;
    S.local = false;
    S.me = -1;
    S.myLane = -1;
    S.myK = -1;
    S.matchSettings = null;
    S.names = names ?? (mode === "bot" ? [getSettings().name ?? "You", "Bot"] : ["Player 1", "Player 2"]);
    S.match = newMatch(matchSeed, { ...settings, mode });
    advance(S.match);
    S.record = { v: RULES_VERSION, game: S.game, mode, seed: matchSeed, difficulty: settings.difficulty, length: settings.length, clock: settings.clock, shots: [] };
    if (S.game === "bowling" && settings.bumpers) S.record.bumpers = true;
    if (mode !== "bot") S.record.names = [...S.names];
  }
  S.heard = [];
  S.laneLive = {};
  S.sentShot = undefined;
  S.snapped = -1;
  buildTiles(S.lanes?.length ?? 0);
  replay.setView?.(0);
  S.t = 0;
  S.paused = false;
  S.ownTurn = -1;
  S.announced = { release: -1, impact: -1 };
  S.keepPreview = null;
  S.submitted = false;
  S.finishing = null;
  stopLateSeats();
  S.shared = null;
  S.remoteLive = null;
  S.screen = "playing";
  replay.clear();
  sheets(null);
  show("hud", true);
  show("playControls", true);
  show("pauseVeil", false);
  $("restartBtn").classList.toggle("hidden", mode === "party");
  S.starting = false;
}

// A network match, started by js/party.js with the host's seed and
// settings. `me` is this device's player.
// For bowling, `settings` carries the players and lanes and `me` is this
// device's seat among them.
export function startNetworkMatch({ seed, settings, names, me, hooks, ticket = null, unranked = null }) {
  // `me` -1 is a watcher: no seat, no input, nothing sent.
  if (hasLanes(settings)) return startMatch({ mode: "party", seed, settings, names, party: hooks, me, ticket, unranked });
  return startMatch({ mode: "party", seed, settings, names, party: hooks, mine: [me === 0, me === 1], me, ticket, unranked });
}

function leaveMatch() {
  stopLateSeats();
  const going = S.lanes ? !lanesOver(S.lanes) : S.match && !S.match.over;
  if (S.screen === "playing" && S.match && going && S.party) S.party.leave?.();
  S.lanes = null;
  S.follow = -1;
  S.holdTurn = -1;
  buildTiles(0);
  S.match = S.screen === "playing" ? null : S.match;
  S.paused = false;
  show("pauseVeil", false);
  show("callout", false);
  setWind(0);
  setRain(0);
  setRoll(0);
}

// Leaves the match or its result without telling the party: the party stays
// connected and js/party.js shows its lobby again.
export function closeMatch() {
  stopLateSeats();
  S.controls?.cancel();
  replay.clear();
  S.screen = "lobby";
  S.lanes = null;
  S.match = null;
  S.record = null;
  S.shared = null;
  S.party = null;
  S.watcher = false;
  S.follow = -1;
  S.holdTurn = -1;
  S.paused = false;
  S.sentShot = undefined;
  buildTiles(0);
  sheets(null);
  for (const id of ["hud", "playControls", "tapHint", "callout", "pauseVeil"]) show(id, false);
  setWind(0);
  setRain(0);
  setRoll(0);
}

/* ---- the turn showing ---- */

// The turn on screen at game time t, and how far through it.
function frameOf(state, t) {
  const pend = state.next;
  let turn = null;
  if (pend && t >= pend.start) turn = pend;
  else {
    const k = turnAt(state, t);
    turn = k >= 0 ? state.turns[k] : pend;
  }
  if (!turn) return { turn: null, phase: "over", since: 0 };
  if (t < turn.aimStart) return { turn, phase: "intro", since: t - turn.start };
  if (turn.release === undefined) {
    // The keeper's turn: the bot's kick flies before the dive is sent.
    if (turn.input === "keep" && S.keepPreview && t >= turn.aimStart + turn.cond.kickMs) {
      return { turn, phase: "flight", since: t - turn.aimStart - turn.cond.kickMs };
    }
    return { turn, phase: "aim", since: t - turn.aimStart };
  }
  if (t < turn.release) return { turn, phase: "aim", since: t - turn.aimStart };
  if (t < turn.impact) return { turn, phase: "flight", since: t - turn.release };
  return { turn, phase: "settle", since: t - turn.impact };
}

const ctxFor = (state, turn) => ({ seedNum: state.seedNum, i: turn.i, settings: state.settings, sway });

// The match this device's player takes part in: their own lane in a bowling
// party, the match itself otherwise. Null for a stranger watching a replay.
const myState = () => (S.lanes ? S.lanes[S.myLane]?.state ?? null : S.match);

// Whether player k of this device's lane is one this device plays: both
// people on one device, or only the one.
const isMineK = (k) => S.local || k === S.myK;

// The seat (the party's own numbering) of player k on the lane `state`.
function seatOf(state, k) {
  if (!S.lanes) return k;
  return S.lanes.find((lane) => lane.state === state)?.seats[k] ?? k;
}

function ownsPending(turn) {
  if (S.lanes) {
    const st = myState();
    return Boolean(st && turn && turn === st.next && turn.input && isMineK(turn.player));
  }
  if (!turn || turn !== S.match?.next || !turn.input) return false;
  const who = turn.input === "keep" ? turn.keeper : turn.player;
  return S.mine[who];
}

/* ---- playing a shot ---- */

function commit(shot) {
  const state = myState();
  const turn = state.next;
  if (!turn || !shot) return;
  // Over the network the host plays every shot; a guest sends its own.
  if (S.party?.role === "guest") {
    S.party.sendShot(S.lanes ? S.myLane : 0, turn.i, shot);
    S.controls.begin(turn);
    S.ownTurn = turn.i;
    S.sentShot = turn.i;
    return;
  }
  const out = S.lanes ? feedLane(S.lanes, S.myLane, shot) : feed(state, shot);
  if (out.error) {
    S.controls.begin(turn);
    return;
  }
  if (S.lanes) S.record.laneShots[S.myLane].push(shot);
  else S.record.shots.push(shot);
  S.keepPreview = null;
  S.party?.changed?.();
}

// A shot from another device, for the host to play on lane `lane` (always 0
// in a match without lanes), at that lane's turn `i`.
// `seat` is the sender's seat, from js/party.js: at a bowling party a
// guest may only play the turn that is theirs, not a lane-mate's.
export function remoteShot(lane, i, shot, seat = null) {
  if (S.lanes) {
    const turn = S.lanes[lane]?.state.next;
    if (!turn || !turn.input || turn.i !== i || ownsPending(turn)) return;
    if (S.lanes[lane].seats[turn.player] !== seat) return;
    if (feedLane(S.lanes, lane, shot).error) return;
    S.record.laneShots[lane].push(shot);
    S.laneLive[lane] = null;
    S.party?.changed?.();
    return;
  }
  const turn = S.match?.next;
  if (!turn || turn.i !== i || ownsPending(turn)) return;
  const out = feed(S.match, shot);
  if (out.error) return;
  S.record.shots.push(shot);
  S.remoteLive = null;
  S.party?.changed?.();
}

// A guest's live aim, to show on the lane it is aiming on.
export function remoteLive(lane, i, live, seat = null) {
  if (S.lanes) {
    const turn = S.lanes[lane]?.state.next;
    if (!turn || !turn.input || turn.i !== i) return;
    if (seat !== null && S.lanes[lane].seats[turn.player] !== seat) return;
    S.laneLive[lane] = cleanShared(S.game, live);
    return;
  }
  const turn = S.match?.next;
  if (!turn || turn.i !== i) return;
  S.remoteLive = cleanShared(S.game, live);
}

// What the host sends: the whole record so far, and where its clock is. For
// a bowling party the live aim is one per lane that has a person aiming:
// { [lane]: { i, live } }.
export function snapshot() {
  if (!S.record) return null;
  if (S.lanes) {
    const live = {};
    S.lanes.forEach((ln, l) => {
      const turn = ln.state.next;
      if (!turn || !turn.input) return;
      const hands = ownsPending(turn) ? shareable(S.game, S.controls?.live) : S.laneLive[l];
      if (hands) live[l] = { i: turn.i, live: hands };
    });
    return { record: S.record, t: Math.round(S.t), live, i: myState()?.next?.i ?? -1, over: Boolean(lanesOver(S.lanes)) };
  }
  const turn = S.match?.next;
  const live = turn && ownsPending(turn) ? shareable(S.game, S.controls?.live) : null;
  return { record: S.record, t: Math.round(S.t), live, i: turn?.i ?? -1, over: Boolean(S.match?.over) };
}

// What a guest does with it. The record is left out of most snapshots (js/
// party.js sends it when it changes, and now and then): without it the
// match as it stands is kept and only the clock and the live aims apply.
export function applySnapshot(snap, ageMs = 0) {
  if (!S.match || !snap) return;
  const rec = snap.record ?? null;
  if (S.lanes) {
    if (rec) {
      if (!Array.isArray(rec.laneShots) || rec.laneShots.length !== S.lanes.length) return;
      if (rec.laneShots.some((list, l) => list.length !== S.record.laneShots[l].length) || Boolean(rec.quit) !== Boolean(S.record.quit)) {
        const run = runLanes(rec, { partial: true });
        if (run.error) return;
        S.lanes = run.lanes;
        S.record = rec;
        S.match = S.lanes[S.view].state;
        if (S.sentShot !== undefined && myState()?.turns[S.sentShot]) S.sentShot = undefined;
      }
    }
    const target = snap.t + ageMs;
    const gap = target - S.t;
    S.t += Math.abs(gap) > 400 ? gap : gap * 0.2;
    // Everyone's aim but this device's own, which its hands draw.
    S.laneLive = {};
    for (const [l, entry] of Object.entries(snap.live ?? {})) {
      const lane = Number(l);
      const turn = S.lanes[lane]?.state.next;
      if (turn && entry && entry.i === turn.i && !ownsPending(turn)) S.laneLive[lane] = cleanShared(S.game, entry.live);
    }
    return;
  }
  if (rec && (rec.shots.length !== S.record.shots.length || Boolean(rec.quit) !== Boolean(S.record.quit))) {
    const run = runRecord(rec, { partial: true });
    if (run.error) return;
    S.match = run.state;
    S.record = rec;
    if (S.sentShot !== undefined && S.match.turns[S.sentShot]) S.sentShot = undefined;
  }
  // Follow the host's clock, smoothing small differences away.
  const target = snap.t + ageMs;
  const gap = target - S.t;
  S.t += Math.abs(gap) > 400 ? gap : gap * 0.2;
  S.remoteLive = snap.live && snap.i === S.match.next?.i ? cleanShared(S.game, snap.live) : null;
}

// This device's own aim, for the host: { lane, i, live }, or null.
export function myLive() {
  const turn = myState()?.next;
  return turn && ownsPending(turn) ? { lane: S.lanes ? S.myLane : 0, i: turn.i, live: shareable(S.game, S.controls?.live) } : null;
}

/* ---- the pointer and the keys ---- */

function pointOf(e) {
  return { x: e.clientX, y: e.clientY };
}

function aimMsNow() {
  const turn = myState()?.next;
  return turn ? Math.round(S.t - turn.aimStart) : -1;
}

function canAim() {
  const st = myState();
  if (S.screen !== "playing" || S.paused || !st || st.over) return false;
  // Watching another lane, the stage is not for aiming.
  if (S.lanes && S.view !== S.myLane) return false;
  const turn = st.next;
  if (!ownsPending(turn) || S.sentShot === turn.i) return false;
  return S.t >= turn.aimStart;
}

function onDown(e) {
  unlockAudio();
  if (!canAim()) return;
  e.preventDefault();
  try {
    e.target.setPointerCapture(e.pointerId);
  } catch {
    // Some pointers cannot be captured; the game still plays.
  }
  const shot = S.controls.down(pointOf(e), aimMsNow(), myState().next);
  if (shot) commit(shot);
}

function onMove(e) {
  if (!canAim()) return;
  e.preventDefault();
  S.controls.move(pointOf(e), aimMsNow(), myState().next);
}

function onUp(e) {
  if (!canAim()) return;
  e.preventDefault();
  const shot = S.controls.up(pointOf(e), aimMsNow(), myState().next);
  if (shot) commit(shot);
}

function onKey(e) {
  if (e.target.closest?.("input, textarea") || document.querySelector(".modal-backdrop:not(.hidden)")) return;
  if (S.screen === "result" || S.screen === "shared") {
    if (e.type !== "keydown") return;
    if (e.key === " ") {
      e.preventDefault();
      replay.toggle();
    } else if (e.key === "ArrowLeft") replay.stepBack();
    else if (e.key === "ArrowRight") replay.stepForward();
    else if ((e.key === "p" || e.key === "P") && !e.repeat) takeShot();
    return;
  }
  if (S.screen !== "playing") return;
  if (e.type === "keydown" && (e.key === "p" || e.key === "P") && !S.party) {
    setPaused(!S.paused);
    return;
  }
  if (!canAim()) return;
  const shot = S.controls.key(e, aimMsNow(), myState().next);
  if (shot) commit(shot);
}

function setPaused(on) {
  if (S.party) return;
  S.paused = on;
  show("pauseVeil", on);
  if (on) S.controls?.cancel();
}

/* ---- the frame ---- */

function nameOf(p) {
  return S.names[p] ?? `Player ${p + 1}`;
}

const possessive = (name) => (name === "You" ? "Your" : /s$/i.test(name) ? `${name}'` : `${name}'s`);

function describeTurn(state, turn, t) {
  const who = nameOf(seatOf(state, turn.player));
  if (S.game === "bowling" && (!turn.result || t < turn.impact)) {
    return `${who}: ${turn.label}. A ${turn.cond.lb} lb ball, heart ${turn.cond.bpm} a minute.${turn.cond.bumpers ? " Gutter guide up." : ""}`;
  }
  if (!turn.result || t < turn.impact) {
    const wet = turn.cond.wet ? ` ${turn.cond.weather.label}, slippery.` : "";
    return `${who}: ${turn.label}. Wind ${turn.cond.wind.speed.toFixed(1)} m/s, heart ${turn.cond.bpm} a minute.${wet}`;
  }
  return `${who}: ${turn.result.label}.`;
}

// How a bowling party ended, in a line.
function lanesEndLine() {
  const over = lanesOver(S.lanes);
  if (over?.by === "quit") return "Stopped part way.";
  const top = standings(S.lanes).filter((row) => row.rank === 1);
  if (top.length > 1) return `A tie for first, ${top[0].score}.`;
  return `${nameOf(top[0].player)} won with ${top[0].score}.`;
}

function endLine(state) {
  if (S.lanes) return lanesEndLine();
  const r = resultFor(state, 0);
  const board = state.turns.at(-1)?.board;
  const scores = board ? `${board.scores[0]} to ${board.scores[1]}` : "";
  if (state.over?.by === "quit") return "Stopped part way.";
  if (r === "draw") return `A draw, ${scores}.`;
  const winner = nameOf(state.over.winner);
  return `${winner} won, ${scores}${state.over.detail ? `, ${state.over.detail}` : ""}.`;
}

// The big word for a shot that has just landed.
function calloutFor(turn) {
  const r = turn.result;
  switch (S.game) {
    case "archery":
      return r.none ? ["Out of time", false] : r.x ? ["X", true] : r.ring ? [String(r.ring), r.ring >= 9] : ["Miss", false];
    case "darts":
      return r.bust ? ["Bust", false] : r.out ? ["Game shot", true] : [r.bed.label === "Off the board" ? "Miss" : r.bed.label, r.value >= 40];
    case "hoops":
      return r.none ? ["Out of time", false] : r.made ? [r.swish ? "Swish" : "Good", true] : ["Miss", false];
    case "kicks":
      return [r.label, r.goal];
    case "bowling":
      return r.strike ? ["Strike", true] : r.spare ? ["Spare", true] : r.gutter && !r.down ? ["Gutter", false] : r.split ? ["Split", false] : [r.down ? String(r.down) : "Miss", false];
  }
  return ["", false];
}

// One knock of the basketball, louder the harder it lands. The glass has
// no recording of its own: the court's bounce, higher and quicker, is hard
// and bright enough for it.
function hoopsKnock(h) {
  const hard = Math.min(1, h.speed / 7);
  if (h.kind === "rim") play("rim", { volume: 0.3 + 0.6 * hard, rate: 0.96 + 0.08 * hard });
  else if (h.kind === "board") play("bounce", { volume: 0.25 + 0.55 * hard, rate: 1.45 });
  else play("bounce", { volume: 0.12 + 0.6 * hard });
}

// How far back a shot just played live is still heard from, game ms.
const CATCH_UP_MS = 400;

function soundsAt(turn, t, from, state = S.match) {
  if (turn.release !== undefined && from < turn.release && t >= turn.release && !turn.result?.none) {
    if (S.game === "archery") {
      twang(1);
      play("arrowWhoosh", { volume: 0.7, delay: 0.05 });
    } else if (S.game === "darts") play("whoosh", { volume: 0.5, rate: 1.4 });
    else if (S.game === "hoops") play("whoosh", { volume: 0.35 });
    else if (S.game === "kicks") play("kick", { volume: 0.9 });
    else if (S.game === "bowling") play("bowlRelease", { volume: 0.55 + 0.35 * Math.min(1, (turn.cond.mass ?? 6) / 7.3) });
    if (ownsPending(turn) || (S.lanes ? state === myState() && isMineK(turn.player) : S.mine[turn.player])) buzz(12);
  }
  if (turn.impact !== undefined && from < turn.impact && t >= turn.impact) {
    const r = turn.result;
    if (S.game === "archery" && !r.none) {
      play("arrowHit", { volume: r.stuck === "ground" ? 0.4 : 1, rate: r.stuck === "ground" ? 0.8 : 1 });
      if (r.ring >= 9) play("cheer", { volume: 0.35 });
    } else if (S.game === "darts") {
      play("dartHit", { volume: 0.9 });
      if (r.out) play("cheer", { volume: 0.6, delay: 0.1 });
      else if (r.bust) play("aww", { volume: 0.5 });
    } else if (S.game === "hoops" && !r.none) {
      // The rim, the glass and the court are heard as the ball meets them
      // (below); here, the ball through the net.
      if (r.made) play("swish", { volume: 0.9 });
      if (r.made && r.points >= 3) play("cheer", { volume: 0.45, delay: 0.15 });
      else if (!r.made) play("aww", { volume: 0.35, delay: 0.2 });
    } else if (S.game === "bowling") {
      if (r.strike) play("cheer", { volume: 0.45, delay: 0.1 });
      else if (r.spare) play("cheer", { volume: 0.3, delay: 0.1 });
      else if (!r.down) play("aww", { volume: 0.4 });
    } else if (S.game === "kicks") {
      if (r.post) play("post", { volume: 0.9 });
      if (r.goal) play("goalCheer", { volume: 0.7 });
      else if (r.saved) play("aww", { volume: 0.5 });
      else play("aww", { volume: 0.4 });
    }
    buzz(r.goal || r.made || r.out || r.ring >= 9 || r.strike || r.spare ? [20, 40, 20] : 25);
    const [text, good] = calloutFor(turn);
    if (text) {
      const el = $("callout");
      el.textContent = text;
      el.classList.toggle("good", good);
      el.classList.remove("hidden");
      el.style.animation = "none";
      void el.offsetWidth;
      el.style.animation = "";
      S.callout = performance.now() + 1100;
    }
  }
  // Every knock of the ball on the rim, the glass and the court, at the
  // moment it lands, as hard as it lands.
  if (S.game === "hoops" && turn.result?.hits && turn.release !== undefined) {
    for (const h of turn.result.hits) {
      const at = turn.release + h.ms;
      if (from < at && t >= at) hoopsKnock(h);
    }
  }
  if (S.game === "bowling") bowlingSounds(turn, t, from, state);
  // The whistle for the bot's kick, heard while the keeper still waits too.
  if (S.game === "kicks" && turn.input === "keep" && from < turn.aimStart + 200 && t >= turn.aimStart + 200) {
    play("whistle", { volume: 0.5 });
  }
}

// Bowling's moments, as the ball and the pins reach them: the knocks on
// the gutter guide, the drop into the gutter, the crash into the pins and
// the clatter of them going down, the drop into the pit, and the ball
// coming back up the return to the rack. And the rails rising out of the
// gutters for a ball (see railsUp).
function bowlingSounds(turn, t, from, state) {
  const at = (ms) => from < ms && t >= ms;
  railsUp(state, turn, t, from);
  const r = turn.result;
  if (!r || turn.release === undefined) return;
  const rel = turn.release;
  let crashed = false;
  for (const e of r.events) {
    if (!at(rel + e.ms)) continue;
    if (e.kind === "bumper") play("bowlBumper", { volume: Math.min(1, 0.35 + e.speed), rate: 0.95 + 0.1 * Math.random() });
    else if (e.kind === "gutter") play("bowlGutter", { volume: 0.75 });
    else if (e.kind === "ball" && e.ms === r.hitAt && !crashed) {
      crashed = true;
      if (r.strike) play("bowlStrike", { volume: 0.95 });
      else play("bowlPinHit", { volume: Math.min(1, 0.45 + 0.12 * e.speed + 0.04 * r.down) });
      if (r.down >= 2 && !r.strike) play("bowlPinsFall", { volume: Math.min(0.9, 0.25 + 0.08 * r.down), delay: 0.12 });
    } else if (e.kind === "wall") play("bowlPinHit", { volume: Math.min(0.35, 0.1 + 0.05 * e.speed), rate: 1.3 });
  }
  if (at(turn.impact + 1000)) play("bowlReturn", { volume: 0.5 });
  if (at(turn.impact + 3000)) play("bowlRack", { volume: 0.6 });
}

// The rails come up out of the gutters for a ball when the player has the
// guide and the ball before was bowled without it (or there was none
// before): so the first ball of a match with the guide up, and each of a
// person's turns in a match with the bot, whose own balls have the rails
// down.
function railsUp(state, turn, t, from) {
  if (!turn.cond.bumpers || state.turns[turn.i - 1]?.cond.bumpers) return;
  const at = turn.start + 150;
  if (from < at && t >= at) play("bowlBumpersUp", { volume: 0.7 });
}

// The pin crash on the lanes not showing, faint, as the ball first meets
// the pins: no more of them than that is heard.
function distantSounds(t, from) {
  if (t <= from || t - from > 1000) return;
  S.lanes.forEach((lane, l) => {
    if (l === S.view) return;
    const st = lane.state;
    for (let k = Math.max(0, turnAt(st, from) - 1); k < st.turns.length; k++) {
      const done = st.turns[k];
      if (done.start > t) break;
      if (!done.result || done.release === undefined || !(done.result.hitAt >= 0)) continue;
      const at = done.release + done.result.hitAt;
      if (from < at && t >= at) play("bowlPinHit", { volume: 0.12 });
    }
  });
}

// How loud the ball rolls, and how fast, at game time t: on the lane while
// it travels, a little hollower in the gutter, nothing once it drops away.
function bowlingRoll(turn, t) {
  const r = turn?.result;
  if (!r || turn.release === undefined || t < turn.release) return { level: 0, rate: 1 };
  const ms = t - turn.release;
  const end = r.pitAt >= 0 ? r.pitAt : r.endMs;
  if (ms >= end) return { level: 0, rate: 1 };
  const a = pathAt(r.ballPath, ms);
  const b = pathAt(r.ballPath, ms + 50);
  const speed = a && b ? Math.hypot(b.x - a.x, b.z - a.z) / 0.05 : 0;
  const gutter = a && a.y < BALL_R - 0.02;
  const fadeIn = Math.min(1, ms / 120);
  const fadeOut = Math.min(1, (end - ms) / 200);
  const level = Math.min(1, speed / 8) * fadeIn * fadeOut * (gutter ? 0.7 : 1);
  return { level, rate: (gutter ? 0.85 : 1) * (0.75 + 0.35 * Math.min(1, speed / 8)) };
}

function hudText(id, text) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}

function updateHud(state, frame, t) {
  const board = boardAt(state, t);
  const { turn, phase } = frame;
  const party = Boolean(S.lanes);
  $("scoreboard").classList.toggle("hidden", party);
  $("laneBoard").classList.toggle("hidden", !party);
  if (party) laneBoard(state, frame, t);
  else {
    hudText("sbMode", `${DIFFICULTIES[state.settings.difficulty].label}, ${lengthLabel(S.game, state.settings.length)}`);
    hudText("sbName0", nameOf(0));
    hudText("sbName1", nameOf(1));
    hudText("sbScore0", String(board.scores[0]));
    hudText("sbScore1", String(board.scores[1]));
    $("sbLeft").classList.toggle("up", turn?.player === 0 && phase !== "over");
    $("sbRight").classList.toggle("up", turn?.player === 1 && phase !== "over");
  }

  let banner = "";
  if (turn && phase !== "over" && !(state.over && t >= state.over.at)) {
    const live = S.screen === "playing";
    if (party) {
      const seat = seatOf(state, turn.player);
      const watching = !live || S.view !== S.myLane;
      const where = S.lanes.length > 1 && watching ? `, lane ${S.view + 1}` : "";
      if (live && S.local && phase === "intro") banner = `${nameOf(seat)} to shoot`;
      else if (live && !S.local && seat === S.me) banner = "Your turn";
      else banner = `${possessive(nameOf(seat))} turn${where}`;
    } else {
      const local = state.settings.mode === "local";
      const keeping = turn.input === "keep";
      const who = keeping ? turn.keeper : turn.player;
      const mine = live && !local && S.mine[who];
      if (keeping) banner = mine ? "You in goal" : `${nameOf(who)} in goal`;
      else if (live && local && phase === "intro") banner = `${nameOf(who)} to shoot`;
      else banner = mine ? "Your turn" : `${possessive(nameOf(who))} turn`;
    }
  }
  hudText("turnBanner", banner);
  // The chip over the view: who it follows (tap to stop), or the way back to
  // this device's own lane while its game is still on.
  const mineState = myState();
  const away = party && S.myLane >= 0 && S.view !== S.myLane && S.screen !== "shared" && !(mineState?.over && t >= mineState.over.at);
  const following = party && S.follow >= 0;
  const chipText = following ? `Following ${nameOf(S.follow)} \u00d7` : away ? "Back to your lane" : "";
  hudText("backLaneChip", chipText);
  $("backLaneChip").classList.toggle("hidden", !chipText);
  $("backLaneChip").setAttribute("aria-label", following ? `Stop following ${nameOf(S.follow)}` : "Back to your lane");

  const cond = turn?.cond;
  if (cond) {
    // Indoors at the alley there is no wind to read.
    $("windChip").classList.toggle("gone", S.game === "bowling");
    hudText("windText", `Wind ${cond.wind.speed.toFixed(1)} m/s`);
    $("windArrow").style.setProperty("--wind-deg", `${windDegrees(cond.wind)}deg`);
    hudText("nerveText", `${cond.bpm} bpm`);
    $("nerveChip").style.setProperty("--bpm", String(cond.bpm));
    $("nerveChip").classList.toggle("high", cond.pressure >= 0.6);
    $("windChip").classList.remove("hidden");
    $("nerveChip").classList.remove("hidden");
    hudText("roundChip", S.game === "bowling" ? `${turn.label}, ${cond.lb} lb` : turn.label);
    // The rain, and what it does: the surfaces are slippery.
    const w = cond.weather;
    const wet = Boolean(cond.wet);
    $("weatherChip").classList.toggle("hidden", !wet);
    if (wet) {
      const storm = w.kind === "storm";
      hudText("weatherText", storm ? "Storm, slippery" : "Rain, slippery");
      $("weatherChip").classList.toggle("storm", storm);
      const icon = $("weatherIcon");
      if (icon.getAttribute("data-icon") !== (storm ? "storm" : "rain")) {
        icon.setAttribute("data-icon", storm ? "storm" : "rain");
        hydrateIcons($("weatherChip"));
      }
      $("weatherChip").title = `${w.label}: the ball skids, hands slip and nerves rise`;
    }
  } else {
    $("windChip").classList.add("hidden");
    $("nerveChip").classList.add("hidden");
    $("weatherChip").classList.add("hidden");
    hudText("roundChip", "");
  }

  // The shot clock, counting down through a person's aim.
  const clock = state.settings.clock;
  let clockText = "";
  if (clock && turn && turn.input && turn.input !== "keep" && phase === "aim" && turn.release === undefined) {
    const left = Math.max(0, clock * 1000 - (t - turn.aimStart));
    clockText = `${(left / 1000).toFixed(1)} s`;
    $("clockChip").classList.toggle("warn", left < 1500);
  } else $("clockChip").classList.remove("warn");
  hudText("clockChip", clockText);

  renderTally(state, turn, t);
}

// A bowling party's board: who is on the lane showing, and (with more than
// one lane) everyone's rank, as the scores stood at game time t.
function laneBoard(state, frame, t) {
  const lane = S.lanes[S.view];
  const board = boardAt(state, t);
  const up = frame.phase !== "over" && frame.turn && !(state.over && t >= state.over.at) ? frame.turn.player : -1;
  const count = S.lanes.length;
  const length = lengthLabel(S.game, state.settings.length);
  hudText("lbMode", `${count > 1 ? `Lane ${S.view + 1} of ${count}, ` : ""}${DIFFICULTIES[state.settings.difficulty].label}, ${length}`);
  const own = (seat) => (S.local ? S.screen !== "shared" : seat === S.me);
  const players = lane.seats
    .map((seat, k) => `<li class="lb-p${k === up ? " up" : ""}${own(seat) ? " me" : ""}"><span class="lb-name">${escapeHtml(nameOf(seat))}</span><span class="lb-score">${board.scores[k] ?? 0}</span></li>`)
    .join("");
  const list = $("lbPlayers");
  if (list.dataset.html !== players) {
    list.dataset.html = players;
    list.innerHTML = players;
  }
  const many = count > 1;
  $("lbToggle").classList.toggle("hidden", !many);
  const open = many && (S.standingsOpen ?? window.innerWidth >= 900);
  $("lbToggle").setAttribute("aria-expanded", String(open));
  $("lbStandings").classList.toggle("hidden", !open);
  if (!open) return;
  const rows = standings(S.lanes, t)
    .map((r) => `<li><button type="button" class="st-btn${own(r.player) ? " me" : ""}${r.lane === S.view ? " here" : ""}${r.player === S.follow ? " following" : ""}" data-seat="${r.player}" aria-pressed="${r.player === S.follow}" title="Follow ${escapeHtml(nameOf(r.player))}"><span class="st-rk">${r.rank}</span><span class="st-nm">${escapeHtml(nameOf(r.player))}</span><span class="st-ln">L${r.lane + 1}</span><span class="st-sc">${r.score}</span></button></li>`)
    .join("");
  const table = $("lbStandings");
  if (table.dataset.html !== rows) {
    table.dataset.html = rows;
    table.innerHTML = rows;
  }
}

function renderTally(state, turn, t) {
  const el = $("tally");
  if (!turn) {
    if (el.innerHTML) el.innerHTML = "";
    return;
  }
  const items = [];
  if (S.game === "bowling") {
    // The shooter's scoresheet: each frame's marks, the latest five.
    const board = boardAt(state, t);
    const p = turn.player;
    const frames = board.frames?.[p] ?? [];
    frames.forEach((f, k) => {
      if (!f.length) return;
      const text = marks(f, k === board.count - 1).join(" ");
      items.push(`<li class="p${p}">${escapeHtml(text)}</li>`);
    });
    const html = items.slice(-5).join("");
    if (el.innerHTML !== html) el.innerHTML = html;
    return;
  }
  for (const done of state.turns) {
    if (done.impact > t) break;
    const same = S.game === "darts" ? done.round === turn.round && done.player === turn.player : S.game === "kicks" ? true : done.round === turn.round;
    if (!same) continue;
    const r = done.result;
    let text;
    if (S.game === "archery") text = r.none ? "-" : r.x ? "X" : r.ring ? String(r.ring) : "M";
    else if (S.game === "darts") text = r.bust ? "Bust" : r.bed.label === "Off the board" || r.bed.ring === "miss" ? "0" : r.bed.label;
    else if (S.game === "hoops") text = r.made ? String(r.points) : "0";
    else text = r.goal ? "Goal" : r.saved ? "Saved" : "Miss";
    items.push(`<li class="p${done.player}">${escapeHtml(text)}</li>`);
  }
  const html = (S.game === "kicks" ? items.slice(-10) : items).join("");
  if (el.innerHTML !== html) el.innerHTML = html;
}

function hint(state, frame) {
  const { turn, phase } = frame;
  if (S.screen !== "playing" || !turn || turn !== state.next || !ownsPending(turn) || phase !== "aim") return "";
  if (S.sentShot === turn.i) return "";
  if (turn.input === "keep") return S.controls.keepHint;
  // Only until the first shot of the match.
  return state.turns.some((d) => d.human && (S.lanes ? isMineK(d.player) : S.mine[d.player])) ? "" : S.controls.hint;
}

// The ink canvas follows the window, at the device's pixel density.
const ink = $("ink");
const inkCtx = ink.getContext("2d");
let inkShown = true;
function setInk(on) {
  if (on === inkShown) return;
  inkShown = on;
  ink.style.visibility = on ? "visible" : "hidden";
}

function sizeInk() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  ink.width = Math.round(window.innerWidth * dpr);
  ink.height = Math.round(window.innerHeight * dpr);
  inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/* ---- a bowling party's other lanes ---- */

// Each lane other than the one showing is a tile: a small 2D canvas the
// scene paints that lane into (js/scene.js, as info.minis), with the
// lane's number, who is bowling and the scores laid over it as text. The
// strip sits outside the stage, so touching a tile never aims.
const TILE_W = 116;
const TILE_H = 80;
const tiles = { list: [] };

function buildTiles(count) {
  const strip = $("miniStrip");
  strip.textContent = "";
  tiles.list = [];
  strip.classList.add("hidden");
  if (count < 2) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (let lane = 0; lane < count; lane++) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "mini";
    el.dataset.lane = String(lane);
    el.setAttribute("aria-label", `Watch lane ${lane + 1}`);
    const canvas = document.createElement("canvas");
    canvas.className = "mini-canvas";
    canvas.width = Math.round(TILE_W * dpr);
    canvas.height = Math.round(TILE_H * dpr);
    canvas.setAttribute("aria-hidden", "true");
    const tag = document.createElement("span");
    tag.className = "mini-lane";
    tag.textContent = `Lane ${lane + 1}`;
    const who = document.createElement("span");
    who.className = "mini-who";
    const scores = document.createElement("span");
    scores.className = "mini-scores";
    const cap = document.createElement("span");
    cap.className = "mini-cap";
    cap.append(who, scores);
    el.append(canvas, tag, cap);
    strip.append(el);
    tiles.list.push({ lane, el, canvas, who, scores, text: "", live: false });
  }
}

function showStrip(on) {
  $("miniStrip").classList.toggle("hidden", !on || tiles.list.length === 0);
}

// Beside the result panel on a wide screen, above it on a narrow one, so
// the tiles are never under it.
function placeStrip() {
  const strip = $("miniStrip");
  const sheet = S.screen === "result" || S.screen === "shared";
  strip.classList.toggle("by-sheet", sheet);
  let left = "";
  let bottom = "";
  if (sheet) {
    const r = $("result").getBoundingClientRect();
    if (window.innerWidth >= 900) left = `${Math.round(r.right + 14)}px`;
    else bottom = `${Math.max(0, Math.round(window.innerHeight - r.top + 8))}px`;
  }
  if (strip.style.getPropertyValue("--strip-left") !== left) strip.style.setProperty("--strip-left", left);
  if (strip.style.getPropertyValue("--strip-bottom") !== bottom) strip.style.setProperty("--strip-bottom", bottom);
}

function updateTiles(t) {
  const on = S.lanes.length > 1;
  showStrip(on);
  if (!on) return;
  placeStrip();
  $("miniStrip").classList.toggle("no-views", !laneViewsOn);
  for (const tile of tiles.list) {
    const here = tile.lane === S.view;
    tile.el.classList.toggle("hidden", here);
    if (here) continue;
    const lane = S.lanes[tile.lane];
    const st = lane.state;
    const f = frameOf(st, t);
    const done = Boolean(st.over && t >= st.over.at);
    const bowling = Boolean(f.turn) && f.phase !== "over" && !done;
    const board = boardAt(st, t);
    const who = done ? "Finished" : bowling ? nameOf(lane.seats[f.turn.player]) : "";
    const scores = lane.seats.map((seat, k) => `${nameOf(seat)} ${board.scores[k] ?? 0}`).join(" \u00b7 ");
    const text = `${who}|${scores}`;
    if (text !== tile.text) {
      tile.text = text;
      tile.who.textContent = who;
      tile.scores.textContent = scores;
    }
    tile.el.classList.toggle("bowling", bowling && f.phase !== "intro" && f.phase !== "settle");
    tile.el.classList.toggle("mine", tile.lane === S.myLane);
  }
}

// Shows lane `l` big.
function setView(l) {
  if (!S.lanes || l < 0 || l >= S.lanes.length) return;
  S.view = l;
  S.match = S.lanes[l].state;
  if (replay.lanes) replay.setView(l);
}

let glass = null;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(100, Math.max(0, now - (S.lastFrame || now)));
  S.lastFrame = now;
  if (performance.now() > S.callout) show("callout", false);

  let state = S.match;
  let t = 0;
  let from = 0;
  if (S.screen === "playing" && state) {
    from = S.t;
    if (!S.paused) S.t += dt;
    t = S.t;
    if (S.lanes) {
      snapToMyTurn();
      driveLanes();
      steerView(S.t);
    } else driveLive(state);
    state = S.match;
  } else if ((S.screen === "result" || S.screen === "shared") && replay.state) {
    if (S.lanes) steerView(replay.t);
    state = S.lanes ? S.lanes[S.view].state : replay.state;
    const wasPlaying = replay.playing;
    const tick = replay.tick(dt);
    t = tick.to;
    if (wasPlaying && !replay.playing && t >= ((S.lanes ? lanesOver(S.lanes)?.at : state.over?.at) ?? 0)) setFolded(false);
    from = tick.jump ? t : tick.from;
  } else {
    inkCtx.clearRect(0, 0, ink.width, ink.height);
    setInk(false);
    showStrip(false);
    setRain(0);
    // The glass copies the picture in the same task as it is drawn.
    if (S.world && render({ state: null, t: now, turn: null, phase: "over", since: 0, aim: null })) glass?.frame(now);
    return;
  }

  const fr = frameOf(state, t);
  const turn = fr.turn;
  let aim = null;
  if (turn && (fr.phase === "aim" || fr.phase === "intro")) {
    const own = S.screen === "playing" && turn === state.next && ownsPending(turn);
    const other = S.screen === "playing" && turn === state.next && !own ? (S.lanes ? S.laneLive[S.view] ?? null : S.remoteLive) : null;
    aim = S.controls.view(turn, Math.max(0, t - turn.aimStart), ctxFor(state, turn), state, own, other);
  }
  const info = { state, t, turn, phase: fr.phase, since: fr.since, aim, preview: turn === state.next ? S.keepPreview : null, dt };
  if (S.lanes) addLanesInfo(info, fr, aim, t);

  // Sounds and callouts as moments pass, played forwards only.
  //
  // A shot played live goes into the match a moment after it was let go:
  // its release is stamped to the millisecond nearest the clock, which as
  // often as not is just behind it, and a friend's comes over the network
  // later still. So a turn new since the last frame is heard from a
  // little way back (from the whistle on, for a kick the keeper waited
  // on, so the whistle is not blown twice).
  const live = S.screen === "playing";
  const fresh = live ? Math.min(S.heard[S.lanes ? S.view : 0] ?? 0, state.turns.length) : Infinity;
  if (t > from) {
    for (let k = Math.max(0, Math.min(fresh, turnAt(state, from) - 1)); k < state.turns.length; k++) {
      const done = state.turns[k];
      if (done.start > t) break;
      const since = k >= fresh ? Math.min(from, Math.max(done.input === "keep" ? done.aimStart + 200 : done.start, from - CATCH_UP_MS)) : from;
      soundsAt(done, t, since, state);
    }
    // The turn still waiting on a person: the whistle before the bot's kick.
    if (live && state.next?.input === "keep") soundsAt(state.next, t, from, state);
    // And the rails rising for a person's ball, which is not played yet.
    if (live && S.game === "bowling" && state.next) railsUp(state, state.next, t, from);
    if (S.lanes) distantSounds(t, from);
  }
  if (live) {
    if (S.lanes) S.lanes.forEach((lane, l) => (S.heard[l] = lane.state.turns.length));
    else S.heard[0] = state.turns.length;
  }
  // The heart, heard when it races on a person's own shot.
  if (S.screen === "playing" && turn && turn === state.next && ownsPending(turn) && fr.phase === "aim" && turn.cond.pressure >= 0.45) {
    if (now - S.lastBeat > 60000 / turn.cond.bpm) {
      S.lastBeat = now;
      heartbeat(Math.min(1, turn.cond.pressure));
    }
  }
  setWind(turn ? turn.cond.windRatio : 0);
  if (S.game === "bowling") {
    const roll = bowlingRoll(fr.phase === "flight" || fr.phase === "settle" ? turn : null, t);
    setRoll(replay.playing || S.screen === "playing" ? roll.level : 0, roll.rate);
  } else setRoll(0);
  // The rain under it all, and each thunderclap as long after its flash
  // as the sound takes to cover the distance.
  const weather = state.weather;
  setRain(weather?.kind === "storm" ? 1 : weather?.kind === "rain" ? 0.55 : 0);
  if (weather?.wet && t > from && t - from < 1000) {
    for (const s of thunderBetween(weather, state.seedNum, from, t)) thunder(s.km, (s.shape % 1000) / 1000);
  }

  updateHud(state, fr, t);
  if (S.lanes) updateTiles(t);
  const h = hint(state, fr);
  hudText("tapHint", h);
  show("tapHint", Boolean(h));

  // A picture asked for: drawn at 4K and copied first, then the frame is
  // drawn over it as usual, which is all that reaches the screen.
  if (S.shotWanted && (S.screen === "result" || S.screen === "shared")) captureShot(info);
  if (render(info)) glass?.frame(now);
  inkCtx.clearRect(0, 0, ink.width, ink.height);
  // Hidden when it has nothing on it, which also makes sure the cleared
  // canvas never lingers on screen.
  setInk(Boolean(S.world?.ink?.(inkCtx, info)));

  if (S.screen === "playing") {
    const over = S.lanes ? lanesOver(S.lanes) : S.match.over;
    if (over && S.t >= over.at + 200) endMatch();
  }
}

// Each lane's players' names, for the monitors over the lanes: the same
// arrays frame to frame, so the scene redraws a board only when they change.
const laneNames = { lanes: null, names: null, list: [] };
function namesOnLanes() {
  if (laneNames.lanes !== S.lanes || laneNames.names !== S.names) {
    laneNames.lanes = S.lanes;
    laneNames.names = S.names;
    laneNames.list = S.lanes.map((lane) => lane.seats.map((seat) => nameOf(seat)));
  }
  return laneNames.list;
}

// The scene's view of every lane, and the tiles for the ones not showing.
function addLanesInfo(info, fr, aim, t) {
  const playing = S.screen === "playing";
  const names = namesOnLanes();
  info.lanes = S.lanes.map((lane, l) => {
    if (l === S.view) return { lane: l, state: lane.state, turn: fr.turn, phase: fr.phase, since: fr.since, aim, names: names[l] };
    const f = frameOf(lane.state, t);
    let a = null;
    if (f.turn && (f.phase === "aim" || f.phase === "intro")) {
      const own = playing && f.turn === lane.state.next && ownsPending(f.turn);
      const other = playing && f.turn === lane.state.next && !own ? S.laneLive[l] ?? null : null;
      a = S.controls.view(f.turn, Math.max(0, t - f.turn.aimStart), ctxFor(lane.state, f.turn), lane.state, own, other);
    }
    return { lane: l, state: lane.state, turn: f.turn, phase: f.phase, since: f.since, aim: a, names: names[l] };
  });
  info.laneCount = S.lanes.length;
  info.view = S.view;
  info.mine = S.myLane;
  info.minis = laneViewsOn ? tiles.list.filter((tile) => tile.lane !== S.view).map((tile) => ({ lane: tile.lane, canvas: tile.canvas })) : [];
}

// A bowling party's live play: this device's own turn and its shot clock,
// and on the host the other people's, to play for them if they run out of
// time or are gone. The bots on every lane play themselves, in js/sim.js.
function driveLanes() {
  const st = myState();
  const mine = st?.next;
  if (mine?.input && ownsPending(mine)) {
    if (S.ownTurn !== mine.i) {
      S.ownTurn = mine.i;
      S.controls.begin(mine);
    }
    const ms = S.t - mine.aimStart;
    const clock = st.settings.clock;
    if (S.sentShot !== mine.i && ms >= 0 && clock && ms >= clock * 1000) commit(S.controls.timeout(clock * 1000));
  }
  if (S.party?.role !== "host") return;
  S.lanes.forEach((lane, l) => {
    const turn = lane.state.next;
    if (!turn?.input || ownsPending(turn)) return;
    const ms = S.t - turn.aimStart;
    const clock = lane.state.settings.clock;
    const gone = S.party.present && !S.party.present(lane.seats[turn.player]);
    // The host referees a person who has gone quiet past the shot clock, or
    // whose device is gone and has kept the lane waiting 15 seconds: the
    // ball goes where their hands were last seen, or a soft straight one.
    if (!((clock && ms > clock * 1000 + 2500) || (gone && ms > 15000))) return;
    const shot = S.controls.timeout(clock ? clock * 1000 : Math.round(ms), S.laneLive[l] ?? null);
    if (!shot || feedLane(S.lanes, l, shot).error) return;
    S.record.laneShots[l].push(shot);
    S.laneLive[l] = null;
    S.party.changed?.();
  });
}

// When this device's own turn on its own lane begins, the lane showing
// goes back to it, once for the turn (so a tap away during it stays).
function snapToMyTurn() {
  const turn = myState()?.next;
  if (!turn?.input || !ownsPending(turn) || S.t < turn.start || S.snapped === turn.i) return;
  S.snapped = turn.i;
  S.holdTurn = turn.i;
  if (S.view !== S.myLane) setView(S.myLane);
}

// The lane a seat bowls on, or -1.
const laneOfSeat = (seat) => S.lanes?.findIndex((lane) => lane.seats.includes(seat)) ?? -1;

// Whether this device's own turn still has the view: from when it began
// until its ball has been seen to the end.
function holdingMine(t) {
  if (S.holdTurn < 0 || S.screen !== "playing") return false;
  const done = myState()?.turns[S.holdTurn];
  if (!done || t < done.impact + 1500) return true;
  S.holdTurn = -1;
  return false;
}

// How long until the next ball on a lane is let go, game ms.
function nextBallMs(st, t) {
  const f = frameOf(st, t);
  if (f.turn && (f.phase === "aim" || f.phase === "intro")) return f.turn.release !== undefined ? Math.max(0, f.turn.release - t) : 0;
  const later = st.turns.find((d) => d.start > t);
  if (later) return later.start - t;
  return st.next ? Math.max(0, st.next.start - t) : Infinity;
}

// Where the big view is while it is not this device's own turn: on the
// player being followed, or, for a watcher or a player whose lane is over,
// moved by the auto director to a lane still playing. The director acts
// only once the lane showing is over (so never in a ball's flight), and
// takes the lane whose next ball comes soonest.
function steerView(t) {
  if (!S.lanes || holdingMine(t)) return;
  if (S.follow >= 0) {
    const l = laneOfSeat(S.follow);
    if (l >= 0 && l !== S.view) setView(l);
    return;
  }
  if (S.screen !== "playing" || S.lanes.length < 2) return;
  const mine = myState();
  if (mine && !(mine.over && t >= mine.over.at)) return;
  const cur = S.lanes[S.view].state;
  if (!(cur.over && t >= cur.over.at) || frameOf(cur, t).phase === "flight") return;
  let best = -1;
  let soonest = Infinity;
  S.lanes.forEach((lane, l) => {
    if (l === S.view || (lane.state.over && t >= lane.state.over.at)) return;
    const ms = nextBallMs(lane.state, t);
    if (best < 0 || ms < soonest) {
      best = l;
      soonest = ms;
    }
  });
  if (best >= 0) setView(best);
}

// Follows a seat's lane, or stops if it is the one followed.
function followSeat(seat) {
  S.follow = S.follow === seat ? -1 : seat;
  document.querySelectorAll("#resultStandings [data-seat]").forEach((el) => el.classList.toggle("following", Number(el.dataset.seat) === S.follow));
}

// The person's turn: the shot clock, the keeper's deadline, and the
// keeper's preview of the bot's kick.
function driveLive(state) {
  const turn = state.next;
  if (!turn || !turn.input) return;
  const own = ownsPending(turn);
  if (own && S.ownTurn !== turn.i) {
    S.ownTurn = turn.i;
    S.controls.begin(turn);
    S.keepPreview = turn.input === "keep" ? preview(state, [-1, 0, 0]) : null;
  }
  if (!own || S.sentShot === turn.i) {
    // The other device's keeper turn still shows the kick coming.
    if (turn.input === "keep" && !S.keepPreview) S.keepPreview = preview(state, [-1, 0, 0]);
    // The host referees a guest who has gone quiet past the shot clock:
    // the shot goes where their hands were last seen.
    const clock = state.settings.clock;
    if (S.party?.role === "host" && !own && clock && S.t - turn.aimStart > clock * 1000 + 2500) {
      const shot = S.controls.timeout(clock * 1000, S.remoteLive);
      const out = shot ? feed(state, shot) : { error: "none" };
      if (!out.error) {
        S.record.shots.push(shot);
        S.party.changed?.();
      }
    }
    return;
  }
  const ms = S.t - turn.aimStart;
  if (ms < 0) return;
  const clock = state.settings.clock;
  if (turn.input === "keep") {
    const live = S.controls.live;
    if (live?.tap >= 0 && (!S.keepPreview || S.keepPreview.tapAt !== live.tap)) {
      S.keepPreview = preview(state, [live.tap, Math.round(live.x * 1000), Math.round(live.y * 1000)]);
      if (S.keepPreview) S.keepPreview.tapAt = live.tap;
    }
    // Nobody dived: the kick goes in, or not, without them.
    const flight = S.keepPreview ? pathMs(S.keepPreview.path) : 1500;
    if (live?.tap < 0 && ms > turn.cond.kickMs + Math.min(flight, 1400)) commit([-1, 0, 0]);
    return;
  }
  if (clock && ms >= clock * 1000) commit(S.controls.timeout(clock * 1000));
}

/* ---- the end of a match ---- */

// The seat this device played in an online match, or -1.
function mySeat() {
  if (S.lanes) return S.me;
  return S.mine ? S.mine.indexOf(true) : -1;
}

function scorable() {
  if (!S.ticket) return false;
  // A ranked online match: this device's own seat, once everyone is done.
  if (S.ticket.race) return S.screen === "result" && mySeat() >= 0 && (S.lanes ? lanesOver(S.lanes)?.by === "done" : S.match?.over?.by === "done");
  return S.match?.settings.mode === "bot" && S.match.over?.by === "done";
}

// A late ranked ticket's resend ends with the match screen (js/late-seats.js).
function stopLateSeats() {
  S.late?.stop();
  S.late = null;
  if (S.party) S.party.lateTicket = null;
}

function endMatch() {
  const state = S.match;
  S.screen = "result";
  show("playControls", false);
  show("tapHint", false);
  S.controls?.cancel();
  S.holdTurn = -1;
  // A ranked online match is reported by its host alone: the host's record is
  // the match, and its map of seats binds each guest's result. A guest's own
  // ticket is used only when it submits.
  if (S.ticket && !S.ticket.race) S.finishing = api.finish(S.ticket.id, S.record).catch(() => null);
  else if (S.ticket && S.party?.role === "host") {
    const record = JSON.parse(JSON.stringify(S.record)); // as reported: a late ticket's report must match it exactly
    const seats = S.party.seatTickets?.() ?? {};
    const party = S.party;
    S.finishing = api.finish(S.ticket.id, record, seats).then(
      (out) => {
        // Only while this match is still on screen.
        if (S.party === party && S.screen === "result" && party.lateTicket !== undefined) {
          stopLateSeats();
          S.late = createLateSeats({ id: S.ticket.id, record, seats, seatTickets: () => party.seatTickets?.(), send: (id, rec, map) => api.finish(id, rec, map) });
          party.lateTicket = () => S.late?.ticket();
        }
        return out;
      },
      () => null,
    );
  }
  S.party?.ended?.();
  S.playedAt = Date.now();
  if (S.lanes) {
    showLanesResult({ live: true });
    return;
  }
  showResult(state, { live: true });
}

// A bowling party's result: the standings, this device's place, and the
// replay of every lane. `shared` is set for a replay from a link, where
// nobody is "you".
function showLanesResult({ shared = null } = {}) {
  sheets("result");
  show("hud", true);
  const over = lanesOver(S.lanes);
  const table = standings(S.lanes);
  const top = table.filter((row) => row.rank === 1);
  const mine = !shared && !S.local ? table.find((row) => row.player === S.me) : null;
  let title;
  if (shared) title = "Replay";
  else if (over.by === "quit") title = "Stopped";
  else if (top.length > 1) title = "A tie for first";
  else if (mine?.rank === 1) title = "You win";
  else title = `${nameOf(top[0].player)} wins`;
  $("resultTitle").textContent = title;
  const place = mine && over.by !== "quit" ? `You came ${ordinal(mine.rank)} of ${table.length}. ` : "";
  $("resultReason").textContent = `${place}${lanesEndLine()}`;

  // The standings, best first.
  const head = `<div class="st-row st-head" role="row"><span role="columnheader">#</span><span role="columnheader">Player</span><span role="columnheader">Lane</span><span role="columnheader">Score</span><span role="columnheader" title="Strikes and spares">X and /</span></div>`;
  const rows = table.map((row) => {
    const turns = S.lanes[row.lane].state.turns.filter((d) => d.player === row.k);
    const own = shared ? false : S.local ? true : row.player === S.me;
    return `<div class="st-row st-follow${own ? " me" : ""}${row.player === S.follow ? " following" : ""}" role="row" tabindex="0" data-seat="${row.player}" title="Follow ${escapeHtml(nameOf(row.player))}"><span role="cell">${row.rank}</span><span class="st-who" role="cell">${escapeHtml(nameOf(row.player))}</span><span role="cell">${row.lane + 1}</span><span role="cell">${row.score}</span><span role="cell">${turns.filter((d) => d.result.strike).length} and ${turns.filter((d) => d.result.spare).length}</span></div>`;
  });
  $("resultStandings").innerHTML = head + rows.join("");
  show("resultStandings", true);

  // Your own breakdown; in a replay from a link, nobody's.
  const seat = shared ? -1 : S.local ? 0 : S.me;
  show("resultScoreLine", seat >= 0);
  show("breakdown", seat >= 0);
  show("newBest", false);
  if (seat >= 0) {
    const row = table.find((r) => r.player === seat);
    const result = row.rank === 1 ? (top.length > 1 ? "draw" : "win") : "lose";
    const s = S.lanes[row.lane].state.settings;
    const score = matchScore(S.lanes[row.lane].state.points[row.k], { difficulty: s.difficulty, length: s.length, result });
    $("resultScore").textContent = `${fmt(score)} points`;
    renderLanesBreakdown(row, result);
  }
  $("seedCode").textContent = S.lanes[0].state.seed;
  $("copySeedLabel").textContent = "Copy";
  $("againLabel").textContent = shared ? "Play this game" : "Play again";
  $("shareLabel").textContent = "Share replay";
  renderScoring(shared);

  // The replay shows every lane, starting on this device's own.
  const first = S.follow >= 0 ? laneOfSeat(S.follow) : S.myLane >= 0 ? S.myLane : S.watcher ? S.view : 0;
  setView(first >= 0 ? first : 0);
  replay.load(S.lanes[0].state, S.lanes);
  replay.setView(S.view);
  setFolded(false);
  $("resultTitle").focus({ preventScroll: true });
  if (getSettings().auto_replay || shared) setTimeout(() => replay.lanes === S.lanes && startReplay(), OVERVIEW_MS);
}

// The rows under a bowler's score: what made it, on their own lane.
function renderLanesBreakdown(row, result) {
  const st = S.lanes[row.lane].state;
  const s = st.settings;
  const mine = st.turns.filter((d) => d.player === row.k);
  const player = S.record.players[row.player];
  const rows = [];
  if (S.local) rows.push(["Player", nameOf(row.player)]);
  rows.push(["Place", `${ordinal(row.rank)} of ${S.record.players.length}`]);
  rows.push(["Shot points", fmt(st.points[row.k])]);
  rows.push(["Difficulty", `${DIFFICULTIES[s.difficulty].label}, ${DIFFICULTIES[s.difficulty].percent}%`]);
  rows.push(["Length", `${lengthLabel(S.game, s.length)}, ${LENGTHS[s.length].percent}%`]);
  rows.push(["Shot clock", `${CLOCKS[s.clock].label}, ${CLOCKS[s.clock].percent}%`]);
  if (result === "win") rows.push(["Win", "+25%"]);
  if (result === "draw") rows.push(["Draw", "+10%"]);
  rows.push(["Bowling score", String(row.score)]);
  rows.push(["Strikes and spares", `${mine.filter((d) => d.result.strike).length} and ${mine.filter((d) => d.result.spare).length}`]);
  rows.push(["Ball", `${BALL_LB[player.level]} lb`]);
  if (player.bumpers) rows.push(["Gutter guide", "Up, 8 a pin"]);
  rows.push(["Fastest heart", `${Math.max(0, ...mine.map((d) => d.cond.bpm))} bpm`]);
  $("breakdown").innerHTML = rows.map(([k, v]) => `<div class="breakdown-row"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("");
}

function showResult(state, { live = false, shared = null } = {}) {
  sheets("result");
  show("hud", true);
  show("resultStandings", false);
  show("resultScoreLine", !S.watcher);
  show("breakdown", !S.watcher);
  const r = resultFor(state, 0);
  const versus = state.settings.mode === "bot";
  const me = S.mine[1] && !S.mine[0] ? 1 : 0;
  const mine = resultFor(state, me);
  let title;
  if (shared) title = "Replay";
  else if (state.over.by === "quit") title = "Stopped";
  else if (state.settings.mode === "local" || S.watcher) title = r === "draw" ? "A draw" : `${nameOf(state.over.winner)} wins`;
  else title = mine === "win" ? "You win" : mine === "draw" ? "A draw" : versus ? "The bot wins" : `${nameOf(1 - me)} wins`;
  $("resultTitle").textContent = title;
  $("resultReason").textContent = endLine(state);

  const score = scoreOf(state, me);
  $("resultScore").textContent = `${fmt(score)} points`;
  const best = live && versus && !S.watcher && state.over.by === "done" && saveBest(S.game, score);
  show("newBest", Boolean(best));
  if (!S.watcher) renderBreakdown(state, me);
  $("seedCode").textContent = state.seed;
  $("copySeedLabel").textContent = "Copy";
  $("againLabel").textContent = shared ? "Play this game" : "Play again";
  $("shareLabel").textContent = "Share replay";
  renderScoring(shared);

  replay.load(state);
  setFolded(false);
  $("resultTitle").focus({ preventScroll: true });
  if (getSettings().auto_replay || shared) setTimeout(() => replay.state === state && startReplay(), OVERVIEW_MS);

  if (live && scorable() && getSettings().auto_submit && getSettings().name) submit(getSettings().name);
}

// On a narrow screen the panel would cover the play, so it folds down to
// its title and the replay's controls while the replay runs.
function setFolded(folded) {
  $("result").classList.toggle("folded", folded);
  $("foldBtn").setAttribute("aria-expanded", String(!folded));
  $("foldBtn").setAttribute("aria-label", folded ? "Show the panel" : "Hide the panel");
}

function startReplay() {
  replay.start();
  if (window.innerWidth < 900) setFolded(true);
}

function renderBreakdown(state, p) {
  const pts = pointsAt(state, Infinity)[p];
  const rows = [];
  const mineTurns = state.turns.filter((d) => d.player === p && d.human !== false);
  const s = state.settings;
  rows.push(["Shot points", fmt(pts)]);
  rows.push(["Difficulty", `${DIFFICULTIES[s.difficulty].label}, ${DIFFICULTIES[s.difficulty].percent}%`]);
  rows.push(["Length", `${lengthLabel(S.game, s.length)}, ${LENGTHS[s.length].percent}%`]);
  rows.push(["Shot clock", `${CLOCKS[s.clock].label}, ${CLOCKS[s.clock].percent}%`]);
  const r = resultFor(state, p);
  if (r === "win") rows.push(["Win", "+25%"]);
  if (r === "draw") rows.push(["Draw", "+10%"]);
  if (s.game === "bowling") {
    const board = state.turns.at(-1)?.board;
    if (board) rows.push(["Bowling score", String(board.scores[p])]);
    const mine = state.turns.filter((d) => d.player === p);
    rows.push(["Strikes and spares", `${mine.filter((d) => d.result.strike).length} and ${mine.filter((d) => d.result.spare).length}`]);
    rows.push(["Ball", `${BALL_LB[s.difficulty]} lb`]);
    if (s.bumpers) rows.push(["Gutter guide", "Up, 8 a pin"]);
  } else {
    const strongest = Math.max(0, ...mineTurns.map((d) => d.cond.wind.speed));
    rows.push(["Strongest wind", `${strongest.toFixed(1)} m/s`]);
  }
  const fastest = Math.max(0, ...mineTurns.map((d) => d.cond.bpm));
  rows.push(["Fastest heart", `${fastest} bpm`]);
  if (state.weather?.wet) rows.push(["Weather", `${state.weather.label}, slippery`]);
  $("breakdown").innerHTML = rows.map(([k, v]) => `<div class="breakdown-row"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("");
}

function renderScoring(shared) {
  show("submitted", false);
  $("submitMsg").textContent = "";
  if (shared) {
    show("submitForm", false);
    show("notScored", true);
    $("notScored").textContent = shared.verified
      ? `Checked by the leaderboard${shared.name ? `, played by ${shared.name}` : ""}.`
      : `${shared.name ? `Played by ${shared.name}. ` : ""}Not checked by the leaderboard: the score is worked out from the shots.`;
    return;
  }
  const ok = scorable();
  show("submitForm", ok);
  show("notScored", !ok);
  if (ok) $("nameInput").value = getSettings().name ?? "";
  else $("notScored").textContent = (S.lanes ? lanesOver(S.lanes)?.by : S.match?.over?.by) === "quit" ? "Stopped part way, so it is not scored." : S.unscored ?? "Not added to the leaderboard.";
}

async function submit(name) {
  if (S.submitted || !scorable()) return;
  const msg = $("submitMsg");
  $("submitBtn").disabled = true;
  msg.textContent = "Adding...";
  try {
    await S.finishing;
    // A ranked online match: the host's device may still be reporting its
    // end, which makes the server ask for a moment.
    let out;
    for (let tries = 0; ; tries++) {
      try {
        out = await api.submit(S.ticket.id, S.record, name);
        break;
      } catch (err) {
        if (err.code !== "host_pending" || tries >= 10) throw err;
        msg.textContent = "Waiting for the host's device...";
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    S.submitted = true;
    saveSettings({ name: out.name });
    show("submitForm", false);
    show("submitted", true);
    $("submittedText").textContent = `${out.board === "online" ? "Added to the Online board as" : "Added as"} ${out.name}: ${fmt(out.score)} points. Best ${fmt(out.best_score)}, ranked ${out.rank}. Total ${fmt(out.total)} over ${out.matches} matches, ranked ${out.total_rank}.`;
    msg.textContent = "";
  } catch (err) {
    msg.textContent = err.code === "offline" ? "Adding a match needs a connection. Try again once you are back online." : err.message || "That did not go through.";
  } finally {
    $("submitBtn").disabled = false;
  }
}

/* ---- sharing ---- */

function longLink(record) {
  return `${location.origin}/?watch=${packRecord(record)}`;
}

async function shareReplay() {
  const record = replay.state ? S.shared?.record ?? S.record : null;
  if (!record) return;
  const label = $("shareLabel");
  label.textContent = "Making a link...";
  let url = longLink(record);
  try {
    let body;
    if (S.shared?.id) body = null;
    else if (S.ticket && !S.ticket.race && scorable()) {
      await S.finishing;
      body = { game_id: S.ticket.id, name: S.submitted ? getSettings().name : null };
    } else body = { record, name: S.names?.[0] && S.match?.settings.mode === "bot" ? getSettings().name : null, played_at: new Date().toISOString() };
    if (S.shared?.id) url = `${location.origin}/r/${S.shared.id}`;
    else {
      const out = await api.createReplay(body);
      url = `${location.origin}/r/${out.id}`;
    }
  } catch {
    // Offline, or the API would not take it: the long link carries it all.
  }
  const title = `uwuShooty ${GAMES[record.game].label} replay`;
  try {
    if (navigator.share) {
      await navigator.share({ title, url });
      label.textContent = "Share replay";
      return;
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      label.textContent = "Share replay";
      return;
    }
  }
  label.textContent = (await copyText(url)) ? "Link copied" : "Could not copy";
  setTimeout(() => (label.textContent = "Share replay"), 2000);
}

// A replay from a link: the match played back, nothing to submit.
export async function openShared({ record, state, lanes = null, name = null, verified = false, id = null, playedAt = null }) {
  leaveMatch();
  S.game = record.game;
  const world = await useWorld(S.game);
  if (!world) {
    show("noWebgl", true);
    return;
  }
  S.world = world;
  S.controls = createControls(S.game, world);
  stopLateSeats();
  S.party = null;
  S.watcher = false;
  S.record = record;
  S.ticket = null;
  S.mine = [true, false];
  S.shared = { record, name, verified, id };
  S.playedAt = playedAt;
  S.heard = [];
  S.laneLive = {};
  if (lanes) {
    // A bowling party: every lane, the first showing, and nobody is "you".
    S.lanes = lanes;
    S.local = false;
    S.me = -1;
    S.myLane = -1;
    S.myK = -1;
    S.view = 0;
    S.matchSettings = null;
    S.match = lanes[0].state;
    S.names = record.names ?? record.players.map((_, k) => `Player ${k + 1}`);
    buildTiles(lanes.length);
    S.screen = "shared";
    showLanesResult({ shared: S.shared });
    return;
  }
  S.match = state;
  S.names = record.names ?? [name ?? "Player", "Bot"];
  S.screen = "shared";
  showResult(state, { shared: S.shared });
}

/* ---- a picture of the replay ---- */

// The canvas holds the scene and nothing else: the scoreboard, the panels
// and the buttons are HTML over it, so a copy of the canvas is the picture
// without them. It is drawn at 4K, 3840 pixels along the longer side,
// whatever the screen, in the graphics quality picked, and js/shot.js
// puts the player's name, the match and the site along the bottom. A 4K
// draw with High's post-processing briefly takes a lot of GPU memory, so
// it is held to 4K UHD's pixel count in all, and to about 6 megapixels on
// a phone, where running out loses the game's graphics. After stack-game.
const SHOT_LONG = 3840;
const SHOT_MAX_PIXELS = 3840 * 2160;
const SHOT_MAX_PIXELS_PHONE = 6e6;

async function takeShot() {
  if (!S.world || S.shotWanted || $("rpShot").disabled || !replay.state) return;
  $("rpShot").disabled = true;
  // The band is laid out in the same moment as the draw, so its font and
  // icon have to be in hand first.
  await prepareShot();
  S.shotWanted = true;
}

function captureShot(info) {
  S.shotWanted = false;
  const phone = matchMedia("(pointer: coarse)").matches;
  const words = shotInfo();
  let plan = null;
  const picture = capture(info, { long: SHOT_LONG, maxPixels: phone ? SHOT_MAX_PIXELS_PHONE : SHOT_MAX_PIXELS }, (w, h) => (plan = shotLayout(w, h, words)).bandH);
  (async () => {
    if (!picture) throw new Error("no picture");
    caption(picture, plan);
    await saveShot(picture, GAMES[S.game].label);
    toast(`Picture saved, ${picture.width} × ${picture.height}.`);
  })()
    .catch((err) => {
      console.error(err);
      toast("Could not take the picture.");
    })
    .finally(() => ($("rpShot").disabled = false));
}

// What the band along the bottom says: the finished match, whatever
// moment of the replay is showing, and the player's set name.
function shotInfo() {
  const st = replay.state;
  const s = st.settings;
  const shared = S.screen === "shared";
  if (S.lanes) {
    const top = standings(S.lanes).filter((row) => row.rank === 1);
    const quit = lanesOver(S.lanes)?.by === "quit";
    return {
      name: (shared ? S.shared?.name : S.watcher ? "" : S.me >= 0 ? nameOf(S.me) : nameOf(0)) || "",
      title: quit ? "Stopped part way" : top.length > 1 ? `A tie for first at ${top[0].score}` : `${nameOf(top[0].player)} won with ${top[0].score}`,
      score: null,
      game: GAMES[s.game].label,
      difficulty: DIFFICULTIES[s.difficulty].label,
      length: `${lengthLabel(s.game, s.length)}, ${S.record.players.length} players on ${S.lanes.length} ${S.lanes.length === 1 ? "lane" : "lanes"}`,
      weather: "",
      seed: st.seed,
      playedAt: S.playedAt ?? null,
    };
  }
  const me = S.mine?.[1] && !S.mine?.[0] ? 1 : 0;
  const board = st.turns.at(-1)?.board;
  const scores = board ? `${board.scores[me]} to ${board.scores[1 - me]}` : "";
  const r = resultFor(st, me);
  const other = s.mode === "bot" ? "the bot" : nameOf(1 - me);
  let title;
  if (st.over?.by === "quit") title = `Stopped at ${scores}`;
  else if (s.mode === "local" || S.watcher) title = r === "draw" ? `A draw, ${scores}` : `${nameOf(st.over.winner)} won, ${scores}`;
  else title = `${r === "win" ? "Won" : r === "draw" ? "Drew" : "Lost"} ${scores} against ${other}`;
  const name = shared ? S.shared?.name ?? (s.mode === "bot" ? "" : nameOf(0)) : s.mode === "bot" ? getSettings().name ?? "" : S.watcher ? "" : nameOf(me);
  return {
    name: name || "",
    title,
    score: s.mode === "bot" ? scoreOf(st, 0) : null,
    game: GAMES[s.game].label,
    difficulty: DIFFICULTIES[s.difficulty].label,
    length: lengthLabel(s.game, s.length),
    weather: st.weather?.wet ? st.weather.label : "",
    seed: st.seed,
    playedAt: S.playedAt ?? null,
  };
}

/* ---- wiring ---- */

// Play the bot from the settings panel, on the typed seed if there is one.
// A seed is used once: the panel forgets it, so the next match is a fresh
// one that can go on the leaderboard.
function startFromSetup() {
  const seed = $("seedInput").value;
  if (seed.trim() && !cleanSeed(seed)) {
    $("seedInput").classList.add("shake");
    setTimeout(() => $("seedInput").classList.remove("shake"), 320);
    return;
  }
  $("seedInput").value = "";
  seedNote();
  startMatch({ mode: "bot", seed });
}

function bindSetup() {
  $("gameGrid").addEventListener("click", (e) => {
    const card = e.target.closest("[data-game]");
    if (card) showSetup(card.dataset.game);
  });
  for (const [group, attr] of [["difficultyPick", "difficulty"], ["lengthPick", "length"], ["clockPick", "clock"]]) {
    $(group).addEventListener("click", (e) => {
      const btn = e.target.closest(`[data-${attr}]`);
      if (!btn) return;
      saveGameSettings(S.game, { [attr]: attr === "clock" ? Number(btn.dataset[attr]) : btn.dataset[attr] });
      renderSetup();
    });
  }
  $("bumperPick").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-bumpers]");
    if (!btn) return;
    const on = btn.dataset.bumpers === "on";
    if (on && !getSettings().games.bowling?.bumpers) {
      unlockAudio();
      play("bowlBumpersUp", { volume: 0.6 });
    }
    saveGameSettings("bowling", { bumpers: on });
    renderSetup();
  });
  $("seedInput").addEventListener("input", seedNote);
  $("seedInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") startFromSetup();
  });
  $("playBotBtn").addEventListener("click", startFromSetup);
  $("gamesBtn").addEventListener("click", showMenu);
}

export function initGame({ onFriend }) {
  if (!initStage($("stage"))) show("noWebgl", true);
  glass = initGlass($("stage"));
  setQuality(getSettings().quality);
  setMode(getStoredMode());
  document.addEventListener("uwu:modechange", () => setMode(getStoredMode()));
  onSettings((s) => {
    setQuality(s.quality);
    setMuted(!s.sound);
    syncSound();
    laneViewsOn = s.lane_views !== false;
    $("miniStrip").classList.toggle("no-views", !laneViewsOn);
  });
  sizeInk();
  window.addEventListener("resize", sizeInk);

  // The stage takes every touch, so aiming never scrolls or refreshes.
  const stage = $("stage");
  stage.addEventListener("pointerdown", onDown);
  stage.addEventListener("pointermove", onMove);
  stage.addEventListener("pointerup", onUp);
  stage.addEventListener("pointercancel", () => S.controls?.cancel());
  for (const type of ["touchstart", "touchmove", "touchend"]) stage.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  stage.addEventListener("contextmenu", (e) => e.preventDefault());
  document.addEventListener("keydown", onKey);
  document.addEventListener("keyup", onKey);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && S.screen === "playing" && !S.party) setPaused(true);
  });
  $("pauseVeil").addEventListener("click", () => setPaused(false));
  $("miniStrip").addEventListener("click", (e) => {
    const tile = e.target.closest("[data-lane]");
    if (tile) {
      // Looking at a lane by hand ends any following.
      S.follow = -1;
      setView(Number(tile.dataset.lane));
    }
  });
  $("backLaneChip").addEventListener("click", () => {
    if (S.follow >= 0) followSeat(S.follow);
    else setView(S.myLane);
  });
  $("lbStandings").addEventListener("click", (e) => {
    const row = e.target.closest("[data-seat]");
    if (row) followSeat(Number(row.dataset.seat));
  });
  $("resultStandings").addEventListener("click", (e) => {
    const row = e.target.closest("[data-seat]");
    if (row) followSeat(Number(row.dataset.seat));
  });
  $("resultStandings").addEventListener("keydown", (e) => {
    const row = e.target.closest("[data-seat]");
    if (row && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      followSeat(Number(row.dataset.seat));
    }
  });
  $("lbToggle").addEventListener("click", () => {
    S.standingsOpen = !(S.standingsOpen ?? window.innerWidth >= 900);
  });

  bindSetup();
  replay.init();
  $("rpShot").addEventListener("click", takeShot);
  $("playFriendBtn").addEventListener("click", () => onFriend(S.game));
  $("backBtn").addEventListener("click", () => {
    stopLateSeats();
    if (S.party) S.party.leave?.();
    showSetup(S.game);
  });
  $("restartBtn").addEventListener("click", () => {
    const s = S.match?.settings;
    if (!s) return;
    if (S.lanes) {
      if (S.local) startMatch({ mode: "local", names: S.names, settings: S.matchSettings });
      return;
    }
    const seed = S.chosenSeed ? S.match.seed : null;
    startMatch({ mode: s.mode, names: s.mode === "local" ? S.names : null, seed, settings: againSettings(s) });
  });
  $("againBtn").addEventListener("click", () => {
    const st = replay.state;
    if (S.shared && st) {
      startMatch({ mode: "bot", seed: st.seed, settings: againSettings(st.settings) });
      return;
    }
    // In a party, anyone's "Play again" goes back to the party lobby.
    if (S.party) {
      stopLateSeats();
      S.party.again?.();
      return;
    }
    const s = st?.settings ?? setupSettings();
    // Two people on one device play again with the same guides.
    if (S.lanes && S.matchSettings) {
      startMatch({ mode: "local", names: S.names, settings: S.matchSettings });
      return;
    }
    startMatch({ mode: s.mode, names: s.mode === "local" ? S.names : null, settings: againSettings(s) });
  });
  $("playSeedBtn").addEventListener("click", () => {
    const st = replay.state;
    if (!st) return;
    $("seedInput").value = st.seed;
    S.game = st.settings.game;
    showSetup(S.game);
    seedNote();
  });
  $("copySeedBtn").addEventListener("click", async () => {
    const st = replay.state;
    if (!st) return;
    $("copySeedLabel").textContent = (await copyText(st.seed)) ? "Copied" : "Could not copy";
  });
  $("shareBtn").addEventListener("click", shareReplay);
  $("menuBtn").addEventListener("click", showMenu);
  $("resultBoardBtn").addEventListener("click", () => openLeaderboard(S.game, "best", S.ticket?.race ? "online" : "solo"));
  $("submitForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("nameInput").value.trim();
    if (!name) {
      $("submitMsg").textContent = "Enter a name.";
      return;
    }
    submit(name);
  });
  $("foldBtn").addEventListener("click", () => setFolded(!$("result").classList.contains("folded")));
  $("soundBtn").addEventListener("click", () => {
    unlockAudio();
    saveSettings({ sound: !getSettings().sound });
  });
  syncSound();
  setMuted(!getSettings().sound);
  renderMenu();
  hydrateIcons();
  // The range behind the menu.
  useWorld(S.game).then((w) => {
    if (w && !S.world && w.module.id === S.game) S.world = w;
  });
  requestAnimationFrame(frame);
}

function syncSound() {
  const on = getSettings().sound;
  const btn = $("soundBtn");
  btn.setAttribute("aria-pressed", String(on));
  btn.querySelector("[data-icon]").setAttribute("data-icon", on ? "volume" : "volumeOff");
  hydrateIcons(btn);
}

export const busy = () => S.screen === "playing";

/* ---- a test hook ---- */

// With ?dev=lanes in the address, window.devLanes starts a bowling party
// on this device with bots, to see the tiles and the standings without a
// network: devLanes.start(6, 3) is one person and five bots on three
// lanes. devLanes.bowl() bowls the person's ball now, and devLanes.finish()
// plays the person's balls out and runs the clock to the end. It does
// nothing without the parameter.
if (new URLSearchParams(location.search).get("dev") === "lanes") {
  const SHOT = [200, 700, 0, 0, 650, 0];
  window.devLanes = {
    start(count = 6, lanes = 3, { length = "short", bumpers = true } = {}) {
      const levels = ["easy", "medium", "hard"];
      const where = spreadLanes(count, lanes);
      const players = Array.from({ length: count }, (_, k) => ({ bot: k > 0, level: levels[k % 3], bumpers: k === 0 && bumpers, lane: where[k] }));
      const names = players.map((p, k) => (k === 0 ? "You" : `Bot ${k}`));
      return startMatch({ mode: "party", names, settings: { game: "bowling", difficulty: "medium", length, clock: 0, players, lanes } });
    },
    bowl() {
      const turn = myState()?.next;
      if (turn && ownsPending(turn)) commit([...SHOT]);
    },
    finish() {
      for (let guard = 0; guard < 200 && !lanesOver(S.lanes); guard++) {
        const turn = myState()?.next;
        if (!turn || !ownsPending(turn)) break;
        commit([...SHOT]);
      }
      const over = lanesOver(S.lanes);
      if (over) S.t = Math.max(S.t, over.at + 250);
    },
    // Looks on: person 0 never bowls (nobody plays for them here), so the
    // match is only fed by bowlAll(), which plays every lane's waiting
    // balls.
    watch(count = 6, lanes = 3, { length = "short" } = {}) {
      const levels = ["easy", "medium", "hard"];
      const where = spreadLanes(count, lanes);
      const players = Array.from({ length: count }, (_, k) => ({ bot: k > 0, level: levels[k % 3], bumpers: false, lane: where[k] }));
      const names = players.map((p, k) => (k === 0 ? "Ana" : `Bot ${k}`));
      const party = { role: "host", changed() {}, leave() {}, ended() {}, again() {}, present: () => true };
      return startMatch({ mode: "party", names, party, me: -1, settings: { game: "bowling", difficulty: "medium", length, clock: 0, players, lanes } });
    },
    bowlAll() {
      S.lanes.forEach((lane, l) => {
        const turn = lane.state.next;
        if (turn?.input && feedLane(S.lanes, l, [...SHOT]).error === undefined) S.record.laneShots[l].push([...SHOT]);
      });
    },
    view: setView,
    follow: (seat) => (S.follow = seat),
    state: S,
  };
}

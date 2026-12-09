// Playing a friend: on one device passed between you, or on two devices,
// per docs/STUN-p2p-spec.md and docs/CFTURN-p2p-spec.md over js/net.js.
//
// A guest tries the direct path first. If it cannot open, the guest tries
// once more through a Cloudflare TURN relay, showing "Trying another route"
// meanwhile rather than a failure. A code that needed the relay is
// remembered for the tab, so coming back to it goes straight to the relay.
//
// Over the network, one device hosts with a six character code, a link or
// a QR code, and others join: one other in Darts, Archery, Hoops and
// Kicks, and up to nine in Bowling, where the host can also add bots, up
// to ten players in all, on up to ten lanes (js/lanes.js). The host's
// device is the referee: it plays every shot through js/sim.js, its own
// and the guests', and sends each guest the whole record so far and where
// its clock is, 20 times a second, which is also how a guest knows the
// link is alive. A guest plays the record through the same sim, so every
// screen shows the same match, and sends its shots, and its hands while
// it aims, to the host. The match is the host's game with the host's
// settings; the seed is new for every match.
//
// A seat is one player: the host first, then the guests in the order they
// joined, then the bots. In Bowling the host spreads the seats over the
// lanes and can move one to another lane; each person picks their own
// gutter guide (a bot never has one) and the host's difficulty sets every
// person's ball. A guest that drops mid match keeps its seat, and takes it
// back if the same browser tab comes back.
//
// Messages, all small and all checked on arrival:
//   guest to host   hello { v, name, bumpers }, shot { lane, i, shot },
//                   live { lane, i, live }, guide { on }, bye
//   host to guest   state { v, phase, match, names, seats, settings, seed,
//                   snap }, full, old
//   a seat is { id, name, bot, level, bumpers, lane }; a guest finds its
//   own by its id on the broker.

import {
  Host, Guest, generateCode, normaliseCode, isValidCode, CODE_LENGTH, PROTOCOL_VERSION,
  getRelayIceServers, isRelayed, RELAY_TIMEOUT_MS,
} from "./net.js";
import { qrToSvg } from "./qr.js";
import { newSeed, cleanSeed } from "./seed.js";
import { GAMES, DIFFICULTIES, cleanGame, cleanDifficulty, cleanLength, cleanClock } from "./rules.js";
import { cleanRecord } from "./record.js";
import { cleanSeating, spread, MAX_PLAYERS, MAX_LANES, LEVELS } from "./lanes.js";
import { icon } from "./icons.js";
import { getSettings, saveSettings, saveGameSettings } from "./settings.js";
import { copyText, escapeHtml, store } from "./ui.js";
import { startMatch, startNetworkMatch, remoteShot, remoteLive, snapshot, applySnapshot, myLive, showSetup, currentGame, busy, toast } from "./game.js";

const HOST_CODE_KEY = "uwushooty.hostCode";
const LAST_CODE_KEY = "uwushooty.lastCode";
const CLIENT_KEY = "uwushooty.client"; // sessionStorage: this tab, so a reload takes its seat back
const RELAY_KEY = "uwushooty.relayCode"; // sessionStorage: the code that last needed the relay
const STALE_MS = 2000;
const PREFETCH_AFTER_MS = 5000;
const MAX_GUESTS = MAX_PLAYERS - 1;
// The ball's weight on each difficulty, as js/sim-bowling.js has it.
const BALL_LB = { easy: 10, medium: 13, hard: 16 };

const $ = (id) => document.getElementById(id);

const P = {
  role: null, // null | host | guest
  host: null,
  guest: null,
  code: "",
  status: "idle",
  message: "",
  people: [], // host: the guests, { client, id, name, bumpers, here }, in the order they joined
  bots: [], // host: { key, level }
  botSeq: 0,
  laneCount: 1, // host: lanes wanted, held to what the seats allow
  laneOf: {}, // host: seat key -> lane
  laneSig: "", // host: the seats and lane count laneOf was spread for
  frozen: null, // host: the seats of the match under way
  seats: [], // guest: the host's seat list
  phase: "lobby", // lobby | playing | done
  match: 0, // which match this is, counting up
  joined: 0, // guest: the match this device is in
  settings: null,
  seed: null,
  names: [],
  lastState: 0,
  retriedTaken: false,
  mode: "direct", // guest: direct | relay, which attempt this is
  relayed: false, // guest: the open link goes through the relay
};

let beat = null;
let wakeLock = null;
let attempts = 0; // counts guest attempts, so a stale one can tell
let prefetch = null; // relay credentials being fetched while a slow direct attempt runs
let prefetchTimer = null;

const session = {
  get(key) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      // Storage blocked: nothing remembered.
    }
  },
  remove(key) {
    try {
      sessionStorage.removeItem(key);
    } catch {
      // As above.
    }
  },
};

function cleanName(value, fallback) {
  if (typeof value !== "string") return fallback;
  const name = Array.from(value.normalize("NFKC").replace(/[\p{C}]/gu, "").replace(/\s+/gu, " ").trim()).slice(0, 20).join("");
  return name || fallback;
}

const myName = () => getSettings().name ?? (P.role === "guest" ? "Guest" : "Host");

function show(id, on) {
  $(id).classList.toggle("hidden", !on);
}

/* ---- the seats ---- */

const bowling = () => (P.role === "host" && P.phase === "lobby" ? currentGame() : P.settings?.game) === "bowling";
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const personBy = (key) => P.people.find((p) => p.client === key);
const hostGuide = () => getSettings().games.bowling?.bumpers === true;

function clientId() {
  let id = session.get(CLIENT_KEY);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    session.set(CLIENT_KEY, id);
  }
  return id;
}

// Host: how many lanes there are with `count` seats.
const laneTotal = (count) => (bowling() ? clamp(P.laneCount, 1, Math.min(MAX_LANES, count)) : 1);

// Host: the seats as they stand in the lobby, host first, then the guests,
// then the bots, each on its lane. The lanes are spread again whenever the
// seats or the number of lanes change, which undoes any one moved by hand.
function liveSeats() {
  const level = hostSettings().difficulty;
  const out = [{ key: "host", id: "host", name: myName(), bot: false, level, bumpers: bowling() && hostGuide(), here: true }];
  for (const p of P.people) out.push({ key: p.client, id: p.id ?? "", name: p.name, bot: false, level, bumpers: bowling() && p.bumpers, here: p.here });
  P.bots.forEach((b, k) => out.push({ key: b.key, id: b.key, name: `Bot ${k + 1}`, bot: true, level: b.level, bumpers: false, here: true }));
  const lanes = laneTotal(out.length);
  const sig = `${lanes}:${out.map((s) => s.key).join(",")}`;
  if (sig !== P.laneSig) {
    P.laneSig = sig;
    P.laneOf = {};
    spread(out.length, lanes).forEach((lane, k) => (P.laneOf[out[k].key] = lane));
  }
  out.forEach((s) => (s.lane = P.laneOf[s.key] ?? 0));
  return out;
}

// Host: the seats to show and send. Once a match starts they are the ones
// it started with, whoever comes and goes.
function seatsNow() {
  if (P.phase === "lobby" || !P.frozen) return liveSeats();
  return P.frozen.map((s) => {
    if (s.key === "host" || s.bot) return s;
    const p = personBy(s.key);
    return { ...s, id: p?.here ? p.id : "", here: Boolean(p?.here) };
  });
}

// What a guest is sent, for each seat.
const wireSeat = (s) => ({ id: s.id, name: s.name, bot: s.bot, level: s.level, bumpers: s.bumpers, lane: s.lane });

// Guest: the host's seats, checked.
function cleanSeats(list) {
  if (!Array.isArray(list) || list.length > MAX_PLAYERS) return null;
  const out = [];
  for (const s of list) {
    if (!s || typeof s !== "object" || !LEVELS.includes(s.level) || !Number.isInteger(s.lane) || s.lane < 0 || s.lane >= MAX_LANES) return null;
    out.push({
      id: typeof s.id === "string" ? s.id.slice(0, 64) : "",
      name: cleanName(s.name, "Player"),
      bot: s.bot === true,
      level: s.level,
      bumpers: s.bumpers === true,
      lane: s.lane,
    });
  }
  return out;
}

// Host: why the match cannot start yet, or "".
function startBlock() {
  if (P.status !== "connected" || !P.people.some((p) => p.here)) return "Waiting for someone to join.";
  if (!bowling() && (P.people.length !== 1 || P.bots.length)) {
    return `${GAMES[currentGame()].label} is for two players. Switch to Bowling for a bigger party.`;
  }
  return "";
}

function setHtml(el, html) {
  if (el.dataset.html === html) return;
  const active = document.activeElement;
  const focus = el.contains(active) ? active.dataset.focus : null;
  el.innerHTML = html;
  el.dataset.html = html;
  if (focus) [...el.querySelectorAll("[data-focus]")].find((n) => n.dataset.focus === focus)?.focus();
}

/* ---- the lobby ---- */

function describe(settings) {
  if (!settings) return "";
  const g = GAMES[settings.game];
  const len = g.lengths[settings.length];
  const ball = settings.game === "bowling" ? ` People bowl a ${BALL_LB[settings.difficulty]} lb ball.` : "";
  return `${g.label}, ${DIFFICULTIES[settings.difficulty].label}, ${len}${g.lengthUnit ? ` ${g.lengthUnit}` : ""}${settings.clock ? `, ${settings.clock} s a shot` : ""}.${ball}`;
}

function statusText() {
  if (P.message) return P.message;
  switch (P.status) {
    case "connecting":
      if (P.role === "host") return "Getting a code.";
      return P.mode === "relay" ? "Trying another route." : "Connecting.";
    case "waiting":
      return "Waiting for someone to join.";
    case "connected": {
      if (P.role === "host") {
        if (P.phase === "playing") return "Match under way.";
        const n = P.people.length;
        return startBlock() || `${n === 1 ? "1 player has" : `${n} players have`} joined. Start when you are all ready.`;
      }
      return guestConnectedText() + (P.relayed ? " Via relay." : "");
    }
    case "dropped":
      return "The connection to the host dropped.";
    case "unreachable":
      return "Could not reach the other device. Try joining the same wifi, or turn on a hotspot on one and join it from the other. Check the code is still the one on screen.";
    case "stale":
      return "The connection looks stale. Waiting to hear from the host.";
    default:
      return "";
  }
}

function guestConnectedText() {
  if (P.phase === "playing" && P.joined !== P.match) return "A match is under way. You are in the next one.";
  return P.phase === "done" ? "Match over. Waiting for the host to start the next one." : "Connected. Waiting for the host to start.";
}

// One seat's row: who, what they bowl with, and what can be changed.
function seatRow(s, ctx) {
  const key = escapeHtml(s.key ?? s.id);
  const name = escapeHtml(s.name);
  const mine = ctx.hosting ? s.key === "host" : s.id !== "" && s.id === ctx.id;
  const edit = ctx.hosting && ctx.lobby;
  const bits = [];
  if (ctx.bowl) {
    if (s.bot) {
      bits.push(
        edit
          ? `<select class="field seat-pick" data-act="level" data-key="${key}" data-focus="level:${key}" aria-label="Difficulty for ${name}">${LEVELS.map(
              (l) => `<option value="${l}"${l === s.level ? " selected" : ""}>${DIFFICULTIES[l].label}, ${BALL_LB[l]} lb</option>`,
            ).join("")}</select>`
          : `<span class="seat-chip">${DIFFICULTIES[s.level].label}, ${BALL_LB[s.level]} lb</span>`,
      );
    } else {
      bits.push(`<span class="seat-chip">${BALL_LB[s.level]} lb ball</span>`);
      bits.push(
        mine && ctx.lobby
          ? `<button class="mode-btn guide-btn" type="button" role="switch" aria-checked="${s.bumpers}" aria-label="Your gutter guide" data-act="guide" data-focus="guide">Guide ${s.bumpers ? "on" : "off"}</button>`
          : `<span class="seat-chip">Guide ${s.bumpers ? "on" : "off"}</span>`,
      );
    }
    if (edit && ctx.lanes > 1) {
      bits.push(
        `<select class="field seat-pick" data-act="lane" data-key="${key}" data-focus="lane:${key}" aria-label="Lane for ${name}">${Array.from(
          { length: ctx.lanes },
          (_, l) => `<option value="${l}"${l === s.lane ? " selected" : ""}>Lane ${l + 1}</option>`,
        ).join("")}</select>`,
      );
    }
  }
  const state = s.bot ? "Bot" : mine ? "You" : s.here === false || (!ctx.hosting && !s.bot && s.id === "") ? "Away" : "";
  const remove = edit && s.bot ? `<button class="seat-x" type="button" data-act="remove" data-key="${key}" data-focus="remove:${key}" aria-label="Remove ${name}">${icon("close")}</button>` : "";
  const out = s.here === false || (!ctx.hosting && !s.bot && s.id === "") ? " out" : "";
  return `<li class="seat${mine ? " me" : ""}${out}"><span class="seat-name">${name}</span><span class="seat-state">${state}</span>${remove}${bits.length ? `<div class="seat-opts">${bits.join("")}</div>` : ""}</li>`;
}

function render() {
  const inLobby = !busy();
  const hosting = P.role === "host";
  show("partyHost", hosting);
  // The QR code is the biggest thing in the lobby; once somebody has joined
  // the code and the link are enough to bring in the rest.
  show("hostQr", P.people.length === 0);
  const seats = hosting ? seatsNow() : P.role ? P.seats : [];
  const bowl = bowling();
  const lanes = seats.length ? Math.max(...seats.map((s) => s.lane)) + 1 : 1;
  const ctx = { hosting, bowl, lanes, lobby: P.phase === "lobby", id: P.role === "guest" ? P.guest?.id : null };
  let html = "";
  if (bowl && lanes > 1) {
    for (let l = 0; l < lanes; l++) {
      html += `<li class="lane-group"><h3 class="lane-title">Lane ${l + 1}</h3><ul class="seat-list">${seats.filter((s) => s.lane === l).map((s) => seatRow(s, ctx)).join("")}</ul></li>`;
    }
  } else html = seats.map((s) => seatRow(s, ctx)).join("");
  if (hosting && P.people.length === 0 && P.phase === "lobby") html += `<li class="seat out"><span class="seat-name">Waiting for a player</span></li>`;
  setHtml($("seatList"), html);
  show("seatList", Boolean(P.role) && Boolean(html));

  const control = hosting && bowl && P.phase === "lobby";
  show("partyControls", control);
  if (control) {
    $("laneCount").textContent = String(lanes);
    $("lanesDown").disabled = lanes <= 1;
    $("lanesUp").disabled = lanes >= Math.min(MAX_LANES, seats.length);
    $("addBotBtn").disabled = seats.length >= MAX_PLAYERS;
  }

  const settings = hosting ? partySettings() : P.settings;
  $("partySettings").textContent = describe(settings);
  show("partySettings", Boolean(P.role) && Boolean(settings));
  const status = $("partyStatus");
  status.textContent = statusText();
  status.classList.toggle("error", ["error", "unreachable", "dropped"].includes(P.status));
  show("partyStartBtn", hosting && P.status === "connected" && P.phase !== "playing" && inLobby);
  $("partyStartBtn").disabled = hosting && Boolean(startBlock());
  show("newCodeBtn", hosting && P.phase !== "playing");
  show("partyRetryBtn", P.role === "guest" && ["dropped", "unreachable", "error"].includes(P.status));
  $("partyLeaveLabel").textContent = P.role ? "Leave" : "Cancel";
}

/* ---- wake lock: the screen stays on while connected ---- */

async function holdScreen() {
  try {
    if (!wakeLock && "wakeLock" in navigator && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    }
  } catch {
    // Refused or unsupported: the screen may sleep.
  }
}

function releaseScreen() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

/* ---- hosting ---- */

const joinLink = (code) => `${location.origin}/join?id=${code}`;

function hostSettings() {
  const game = currentGame();
  const g = getSettings().games[game];
  return { game, difficulty: g.difficulty, length: g.length, clock: g.clock, bumpers: game === "bowling" && g.bumpers === true };
}

// What a party plays by. Bowling's gutter guide is each person's own, in
// the seats, so nothing here is match wide.
const partySettings = () => ({ ...hostSettings(), bumpers: false });

async function startHosting() {
  if (P.host) return;
  const stored = store.get(HOST_CODE_KEY);
  const code = isValidCode(stored) ? normaliseCode(stored) : generateCode();
  store.set(HOST_CODE_KEY, code);
  P.role = "host";
  P.code = code;
  P.message = "";
  $("hostCode").textContent = code;
  $("hostQr").innerHTML = qrToSvg(joinLink(code));
  $("copyLinkLabel").textContent = "Copy link";

  const host = new Host({ maxGuests: MAX_GUESTS });
  P.host = host;
  host.addEventListener("status", ({ detail }) => {
    if (host !== P.host) return;
    if (detail.taken && !P.retriedTaken) {
      P.retriedTaken = true;
      newCode();
      return;
    }
    if (detail.status === "waiting") P.retriedTaken = false;
    P.status = detail.status;
    P.message = detail.status === "error" ? detail.message : "";
    render();
  });
  host.addEventListener("leave", ({ detail }) => {
    dropPerson(detail.id);
    render();
  });
  host.addEventListener("message", ({ detail: { message, from } }) => onHostMessage(message, from));
  render();
  holdScreen();
  try {
    await host.start(code);
  } catch {
    P.host = null;
    P.status = "error";
    P.message = "Could not load pairing. Check your connection.";
    render();
  }
  startBeat();
}

function stateMessage() {
  const seats = seatsNow();
  return {
    type: "state",
    v: PROTOCOL_VERSION,
    phase: P.phase,
    match: P.match,
    names: seats.map((s) => s.name),
    seats: seats.map(wireSeat),
    settings: P.phase === "lobby" ? partySettings() : P.settings,
    seed: P.seed,
    snap: P.phase === "lobby" ? null : snapshot(),
    sentAt: Date.now(),
  };
}

function broadcast() {
  if (P.role === "host" && P.host) P.host.send(stateMessage());
}

// A guest has left or dropped. Before a match it simply goes; during one
// its seat stays, away, for it to come back to.
function dropPerson(id) {
  const k = P.people.findIndex((p) => p.id === id);
  if (k < 0) return;
  const p = P.people[k];
  if (P.phase === "playing" && P.frozen?.some((s) => s.key === p.client)) p.here = false;
  else P.people.splice(k, 1);
}

// The seat in the match under way that a guest's link plays, or -1.
function seatOf(from) {
  const p = P.people.find((x) => x.id === from && x.here);
  return p ? (P.frozen?.findIndex((s) => s.key === p.client) ?? -1) : -1;
}

function onHostMessage(message, from) {
  switch (message.type) {
    case "hello": {
      if (message.v !== PROTOCOL_VERSION) {
        P.host.send({ type: "old" }, from);
        return;
      }
      const meta = P.host.links.get(from)?.metadata;
      const client = typeof meta?.client === "string" && meta.client ? meta.client.slice(0, 32) : from;
      let p = P.people.find((x) => x.client === client);
      if (!p) {
        if (P.phase === "lobby" && P.people.length + P.bots.length + 1 >= MAX_PLAYERS) {
          P.host.send({ type: "full" }, from);
          setTimeout(() => P.host?.dropPeer(from), 400);
          return;
        }
        p = { client, id: from, name: cleanName(meta?.name, "Guest"), bumpers: meta?.bumpers === true, here: true };
        P.people.push(p);
      }
      p.id = from;
      p.here = true;
      if (typeof message.name === "string") p.name = cleanName(message.name, p.name);
      if (typeof message.bumpers === "boolean" && P.phase === "lobby") p.bumpers = message.bumpers;
      P.host.send(stateMessage(), from);
      render();
      break;
    }
    case "shot": {
      if (P.phase !== "playing" || !Array.isArray(message.shot) || message.shot.length > 6) return;
      if (!message.shot.every((n) => Number.isInteger(n) && Math.abs(n) < 2 ** 31)) return;
      const seat = seatOf(from);
      const lane = bowling() ? message.lane : 0;
      if (seat < 0 || lane !== P.frozen[seat].lane || !Number.isInteger(message.i)) return;
      remoteShot(lane, message.i, message.shot, seat);
      break;
    }
    case "live": {
      if (P.phase !== "playing" || !message.live || typeof message.live !== "object") return;
      const seat = seatOf(from);
      const lane = bowling() ? message.lane : 0;
      if (seat < 0 || lane !== P.frozen[seat].lane || !Number.isInteger(message.i)) return;
      remoteLive(lane, message.i, message.live, seat);
      break;
    }
    case "guide": {
      const p = P.people.find((x) => x.id === from);
      if (!p || P.phase !== "lobby" || typeof message.on !== "boolean") return;
      p.bumpers = message.on;
      broadcast();
      render();
      break;
    }
    case "bye":
      // Only this guest goes. With nobody left, the code is spent, as the
      // spec says of a single guest.
      dropPerson(from);
      P.host.dropPeer(from);
      if (P.people.length === 0) newCode();
      else render();
      break;
    default:
      break; // Unknown types are ignored, never thrown on.
  }
}

function newCode() {
  stopHosting();
  P.people = [];
  store.remove(HOST_CODE_KEY);
  startHosting();
}

function stopHosting() {
  P.host?.close();
  P.host = null;
}

function startAsHost() {
  if (P.role !== "host" || P.phase === "playing") return;
  const block = startBlock();
  if (block) {
    toast(block);
    return;
  }
  P.people = P.people.filter((p) => p.here);
  const seats = liveSeats();
  let settings = partySettings();
  if (bowling()) {
    const lanes = Math.max(...seats.map((s) => s.lane)) + 1;
    const players = cleanSeating(seats.map((s) => ({ bot: s.bot, level: s.level, bumpers: s.bumpers, lane: s.lane })), lanes);
    if (!players) {
      toast("The seats and lanes do not add up. Check every lane has a player.");
      return;
    }
    settings = { ...settings, players, lanes };
  }
  P.frozen = seats;
  P.settings = settings;
  P.seed = newSeed();
  P.match += 1;
  P.phase = "playing";
  P.names = seats.map((s) => s.name);
  startNetworkMatch({ seed: P.seed, settings: P.settings, names: P.names, me: 0, hooks: hostHooks });
  broadcast();
  render();
}

const hostHooks = {
  role: "host",
  changed: broadcast,
  leave: () => leave(),
  ended() {
    P.phase = "done";
    broadcast();
  },
  again: () => startAsHost(),
  // Whether the person in a seat is still connected: the host and the bots
  // always are.
  present(seat) {
    const s = P.frozen?.[seat];
    return Boolean(s) && (s.key === "host" || s.bot || Boolean(personBy(s.key)?.here));
  },
};

/* ---- joining ---- */

async function join(input, { forceRelay = false } = {}) {
  const code = normaliseCode(input);
  if (!isValidCode(code)) {
    P.status = "error";
    P.message = `A code is ${CODE_LENGTH} characters.`;
    render();
    $("joinInput").classList.add("shake");
    setTimeout(() => $("joinInput").classList.remove("shake"), 320);
    return;
  }
  P.role = "guest";
  P.code = code;
  P.message = "";
  P.phase = "lobby";
  P.settings = null;
  prefetch = null;
  sheetsParty();
  holdScreen();
  // Straight to the relay if this code needed it last time in this tab.
  const relayFirst = forceRelay || session.get(RELAY_KEY) === code;
  await attempt(relayFirst ? "relay" : "direct");
}

// One attempt at reaching the host: direct (STUN only) or through the relay.
async function attempt(mode) {
  const token = ++attempts;
  P.mode = mode;
  P.relayed = false;
  clearTimeout(prefetchTimer);
  const old = P.guest;
  P.guest = null; // first, so the old one's closing status is ignored
  old?.close();

  let iceServers; // left out: STUN only
  if (mode === "relay") {
    P.status = "connecting";
    P.message = "";
    render();
    iceServers = await (prefetch || getRelayIceServers());
    prefetch = null;
    if (token !== attempts || P.role !== "guest") return; // left, or joined again, meanwhile
    if (!iceServers) {
      // The relay is unavailable: say what the STUN-only build says.
      P.status = "unreachable";
      render();
      return;
    }
  }

  const guest = new Guest();
  P.guest = guest;
  guest.addEventListener("status", ({ detail }) => {
    if (guest === P.guest) onGuestStatus(guest, detail);
  });
  guest.addEventListener("message", ({ detail: { message } }) => {
    if (guest === P.guest) onGuestMessage(message);
  });
  render();
  try {
    await guest.connect(P.code, { name: myName(), client: clientId(), bumpers: hostGuide() }, { iceServers, timeoutMs: mode === "relay" ? RELAY_TIMEOUT_MS : undefined });
    if (guest === P.guest) store.set(LAST_CODE_KEY, P.code);
  } catch {
    if (guest !== P.guest) return;
    P.status = "error";
    P.message = "Could not load pairing. Check your connection.";
    render();
  }
  startBeat();
}

function onGuestStatus(guest, detail) {
  // Warm the relay's credentials while a slow direct attempt still runs.
  if (detail.status === "connecting" && P.mode === "direct") {
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      if (P.mode === "direct" && guest === P.guest && guest.status === "connecting") prefetch = getRelayIceServers();
    }, PREFETCH_AFTER_MS);
  }
  if (detail.status !== "connecting") clearTimeout(prefetchTimer);

  // The direct path failed: one more try, through the relay, never more.
  // Only unreachable does this; a wrong code or a broker error would fail
  // through the relay too. The user sees "connecting" throughout.
  if (detail.status === "unreachable" && P.mode === "direct") {
    attempt("relay");
    return;
  }

  P.status = detail.status;
  P.message = detail.status === "error" ? detail.message : "";
  if (detail.status === "connected") {
    if (P.mode === "relay") session.set(RELAY_KEY, P.code);
    else session.remove(RELAY_KEY);
    P.lastState = performance.now();
    guest.send({ type: "hello", v: PROTOCOL_VERSION, name: myName(), bumpers: hostGuide() });
    isRelayed(guest.link).then((relayed) => {
      if (guest !== P.guest || P.relayed === relayed) return;
      P.relayed = relayed;
      render();
    });
  }
  render();
}

function cleanSettings(s) {
  if (!s || typeof s !== "object") return null;
  const game = cleanGame(s.game);
  const out = { game, difficulty: cleanDifficulty(s.difficulty), length: cleanLength(s.length), clock: cleanClock(s.clock), bumpers: false };
  if (game === "bowling" && (s.players !== undefined || s.lanes !== undefined)) {
    const players = cleanSeating(s.players, s.lanes);
    if (!players) return null;
    out.players = players;
    out.lanes = s.lanes;
  }
  return out;
}

function onGuestMessage(message) {
  if (message.type === "full") {
    // Closed first: its idle status would otherwise wipe the message.
    const guest = P.guest;
    P.guest = null;
    guest?.close();
    P.status = "error";
    P.message = "This party is full.";
    render();
    return;
  }
  if (message.type === "old") {
    P.status = "error";
    P.message = "The host is on a different version. Reload the page on both devices.";
    render();
    return;
  }
  if (message.type !== "state" || message.v !== PROTOCOL_VERSION) return;
  P.lastState = performance.now();
  if (P.status === "stale") P.status = "connected";
  P.phase = ["lobby", "playing", "done"].includes(message.phase) ? message.phase : "lobby";
  P.match = Number.isInteger(message.match) ? message.match : 0;
  P.settings = cleanSettings(message.settings);
  P.seed = cleanSeed(message.seed);
  P.seats = cleanSeats(message.seats) ?? [];
  P.names = P.seats.map((s) => s.name);

  // A new match, with a seat in it: join it. Anyone else waits for the next.
  const me = P.seats.findIndex((s) => s.id !== "" && s.id === P.guest?.id);
  const whole = P.settings?.players ? P.settings.players.length === P.seats.length : P.seats.length === 2;
  if (P.phase !== "lobby" && P.match !== P.joined && P.seed && P.settings && me >= 0 && whole) {
    P.joined = P.match;
    startNetworkMatch({ seed: P.seed, settings: P.settings, names: P.names, me, hooks: guestHooks }).then(() => follow(message));
  } else if (P.joined === P.match) follow(message);
  render();
}

// The host's record and clock, onto this device's match.
function follow(message) {
  const snap = message.snap;
  if (!snap) return;
  const record = cleanRecord(snap.record, { lanes: true });
  if (!record) return;
  const age = Math.max(0, Math.min(500, Date.now() - Number(message.sentAt || Date.now())));
  applySnapshot({ record, t: Number(snap.t) || 0, live: snap.live, i: Number(snap.i) }, Number.isFinite(age) ? age : 0);
}

const guestHooks = {
  role: "guest",
  sendShot(lane, i, shot) {
    P.guest?.send({ type: "shot", lane, i, shot });
  },
  leave: () => leave(),
  ended() {},
  again() {
    toast("The host starts the next match.");
  },
};

/* ---- the beat: 20 a second ---- */

function startBeat() {
  if (beat) return;
  beat = setInterval(() => {
    if (P.role === "host") broadcast();
    if (P.role === "guest") {
      const mine = myLive();
      if (mine) P.guest?.send({ type: "live", ...mine });
      if (P.status === "connected" && performance.now() - P.lastState > STALE_MS) {
        P.status = "stale";
        render();
      }
    }
    if (!P.role) {
      clearInterval(beat);
      beat = null;
    }
  }, 50);
}

/* ---- leaving ---- */

function leave() {
  if (P.role === "guest") {
    P.guest?.leave();
    store.remove(LAST_CODE_KEY);
    session.remove(RELAY_KEY);
    clearTimeout(prefetchTimer);
    prefetch = null;
  }
  if (P.role === "host") stopHosting();
  P.guest = null;
  P.role = null;
  P.status = "idle";
  P.message = "";
  P.phase = "lobby";
  P.joined = 0;
  P.people = [];
  P.bots = [];
  P.laneCount = 1;
  P.laneOf = {};
  P.laneSig = "";
  P.frozen = null;
  P.seats = [];
  P.mode = "direct";
  P.relayed = false;
  releaseScreen();
  render();
}

/* ---- the sheets ---- */

function sheets(which) {
  for (const id of ["menu", "setup", "friend", "party", "result"]) $(id).classList.toggle("hidden", id !== which);
}

function sheetsParty() {
  sheets("party");
}

let localGuide = [false, false];

function renderLocalGuides() {
  [0, 1].forEach((i) => {
    const btn = $(`localGuide${i}`);
    btn.setAttribute("aria-checked", String(localGuide[i]));
    btn.textContent = `Guide ${localGuide[i] ? "on" : "off"}`;
  });
}

// A seat's gutter guide or lane being changed from the lobby, by the host.
function onSeatAction(el, value) {
  const key = el.dataset.key;
  switch (el.dataset.act) {
    case "guide":
      if (P.role === "host") {
        saveGameSettings("bowling", { bumpers: !hostGuide() });
        broadcast();
      } else if (P.role === "guest") {
        const on = !P.seats.find((s) => s.id === P.guest?.id)?.bumpers;
        saveGameSettings("bowling", { bumpers: on });
        P.guest?.send({ type: "guide", on });
        const mine = P.seats.find((s) => s.id === P.guest?.id);
        if (mine) mine.bumpers = on;
      }
      break;
    case "remove":
      P.bots = P.bots.filter((b) => b.key !== key);
      broadcast();
      break;
    case "level": {
      const bot = P.bots.find((b) => b.key === key);
      if (bot && LEVELS.includes(value)) bot.level = value;
      broadcast();
      break;
    }
    case "lane": {
      const seats = liveSeats();
      const seat = seats.find((s) => s.key === key);
      const lane = Number(value);
      if (!seat || !Number.isInteger(lane) || lane === seat.lane) break;
      if (seats.filter((s) => s.lane === seat.lane).length < 2) toast("Every lane needs a player. Move another player here first.");
      else if (lane >= 0 && lane < laneTotal(seats.length)) P.laneOf[key] = lane;
      broadcast();
      break;
    }
    default:
      break;
  }
  render();
}

export function openFriend(game = currentGame()) {
  if (busy()) {
    toast("Finish this match first.");
    return;
  }
  if (P.role) {
    sheetsParty();
    render();
    return;
  }
  showSetup(game);
  const s = getSettings();
  $("localName0").value = s.local[0] || s.name || "";
  $("localName1").value = s.local[1] || "";
  // Bowling: each of the two has their own gutter guide.
  localGuide = [0, 1].map((i) => s.localGuide[i] ?? s.games.bowling?.bumpers === true);
  [0, 1].forEach((i) => $(`localGuide${i}`).classList.toggle("hidden", game !== "bowling"));
  renderLocalGuides();
  $("friendTitle").textContent = `Play a friend at ${GAMES[game].label}`;
  sheets("friend");
}

export function initParty({ joinCode = null, forceRelay = false } = {}) {
  $("friendBtnTray").addEventListener("click", () => openFriend());
  $("friendBackBtn").addEventListener("click", () => showSetup(currentGame()));
  $("localForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const a = cleanName($("localName0").value, "Player 1");
    const b = cleanName($("localName1").value, "Player 2");
    const game = currentGame();
    saveSettings({ local: [a, b], ...(game === "bowling" ? { localGuide: [...localGuide] } : {}) });
    const g = getSettings().games[game];
    if (game === "bowling") {
      // Two people on one lane, each with their own gutter guide.
      const players = [0, 1].map((i) => ({ bot: false, level: g.difficulty, bumpers: localGuide[i], lane: 0 }));
      startMatch({ mode: "local", names: [a, b], settings: { game, difficulty: g.difficulty, length: g.length, clock: g.clock, players, lanes: 1 } });
    } else startMatch({ mode: "local", names: [a, b], settings: { game, ...g } });
  });
  [0, 1].forEach((i) => {
    $(`localGuide${i}`).addEventListener("click", () => {
      localGuide[i] = !localGuide[i];
      renderLocalGuides();
    });
  });
  $("seatList").addEventListener("click", (e) => {
    const el = e.target.closest("button[data-act]");
    if (el) onSeatAction(el);
  });
  $("seatList").addEventListener("change", (e) => {
    const el = e.target.closest("select[data-act]");
    if (el) onSeatAction(el, el.value);
  });
  $("addBotBtn").addEventListener("click", () => {
    if (P.role !== "host" || !bowling() || P.bots.length + P.people.length + 1 >= MAX_PLAYERS) return;
    P.bots.push({ key: `bot${++P.botSeq}`, level: hostSettings().difficulty });
    broadcast();
    render();
  });
  const lanesBy = (d) => {
    P.laneCount = clamp(laneTotal(seatsNow().length) + d, 1, Math.min(MAX_LANES, seatsNow().length));
    broadcast();
    render();
  };
  $("lanesDown").addEventListener("click", () => lanesBy(-1));
  $("lanesUp").addEventListener("click", () => lanesBy(1));
  $("hostBtn").addEventListener("click", () => {
    sheetsParty();
    startHosting();
  });
  $("joinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    join($("joinInput").value);
  });
  $("partyStartBtn").addEventListener("click", startAsHost);
  $("newCodeBtn").addEventListener("click", newCode);
  $("partyRetryBtn").addEventListener("click", () => join(P.code));
  $("partyLeaveBtn").addEventListener("click", () => {
    leave();
    showSetup(currentGame());
  });
  $("copyLinkBtn").addEventListener("click", async () => {
    $("copyLinkLabel").textContent = (await copyText(joinLink(P.code))) ? "Link copied" : "Could not copy";
  });

  // Back from the background with a channel that died meanwhile.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (P.role) holdScreen();
    if (P.role === "guest" && P.status === "dropped") join(P.code);
  });

  // A join link, or the code this device used last.
  let remembered = "";
  try {
    remembered = localStorage.getItem(LAST_CODE_KEY) || "";
  } catch {
    // Storage blocked: nothing remembered.
  }
  const initial = normaliseCode(joinCode) || "";
  if (initial) {
    $("joinInput").value = initial;
    join(initial, { forceRelay });
  } else if (normaliseCode(remembered)) {
    $("joinInput").value = normaliseCode(remembered);
  }
  render();
}

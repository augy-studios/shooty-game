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
// Anyone can also join to watch, in any game: a watcher has no seat, sends
// nothing but its hello and its role changes, and follows the match live.
// Up to ten people watch, on top of the players. Whoever joins while a
// match is under way watches it, and has a seat in the next one if they
// came to play and one is free. Between matches each person can switch
// themselves, from watching to playing if there is a seat or back. When a
// match ends, Play again takes everyone back to this lobby, with the seats,
// bots and lanes as they were, and the host starts the next one.
//
// The host's state message carries the whole record only when it changed,
// and otherwise about every two seconds, so ten or twenty guests do not
// each get it twenty times a second; the clock and the hands still do.
//
// A seat is one player: the host first, then the guests in the order they
// joined, then the bots. In Bowling the host spreads the seats over the
// lanes and can move one to another lane; each person picks their own
// gutter guide (a bot never has one) and the host's difficulty sets every
// person's ball. A guest that drops mid match keeps its seat, and takes it
// back if the same browser tab comes back.
//
// Messages, all small and all checked on arrival:
//   guest to host   hello { v, name, bumpers, role, pid }, shot { lane, i, shot },
//                   live { lane, i, live }, guide { on }, role { role },
//                   bye           (role is "play" or "watch"; the hello
//                   also carries it in the link's metadata)
//   host to guest   state { v, phase, match, names, seats, watchers,
//                   settings, seed, snap }, notice { text },
//                   full { text }, old, kicked
//   ranked online matches: a guest sends the host ticket { id }, its own
//   ranked ticket id, privately; the host keeps it and never passes it on.
//   At the end the host reports the match with a map of seat to ticket id;
//   a ticket that comes after the report is sent in one more (js/late-seats.js).
//   chat (js/chat.js): a guest or watcher sends chat { text }; the host
//   cleans it, rate limits it, names it from its own list and sends every
//   guest chat { from, name, text }, or chatSlow to the sender alone. The
//   host removes a person with kicked, and refuses them for the session.
//   a seat is { id, name, bot, level, bumpers, lane }; a guest finds its
//   own by its id on the broker. A watcher is { id, name, next }, next
//   meaning it has a seat in the next match. snap.record is left out
//   when it has not changed.

import {
  Host, Guest, generateCode, normaliseCode, isValidCode, CODE_LENGTH, PROTOCOL_VERSION,
  getRelayIceServers, isRelayed, RELAY_TIMEOUT_MS,
} from "./net.js";
import { qrToSvg } from "./qr.js";
import { newSeed, cleanSeed } from "./seed.js";
import { GAMES, GAME_IDS, DIFFICULTIES, cleanGame, cleanDifficulty, cleanLength, cleanClock } from "./rules.js";
import { cleanRecord } from "./record.js";
import { cleanSeating, spread, MAX_PLAYERS, MAX_LANES, LEVELS } from "./lanes.js";
import { icon } from "./icons.js";
import { createChatPanel, makeChatRelay, makeBanList, loadBannedPids, saveBannedPids, chatEnabled } from "./chat.js";
import { getPlayerId, validPlayerId } from "./player-id.js";
import { MatchSearch, formatWait, MATCH_UNAVAILABLE, parseResume, serialiseResume, packReload, readReload } from "./matchmaking.js";
import { api, clientKey as apiClientKey } from "./api.js";
import { getSettings, saveSettings, saveGameSettings } from "./settings.js";
import { copyText, escapeHtml, store } from "./ui.js";
import { startMatch, startNetworkMatch, remoteShot, remoteLive, snapshot, applySnapshot, myLive, showSetup, currentGame, busy, toast, closeMatch } from "./game.js";

const HOST_CODE_KEY = "uwushooty.hostCode";
const LAST_CODE_KEY = "uwushooty.lastCode";
const CLIENT_KEY = "uwushooty.client"; // sessionStorage: this tab, so a reload takes its seat back
const RELOAD_KEY = "uwushooty.hostReload"; // sessionStorage: this tab's hosted code, to host it again after a reload
const MATCH_KEY = "uwushooty.onlineMatch"; // sessionStorage: this tab's online match, to reopen it after a reload
const RELAY_KEY = "uwushooty.relayCode"; // sessionStorage: the code that last needed the relay
const STALE_MS = 2000;
const HOST_SILENT_MS = 6000; // no state this long: the host is gone
const REJOIN_DELAYS = [1500, 3000, 5000]; // then every 5 s
const REJOIN_FOR_MS = 120000;
const TAKEN_TRIES = 10; // a reloaded host asking for its old code again
const TAKEN_RETRY_MS = 2000;
const PREFETCH_AFTER_MS = 5000;
const MAX_WATCHERS = 10;
const MAX_GUESTS = MAX_PLAYERS - 1 + MAX_WATCHERS;
const MATCH_JOIN_RETRY_MS = 2000; // a matched guest asks again this often...
const MATCH_JOIN_FOR_MS = 20000; // ...for this long, while the host registers
const MATCH_FILL_MS = 30000; // a matched host waits this long for the others
const FULL_RECORD_MS = 2000; // a guest gets the whole record at least this often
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
  people: [], // host: the guests, { client, id, name, bumpers, here, role }, in the order they joined; role is play or watch
  bots: [], // host: { key, level }
  botSeq: 0,
  laneCount: 1, // host: lanes wanted, held to what the seats allow
  laneOf: {}, // host: seat key -> lane
  laneSig: "", // host: the seats and lane count laneOf was spread for
  frozen: null, // host: the seats of the match under way
  seats: [], // guest: the host's seat list
  watchers: [], // guest: who is watching, { id, name, next }
  mine: "play", // guest: whether this device has a seat (play) or watches
  want: "play", // guest: what it asked to be, used when it joins again
  inMatch: false, // guest: the match or result screen is showing
  sent: new Map(), // host: guest id -> { key, at } of the record last sent
  phase: "lobby", // lobby | playing | done
  match: 0, // which match this is, counting up
  joined: 0, // guest: the match this device is in
  settings: null,
  seed: null,
  names: [],
  lastState: 0,
  takenTries: 0,
  mode: "direct", // guest: direct | relay, which attempt this is
  relayed: false, // guest: the open link goes through the relay
  race: null, // the ranked match's race id, from the host: sent to the guests
  starting: false, // host: asking the server for a ranked ticket
  kicked: false, // guest: the host removed this device
  online: null, // an online match: { role, size, players, settings, joinUntil, retry, fill, failed }
};
let search = null; // the MatchSearch under way, if any
let chat = null; // the chat panel, once the page is set up
let chatLive = false; // chat had a connected session, to clear it when that ends
const banned = makeBanList(); // host: people it removed, for the session

// The host's side of chat: the sender's name comes from the host's own list.
const relay = makeChatRelay({
  nameOf: (key) => (key === "host" ? myName() : personBy(key)?.here ? personBy(key).name : null),
  deliver: (m) => chat?.add(m),
  broadcast: (m) => P.host?.send(m),
  slow: (key) => (key === "host" ? chat?.slow() : P.host?.send({ type: "chatSlow" }, personBy(key)?.id)),
});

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
const playing = () => P.people.filter((p) => p.role === "play");
const watching = () => P.people.filter((p) => p.role === "watch");
// Host: whether a person could take a seat in the next match.
const seatFree = () => {
  const taken = 1 + playing().length + P.bots.length;
  return bowling() ? taken < MAX_PLAYERS : taken < 2;
};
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
  for (const p of P.people.filter((x) => x.role === "play")) out.push({ key: p.client, id: p.id ?? "", name: p.name, bot: false, level, bumpers: bowling() && p.bumpers, here: p.here });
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

// Host: the people with no seat in the match as it stands, for the lobby
// and for the guests.
function unseated() {
  const seated = new Set(seatsNow().map((s) => s.key));
  return P.people.filter((p) => !seated.has(p.client));
}

// What a guest is sent, for each seat.
const wireSeat = (s) => ({ id: s.id, name: s.name, bot: s.bot, level: s.level, bumpers: s.bumpers, lane: s.lane });

// Guest: who is watching, checked.
function cleanWatchers(list) {
  if (!Array.isArray(list) || list.length > MAX_WATCHERS + MAX_PLAYERS) return [];
  return list
    .filter((w) => w && typeof w === "object")
    .map((w) => ({ id: typeof w.id === "string" ? w.id.slice(0, 64) : "", name: cleanName(w.name, "Guest"), next: w.next === true }));
}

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
  if (P.status !== "connected" || !playing().some((p) => p.here)) return "Waiting for someone to join.";
  if (!bowling() && (playing().length !== 1 || P.bots.length)) {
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
        const n = playing().length;
        const w = watching().length;
        const more = w ? ` ${w === 1 ? "1 is" : `${w} are`} watching.` : "";
        return startBlock() || `${n === 1 ? "1 player has" : `${n} players have`} joined.${more} Start when you are all ready.`;
      }
      return guestConnectedText() + (P.relayed ? " Via relay." : "");
    }
    case "reconnecting":
      return "Host disconnected. Reconnecting.";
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
  if (P.phase === "playing" && P.joined !== P.match) return "A match is under way.";
  if (P.phase === "done") return "Match over. Waiting for the host to start the next one.";
  return P.mine === "watch" ? "Connected. You are watching. The host starts the match." : "Connected. Waiting for the host to start.";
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
  const kick = ctx.hosting && !s.bot && s.key !== "host" ? `<button class="seat-x seat-kick" type="button" data-act="kick" data-key="${key}" data-focus="kick:${key}" aria-label="Remove ${name}" title="Remove ${name}">${icon("close")}</button>` : "";
  return `<li class="seat${mine ? " me" : ""}${out}"><span class="seat-name">${name}</span><span class="seat-state">${state}</span>${kick}${remove}${bits.length ? `<div class="seat-opts">${bits.join("")}</div>` : ""}</li>`;
}

// Who is watching, with whether it is this device.
function watchRows() {
  if (P.role === "host") return unseated().map((p) => ({ key: p.client, name: p.name, next: p.role === "play", away: !p.here, mine: false }));
  if (P.role === "guest") return P.watchers.map((w) => ({ name: w.name, next: w.next, away: false, mine: w.id !== "" && w.id === P.guest?.id }));
  return [];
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
  if (hosting && playing().length === 0 && P.phase === "lobby") html += `<li class="seat out"><span class="seat-name">Waiting for a player</span></li>`;
  setHtml($("seatList"), html);
  show("seatList", Boolean(P.role) && Boolean(html));

  const rows = watchRows();
  setHtml(
    $("watchList"),
    rows
      .map((w) => `<li class="seat${w.mine ? " me" : ""}${w.away ? " out" : ""}"><span class="seat-name">${escapeHtml(w.name)}</span><span class="seat-state">${w.mine ? "You" : w.away ? "Away" : w.next ? "Plays next" : ""}</span>${w.key ? `<button class="seat-x seat-kick" type="button" data-act="kick" data-key="${escapeHtml(w.key)}" data-focus="kick:${escapeHtml(w.key)}" aria-label="Remove ${escapeHtml(w.name)}" title="Remove ${escapeHtml(w.name)}">${icon("close")}</button>` : ""}</li>`)
      .join(""),
  );
  show("watchBox", Boolean(P.role) && rows.length > 0);
  const guestLobby = P.role === "guest" && P.status === "connected" && P.phase === "lobby" && Boolean(P.settings);
  show("roleBtn", guestLobby);
  if (guestLobby) {
    const free = P.settings.game === "bowling" ? P.seats.length < MAX_PLAYERS : P.seats.length < 2;
    const sit = P.mine === "watch";
    $("roleLabel").textContent = sit ? "Play next match" : "Sit out and watch";
    $("roleBtn").disabled = sit ? !free : P.watchers.length >= MAX_WATCHERS;
    $("roleBtn").title = sit && !free ? "There is no free seat." : "";
  }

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
  show("newCodeBtn", hosting && P.phase !== "playing" && !P.online);
  renderOnline();
  show("partyRetryBtn", P.role === "guest" && !P.kicked && ["dropped", "unreachable", "error"].includes(P.status));
  syncChat();
  $("partyLeaveLabel").textContent = P.role ? "Leave" : "Cancel";
}

/* ---- chat ---- */

// Chat is there while connected in a session, and gone when it ends.
function syncChat() {
  if (!chat) return;
  const connected = P.role === "host" ? P.status === "connected" : P.role === "guest" && (P.status === "connected" || P.status === "stale");
  if (connected) chatLive = true;
  else if (chatLive && (!P.role || (P.role === "host" && P.status !== "connected") || (P.role === "guest" && ["error", "unreachable", "idle"].includes(P.status)))) {
    chatLive = false;
    chat.clear();
    if (!P.role) resetBans();
  }
  chat.sync(connected);
}

// Host: removed players' hidden ids outlive a reload that hosts the same code.
const BAN_PREFIX = "uwushooty";
function persistBans() {
  try {
    saveBannedPids(sessionStorage, BAN_PREFIX, P.code, banned.pids());
  } catch {
    // No sessionStorage: nothing kept.
  }
}
function restoreBans(code) {
  banned.clear();
  try {
    banned.restore(loadBannedPids(sessionStorage, BAN_PREFIX, code));
  } catch {
    // As above.
  }
}
function resetBans() {
  banned.clear();
  persistBans();
}

// A link that opened but has not said hello is held here, taking no seat and
// showing in no list. Banned or silent for PENDING_MS, it is dropped.
const PENDING_MS = 10000;
const pending = new Map();
function clearPending(id) {
  clearTimeout(pending.get(id));
  pending.delete(id);
}
function clearAllPending() {
  for (const t of pending.values()) clearTimeout(t);
  pending.clear();
}

// Host: remove a guest or watcher, after a confirm. They are refused for the
// rest of the session, by broker id and by browser.
function kickPerson(client) {
  const p = P.role === "host" ? personBy(client) : null;
  if (!p) return;
  if (!confirm(`Remove ${p.name}?`)) return;
  const id = p.id;
  banned.add({ id, client, pid: p.pid });
  persistBans();
  relay.forget(client);
  P.host.send({ type: "kicked" }, id);
  dropPerson(id);
  setTimeout(() => P.host?.dropPeer(id), 400);
  broadcast();
  render();
  toast(`${p.name} was removed.`);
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

async function startHosting(fixedCode = null) {
  if (P.host) return;
  // An online match hosts under the code the server gave out, and leaves the
  // personal host code alone.
  const stored = store.get(HOST_CODE_KEY);
  const code = fixedCode ?? (isValidCode(stored) ? normaliseCode(stored) : generateCode());
  if (!fixedCode) store.set(HOST_CODE_KEY, code);
  P.role = "host";
  P.code = code;
  restoreBans(code); // the same code after a reload keeps its bans; a new one starts clean
  P.message = "";
  $("hostCode").textContent = code;
  $("hostQr").innerHTML = qrToSvg(joinLink(code));
  $("copyLinkLabel").textContent = "Copy link";

  const host = new Host({ maxGuests: MAX_GUESTS });
  P.host = host;
  host.addEventListener("status", ({ detail }) => {
    if (host !== P.host) return;
    if (detail.taken && P.online && P.takenTries >= TAKEN_TRIES) {
      P.status = "error";
      P.message = "That match code was taken.";
      P.online.failed = true;
      forgetMatch();
      render();
      return;
    }
    if (detail.taken && P.takenTries < TAKEN_TRIES) {
      // The broker may still hold the code of the page that was reloaded.
      P.takenTries++;
      const again = P.code;
      stopHosting(null);
      P.status = "connecting";
      P.message = "Reopening your code.";
      render();
      setTimeout(() => {
        if (!P.host && P.role === "host" && P.code === again) startHosting(P.online ? again : null);
      }, TAKEN_RETRY_MS);
      return;
    }
    if (detail.taken) {
      P.takenTries = 0;
      newCode();
      return;
    }
    if (detail.status === "waiting") P.takenTries = 0;
    P.status = detail.status;
    P.message = detail.status === "error" ? detail.message : "";
    render();
  });
  host.addEventListener("join", ({ detail }) => {
    if (host !== P.host) return;
    clearPending(detail.id);
    pending.set(detail.id, setTimeout(() => {
      pending.delete(detail.id);
      if (host === P.host) host.dropPeer(detail.id);
    }, PENDING_MS));
  });
  host.addEventListener("leave", ({ detail }) => {
    clearPending(detail.id);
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

// What changes the record: another shot on any lane, a quit, the end, or
// another match.
function recordKey(snap) {
  const r = snap.record;
  return `${P.match}:${r.shots?.length ?? 0}:${(r.laneShots ?? []).map((l) => l.length).join(",")}:${r.quit ? 1 : 0}:${snap.over ? 1 : 0}`;
}

function stateBase() {
  const seats = seatsNow();
  return {
    type: "state",
    v: PROTOCOL_VERSION,
    phase: P.phase,
    match: P.match,
    names: seats.map((s) => s.name),
    seats: seats.map(wireSeat),
    watchers: unseated().map((p) => ({ id: p.here ? p.id : "", name: p.name, next: p.role === "play" })),
    settings: P.phase === "lobby" ? partySettings() : P.settings,
    seed: P.seed,
    race: P.race,
    sentAt: Date.now(),
  };
}

// One guest's state. Its snapshot has the record only if that changed since
// this guest last had it, or it has been a couple of seconds.
function sendState(id, base, snap, key, now) {
  let out = snap;
  if (snap) {
    const last = P.sent.get(id);
    if (last && last.key === key && now - last.at < FULL_RECORD_MS) {
      const { record, ...rest } = snap;
      out = rest;
    } else P.sent.set(id, { key, at: now });
  }
  P.host.send({ ...base, snap: out }, id);
}

function broadcast(only = null) {
  if (P.role !== "host" || !P.host) return;
  const base = stateBase();
  const snap = P.phase === "lobby" ? null : snapshot();
  const key = snap?.record ? recordKey(snap) : "";
  const now = performance.now();
  for (const id of only ? [only] : [...P.host.links.keys()]) sendState(id, base, snap, key, now);
}

// A guest that just joined or changed role: the whole record, at once.
function sendFull(id) {
  P.sent.delete(id);
  broadcast(id);
}

// A guest has left or dropped. Before a match it simply goes; during one
// its seat stays, away, for it to come back to.
function dropPerson(id) {
  const k = P.people.findIndex((p) => p.id === id);
  if (k < 0) return;
  const p = P.people[k];
  P.sent.delete(id);
  if (P.phase === "playing" && P.frozen?.some((s) => s.key === p.client)) p.here = false;
  else P.people.splice(k, 1);
}

// The seat in the match under way that a guest's link plays, or -1.
function seatOf(from) {
  const p = P.people.find((x) => x.id === from && x.here);
  return p ? (P.frozen?.findIndex((s) => s.key === p.client) ?? -1) : -1;
}

function refuse(from, text) {
  P.host.send({ type: "full", text }, from);
  setTimeout(() => P.host?.dropPeer(from), 400);
}

function onHostMessage(message, from) {
  switch (message.type) {
    case "hello": {
      if (message.v !== PROTOCOL_VERSION) {
        P.host.send({ type: "old" }, from);
        return;
      }
      clearPending(from);
      const meta = P.host.links.get(from)?.metadata;
      const client = typeof meta?.client === "string" && meta.client ? meta.client.slice(0, 32) : from;
      const pid = validPlayerId(message.pid); // hidden: never shown, relayed or sent on
      if (banned.has({ id: from, client, pid })) {
        P.host.send({ type: "kicked" }, from);
        setTimeout(() => P.host?.dropPeer(from), 400);
        return;
      }
      let p = P.people.find((x) => x.client === client);
      if (!p) {
        let role = meta?.role === "watch" ? "watch" : "play";
        let note = "";
        if (role === "play" && !seatFree()) {
          role = "watch";
          note = "All the seats are taken, so you are watching.";
        }
        if (role === "watch" && watching().length >= MAX_WATCHERS) {
          refuse(from, note ? "This party is full." : "Ten people are already watching this party.");
          return;
        }
        p = { client, id: from, name: cleanName(meta?.name, "Guest"), bumpers: meta?.bumpers === true, here: true, role };
        P.people.push(p);
        if (note) P.host.send({ type: "notice", text: note }, from);
      }
      p.id = from;
      p.here = true;
      if (pid) p.pid = pid;
      if (typeof message.name === "string") p.name = cleanName(message.name, p.name);
      if (typeof message.bumpers === "boolean" && P.phase === "lobby") p.bumpers = message.bumpers;
      sendFull(from);
      render();
      checkFilled();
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
    case "role": {
      // Between matches, a person switches themselves, never anybody else.
      const p = P.people.find((x) => x.id === from);
      if (!p || P.phase !== "lobby" || (message.role !== "play" && message.role !== "watch") || message.role === p.role) return;
      if (message.role === "play" && !seatFree()) {
        P.host.send({ type: "notice", text: "There is no free seat." }, from);
        return;
      }
      if (message.role === "watch" && watching().length >= MAX_WATCHERS) {
        P.host.send({ type: "notice", text: "Ten people are already watching." }, from);
        return;
      }
      // A new seat goes last, as a new guest's does.
      P.people.splice(P.people.indexOf(p), 1);
      p.role = message.role;
      P.people.push(p);
      broadcast();
      render();
      break;
    }
    case "chat": {
      const p = P.people.find((x) => x.id === from && x.here);
      if (p) relay.post(p.client, message.text);
      break;
    }
    case "ticket": {
      // A guest's ranked ticket, for the host's report. Kept here, never sent on.
      const p = P.people.find((x) => x.id === from && x.here);
      if (p && typeof message.id === "string" && RACE_ID.test(message.id)) {
        p.ticket = message.id;
        hostHooks.lateTicket?.(); // after the host's report: one more, with this seat (js/late-seats.js)
      }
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
      if (P.people.length === 0 && !P.online) newCode();
      else render();
      break;
    default:
      break; // Unknown types are ignored, never thrown on.
  }
}

function newCode() {
  if (P.online) return;
  session.remove(RELOAD_KEY);
  stopHosting();
  P.people = [];
  resetBans();
  store.remove(HOST_CODE_KEY);
  startHosting();
}

// `farewell` is what the guests are told as the host goes.
function stopHosting(farewell = { type: "bye" }) {
  clearAllPending();
  P.host?.close(farewell);
  P.host = null;
}

const RACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Why a ranked ticket did not come, in a few words for "Unranked: ...".
function rankedReason(err) {
  switch (err?.code) {
    case "not_configured": return "the leaderboard is not set up on this site.";
    case "offline": return "no connection to the leaderboard.";
    case "race_full": return "every seat in the ranked match was taken.";
    case "race_over": case "no_race": return "the ranked match had expired.";
    default: return "the leaderboard could not be reached.";
  }
}

// Host: a ranked ticket for this match, and its race, or why not.
async function rankedStart(settings, humans) {
  try {
    const t = await api.startRace(settings, humans);
    if (!t?.game_id || !t.race_id || !cleanSeed(t.seed)) throw new Error("bad ticket");
    return { ticket: { id: t.game_id, seed: t.seed, race: true }, race: t.race_id, reason: null };
  } catch (err) {
    return { ticket: null, race: null, reason: rankedReason(err) };
  }
}

// Guest: its own ticket in the host's race, on the host's seed and settings,
// or why not. A watcher has none.
async function rankedJoin(race, seed, settings) {
  try {
    const t = await api.joinRace(race);
    if (t?.seed !== seed || t.game !== settings.game || t.difficulty !== settings.difficulty || t.length !== settings.length || Number(t.clock) !== Number(settings.clock)) {
      return { ticket: null, reason: "the match did not agree with its ticket." };
    }
    // Told to the host alone, which names this seat to the server.
    P.guest?.send({ type: "ticket", id: t.game_id });
    return { ticket: { id: t.game_id, seed: t.seed, race: true }, reason: null };
  } catch (err) {
    return { ticket: null, reason: rankedReason(err) };
  }
}

async function startAsHost() {
  if (P.role !== "host" || P.phase === "playing" || P.starting) return;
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
  // Ranked: every person with a seat gets a ticket of their own in one race
  // on the server's seed. If that cannot be had the match is Unranked, on a
  // seed dealt here.
  P.starting = true;
  P.people.forEach((p) => (p.ticket = null)); // each match, new tickets
  render();
  const ranked = await rankedStart(settings, seats.filter((s) => !s.bot).length);
  P.starting = false;
  if (P.role !== "host" || P.phase === "playing") return;
  P.frozen = seats;
  P.settings = settings;
  P.seed = ranked.ticket?.seed ?? newSeed();
  P.race = ranked.race;
  if (!ranked.ticket) toast(`Unranked: ${ranked.reason}`);
  P.match += 1;
  P.phase = "playing";
  P.names = seats.map((s) => s.name);
  startNetworkMatch({ seed: P.seed, settings: P.settings, names: P.names, me: 0, hooks: hostHooks, ticket: ranked.ticket, unranked: ranked.reason });
  broadcast();
  render();
}

// The match is over and the host is done with it: everyone is back in the
// lobby with the seats, bots and lanes as they were, and the host starts
// the next match from there.
function toLobby() {
  if (P.role !== "host") return;
  closeMatch();
  P.phase = "lobby";
  P.frozen = null;
  hostHooks.lateTicket = null;
  P.people = P.people.filter((p) => p.here);
  P.sent.clear();
  sheetsParty();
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
  again: () => toLobby(),
  // Set by js/game.js while a ranked match's end is on screen, after the
  // host's report went through; a ticket that arrives then is sent on.
  lateTicket: null,
  // Ranked online match: seat -> ticket id of each guest who told us theirs.
  seatTickets() {
    const out = {};
    (P.frozen ?? []).forEach((s, k) => {
      const t = k > 0 && !s.bot ? personBy(s.key)?.ticket : null;
      if (t) out[k] = t;
    });
    return out;
  },
  // Whether the person in a seat is still connected: the host and the bots
  // always are.
  present(seat) {
    const s = P.frozen?.[seat];
    return Boolean(s) && (s.key === "host" || s.bot || Boolean(personBy(s.key)?.here));
  },
};

/* ---- online matches ---- */

const matchSizes = () => (currentGame() === "bowling" ? Array.from({ length: MAX_PLAYERS - 1 }, (_, k) => k + 2) : [2]);

// What this player would host with, as short display strings.
function matchOptions() {
  const h = hostSettings();
  const g = GAMES[h.game];
  const out = { game: g.label, difficulty: DIFFICULTIES[h.difficulty].label, length: `${g.lengths[h.length]}${g.lengthUnit ? ` ${g.lengthUnit}` : ""}` };
  if (h.clock) out.clock = `${h.clock} s a shot`;
  return out;
}

function renderMatchBox() {
  const sizes = matchSizes();
  show("matchSizeRow", sizes.length > 1);
  const sel = $("matchSize");
  if (sel.dataset.game !== currentGame()) {
    const keep = Number(sel.value);
    sel.innerHTML = sizes.map((n) => `<option value="${n}">${n} players</option>`).join("");
    sel.value = String(sizes.includes(keep) ? keep : 2);
    sel.dataset.game = currentGame();
  }
  show("matchIdle", !search);
  show("matchSearching", Boolean(search) || !$("matchError").classList.contains("hidden"));
}

function startSearch() {
  if (search || P.role) return;
  clearOnline();
  const sizes = matchSizes();
  const size = sizes.includes(Number($("matchSize").value)) ? Number($("matchSize").value) : 2;
  const game = currentGame();
  const label = GAMES[game].label;
  const mine = new MatchSearch({
    clientKey: apiClientKey(),
    game,
    size,
    code: generateCode(),
    name: getSettings().name ?? "",
    settings: matchOptions(),
  });
  search = mine;
  mine.addEventListener("status", ({ detail }) => {
    if (mine !== search) return;
    const others = Math.max(0, detail.searching - 1);
    $("matchStatus").textContent = `Searching for ${label} players\u2026 ${formatWait(detail.waitedMs)}${detail.searching > 0 ? `, ${others === 1 ? "1 other is" : `${others} others are`} searching` : ""}`;
  });
  mine.addEventListener("error", ({ detail }) => {
    if (mine !== search) return;
    search = null;
    $("matchError").textContent = detail.message || MATCH_UNAVAILABLE;
    show("matchError", true);
    renderMatchBox();
  });
  mine.addEventListener("matched", ({ detail }) => {
    if (mine !== search) return;
    search = null;
    onMatched(detail, game);
  });
  $("matchStatus").textContent = `Searching for ${label} players\u2026 0:00`;
  show("matchError", false);
  mine.start();
  renderMatchBox();
}

function cancelSearch() {
  const s = search;
  search = null;
  s?.cancel();
  show("matchError", false);
  renderMatchBox();
}

// The online match this tab is in, kept so a reload reopens it as a party.
function rememberMatch(m, game) {
  session.set(MATCH_KEY, serialiseResume({ role: m.role, code: m.code, game, size: m.size, players: m.players, settings: m.settings }));
}

function forgetMatch() {
  session.remove(MATCH_KEY);
}

function clearOnline() {
  forgetMatch();
  if (!P.online) return;
  clearTimeout(P.online.retry);
  clearTimeout(P.online.fill);
  P.online = null;
}

function onMatched(m, game) {
  rememberMatch(m, game);
  const players = [...m.players].sort((a, b) => Number(b.host) - Number(a.host));
  P.online = { role: m.role, size: m.size, players, settings: m.settings, joinUntil: Date.now() + MATCH_JOIN_FOR_MS, retry: null, fill: null, failed: false };
  show("matchError", false);
  sheetsParty();
  if (m.role === "host") {
    startHosting(m.code);
    P.online.fill = setTimeout(fillTimeout, MATCH_FILL_MS);
  } else join(m.code, { role: "play" });
  render();
}

// Host: how many players are in, the host included.
const presentPlayers = () => 1 + playing().filter((p) => p.here).length;

// Host: the match starts once everyone matched is here.
function checkFilled() {
  const o = P.online;
  if (!o || o.role !== "host" || o.resumed || P.phase !== "lobby" || P.status !== "connected") return;
  if (presentPlayers() >= o.size) {
    clearTimeout(o.fill);
    startAsHost();
  }
}

// Host: 30 s on, start with whoever is here, or give up.
function fillTimeout() {
  const o = P.online;
  if (!o || o.role !== "host" || P.phase !== "lobby") return;
  if (presentPlayers() >= 2) {
    startAsHost();
    return;
  }
  stopHosting();
  forgetMatch();
  P.status = "error";
  P.message = "Nobody joined the match.";
  o.failed = true;
  render();
}

function searchAgain() {
  leave();
  showSetup(currentGame());
  openFriend();
  startSearch();
}

function renderOnline() {
  const o = P.online;
  show("matchFound", Boolean(o));
  $("partyTitle").textContent = o ? "Online match" : "Play on this network";
  if (!o) return;
  $("matchPlayers").innerHTML = o.players.map((p) => `<li class="seat"><span class="seat-name">${escapeHtml(p.name || "Player")}</span><span class="seat-state">${p.host ? "Host" : ""}</span></li>`).join("");
  const opts = Object.values(o.settings ?? {}).map((v) => String(v)).join(", ");
  const note = o.resumed && o.role === "host" ? `Reopened your online match: players can rejoin with code ${P.code}. Start it when you are ready. ` : "";
  $("matchOptions").textContent = note + (opts ? `Host's options: ${opts}.` : "");
  const dead = o.failed || (P.role === "guest" && ["error", "unreachable"].includes(P.status));
  show("matchAgainBtn", dead);
}

// A reload during an online match: reopen it as an ordinary party, same game
// and same code. The host hosts the code again (the personal host code is left
// alone) and starts by hand; a guest joins it again, retrying while the host
// is itself reloading. No new search is started.
function resumeMatch(m) {
  showSetup(m.game);
  const players = [...m.players].sort((a, b) => Number(b.host) - Number(a.host));
  P.online = { role: m.role, size: m.size, players, settings: m.settings, joinUntil: Date.now() + MATCH_JOIN_FOR_MS, retry: null, fill: null, failed: false, resumed: true };
  sheetsParty();
  if (m.role === "host") startHosting(m.code);
  else join(m.code, { role: "play" });
  render();
}

// A reload while hosting: host the same code again, no tap needed.
function reopenHosting(code) {
  session.remove(RELOAD_KEY);
  if (store.get(HOST_CODE_KEY) !== code) store.set(HOST_CODE_KEY, code);
  sheetsParty();
  startHosting();
  toast(`Reopened your game. Players can rejoin with code ${code}.`);
}

/* ---- joining ---- */

async function join(input, { forceRelay = false, role = P.want } = {}) {
  const code = normaliseCode(input);
  if (!isValidCode(code)) {
    P.status = "error";
    P.message = `A code is ${CODE_LENGTH} characters.`;
    render();
    $("joinInput").classList.add("shake");
    setTimeout(() => $("joinInput").classList.remove("shake"), 320);
    return;
  }
  stopRejoin();
  P.role = "guest";
  P.kicked = false;
  P.code = code;
  P.want = role === "watch" ? "watch" : "play";
  P.mine = P.want;
  P.message = "";
  P.phase = "lobby";
  P.settings = null;
  P.watchers = [];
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
    await guest.connect(P.code, { name: myName(), client: clientId(), bumpers: hostGuide(), role: P.want }, {
      iceServers,
      timeoutMs: mode === "relay" ? RELAY_TIMEOUT_MS : undefined,
      // The hidden id goes in the hello over the data channel only, never in
      // the metadata above, which passes through the signalling server.
      hello: { name: myName(), bumpers: hostGuide(), role: P.want, pid: getPlayerId() },
    });
    if (guest === P.guest) store.set(LAST_CODE_KEY, P.code);
  } catch {
    if (guest !== P.guest) return;
    P.status = "error";
    P.message = "Could not load pairing. Check your connection.";
    render();
  }
  startBeat();
}

/* ---- the host went away: keep asking for the same code ---- */

let rejoin = null; // { until, n, timer } while a guest is trying to get back

function stopRejoin() {
  if (rejoin) clearTimeout(rejoin.timer);
  rejoin = null;
}

// The host is gone, for a reload or a dead link: hang up and retry the code.
function hostGone(text = "Host disconnected. Reconnecting.") {
  if (P.role !== "guest" || P.kicked) return;
  const guest = P.guest;
  P.guest = null; // first, so its closing status is ignored
  guest?.close();
  if (!rejoin) {
    rejoin = { until: Date.now() + REJOIN_FOR_MS, n: 0, timer: null };
    if (P.inMatch) toast(text);
  }
  P.status = "reconnecting";
  P.message = text;
  render();
  scheduleRejoin();
}

function scheduleRejoin() {
  if (!rejoin) return;
  clearTimeout(rejoin.timer);
  if (Date.now() >= rejoin.until) {
    // Given up: the retry button shows, never a frozen board.
    stopRejoin();
    P.status = "dropped";
    P.message = "";
    if (P.inMatch) {
      P.inMatch = false;
      closeMatch();
      sheetsParty();
    }
    render();
    return;
  }
  const delay = REJOIN_DELAYS[Math.min(rejoin.n++, REJOIN_DELAYS.length - 1)];
  const code = P.code;
  rejoin.timer = setTimeout(() => {
    if (!rejoin || P.role !== "guest" || P.code !== code) return;
    attempt(session.get(RELAY_KEY) === code ? "relay" : "direct");
  }, delay);
}

function onGuestStatus(guest, detail) {
  if (rejoin) {
    if (detail.status === "connected") stopRejoin();
    else if (detail.status === "connecting") return; // the status text stays
    else if (detail.status === "unreachable" && P.mode === "direct") {
      attempt("relay");
      return;
    } else if (["dropped", "unreachable", "error"].includes(detail.status)) {
      // peer-unavailable here is a host that has not registered yet.
      scheduleRejoin();
      return;
    }
  } else if (detail.status === "dropped" && P.role === "guest" && !P.kicked) {
    hostGone();
    return;
  }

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

  // A matched guest may be ahead of its host on the broker: ask again.
  if (P.online && detail.status === "error" && detail.code === "peer-unavailable") {
    if (Date.now() < P.online.joinUntil) {
      P.status = "connecting";
      P.message = "";
      clearTimeout(P.online.retry);
      const code = P.code;
      P.online.retry = setTimeout(() => {
        if (P.online && P.role === "guest" && P.code === code) join(code, { role: "play" });
      }, MATCH_JOIN_RETRY_MS);
      render();
      return;
    }
    P.online.failed = true;
    detail = { ...detail, message: "The host did not show up." };
  }
  if (P.online && ["error", "unreachable"].includes(detail.status)) forgetMatch();
  P.status = detail.status;
  P.message = detail.status === "error" ? detail.message : "";
  if (detail.status === "connected") {
    if (P.mode === "relay") session.set(RELAY_KEY, P.code);
    else session.remove(RELAY_KEY);
    P.lastState = performance.now();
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
  if (message.type === "host-reload") {
    hostGone();
    return;
  }
  if (message.type === "bye") {
    stopRejoin();
    const guest = P.guest;
    P.guest = null;
    guest?.close();
    forgetMatch();
    P.status = "error";
    P.message = "The host left the game.";
    if (P.inMatch) {
      P.inMatch = false;
      closeMatch();
    }
    chatLive = false;
    chat?.clear();
    sheetsParty();
    render();
    return;
  }
  if (message.type === "full") {
    stopRejoin();
    // Closed first: its idle status would otherwise wipe the message.
    const guest = P.guest;
    P.guest = null;
    guest?.close();
    P.status = "error";
    forgetMatch();
    P.message = typeof message.text === "string" ? message.text.slice(0, 120) : "This party is full.";
    render();
    return;
  }
  if (message.type === "kicked") {
    stopRejoin();
    const guest = P.guest;
    P.guest = null;
    guest?.close();
    store.remove(LAST_CODE_KEY);
    session.remove(RELAY_KEY);
    forgetMatch();
    P.kicked = true;
    P.status = "error";
    P.message = "The host removed you from the game.";
    if (P.inMatch) {
      P.inMatch = false;
      closeMatch();
    }
    chatLive = false;
    chat?.clear();
    sheetsParty();
    render();
    return;
  }
  if (message.type === "chat") {
    if (chatEnabled()) chat?.add({ from: message.from, name: typeof message.name === "string" ? cleanName(message.name, "Guest") : message.name, text: message.text });
    return;
  }
  if (message.type === "chatSlow") {
    chat?.slow();
    return;
  }
  if (message.type === "notice") {
    if (typeof message.text === "string") toast(message.text.slice(0, 120));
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
  P.race = typeof message.race === "string" && RACE_ID.test(message.race) ? message.race : null;
  P.seats = cleanSeats(message.seats) ?? [];
  P.names = P.seats.map((s) => s.name);

  P.watchers = cleanWatchers(message.watchers);

  // Whether this device has a seat. One that has none watches.
  const me = P.seats.findIndex((s) => s.id !== "" && s.id === P.guest?.id);
  const queued = P.watchers.some((w) => w.id !== "" && w.id === P.guest?.id && w.next);
  P.mine = me >= 0 || queued ? "play" : "watch";
  P.want = P.mine;

  // A new match under way: join it, in a seat if there is one, otherwise
  // as a watcher. One that has already ended is left alone.
  const whole = P.settings?.players ? P.settings.players.length === P.seats.length : P.seats.length === 2;
  const open = P.phase === "playing" || (P.phase === "done" && me >= 0);
  if (open && P.match !== P.joined && P.seed && P.settings && whole) {
    P.joined = P.match;
    P.inMatch = true;
    // Its own ticket in the host's race, when the host's match is ranked.
    const { seed, settings, names, race } = { seed: P.seed, settings: P.settings, names: P.names, race: P.race };
    const ticket = me < 0 ? Promise.resolve({ ticket: null, reason: "you are watching." }) : race ? rankedJoin(race, seed, settings) : Promise.resolve({ ticket: null, reason: "the host's match is not ranked." });
    ticket
      .then((t) => {
        if (!t.ticket && me >= 0) toast(`Unranked: ${t.reason}`);
        return startNetworkMatch({ seed, settings, names, me, hooks: guestHooks, ticket: t.ticket, unranked: t.reason });
      })
      .then(() => follow(message));
  } else if (P.joined === P.match && P.inMatch) follow(message);
  // The host sent everyone back to the lobby.
  if (P.phase === "lobby" && P.inMatch) {
    P.inMatch = false;
    closeMatch();
    sheetsParty();
  }
  render();
}

// The host's record and clock, onto this device's match.
function follow(message) {
  const snap = message.snap;
  if (!snap) return;
  // The record comes only when it has changed; without it only the clock
  // and the hands are applied.
  const record = snap.record === undefined ? undefined : cleanRecord(snap.record, { lanes: true });
  if (record === null) return;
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
  // Back to the lobby; the host starts the next match from there.
  again() {
    P.inMatch = false;
    closeMatch();
    sheetsParty();
    render();
  },
};

/* ---- the beat: 20 a second ---- */

function startBeat() {
  if (beat) return;
  beat = setInterval(() => {
    if (P.role === "host") broadcast();
    if (P.role === "guest") {
      const mine = P.mine === "play" ? myLive() : null;
      if (mine) P.guest?.send({ type: "live", ...mine });
      const quiet = performance.now() - P.lastState;
      if (P.status === "connected" && quiet > STALE_MS) {
        P.status = "stale";
        render();
      }
      if (P.status === "stale" && quiet > HOST_SILENT_MS) hostGone();
    }
    if (!P.role) {
      clearInterval(beat);
      beat = null;
    }
  }, 50);
}

/* ---- leaving ---- */

function leave() {
  session.remove(RELOAD_KEY);
  clearOnline();
  chatLive = false;
  chat?.clear();
  resetBans();
  clearAllPending();
  stopRejoin();
  P.takenTries = 0;
  P.kicked = false;
  P.race = null;
  P.starting = false;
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
  P.inMatch = false;
  P.sent.clear();
  P.watchers = [];
  P.mine = "play";
  P.want = "play";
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
    case "kick":
      kickPerson(key);
      return;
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
  renderMatchBox();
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
  $("friendBackBtn").addEventListener("click", () => {
    cancelSearch();
    showSetup(currentGame());
  });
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
  $("watchList").addEventListener("click", (e) => {
    const el = e.target.closest("button[data-act]");
    if (el) onSeatAction(el);
  });
  chat = createChatPanel({
    send: (text) => (P.role === "host" ? relay.post("host", text) : P.guest?.send({ type: "chat", text })),
    self: () => (P.role === "host" ? "host" : clientId()),
    people: () => (P.role === "host" ? P.people.filter((p) => p.here).map((p) => ({ key: p.client, name: p.name })) : []),
    kick: (key) => kickPerson(key),
  });
  // The lobby has its own chat button; a match has the floating one.
  new MutationObserver(() => chat.sync()).observe($("party"), { attributes: true, attributeFilter: ["class"] });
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
  // The search ends when the panel closes.
  new MutationObserver(() => {
    if (search && $("friend").classList.contains("hidden")) cancelSearch();
  }).observe($("friend"), { attributes: true, attributeFilter: ["class"] });
  $("matchBtn").addEventListener("click", startSearch);
  $("matchCancelBtn").addEventListener("click", cancelSearch);
  $("matchAgainBtn").addEventListener("click", searchAgain);
  $("hostBtn").addEventListener("click", () => {
    cancelSearch();
    clearOnline();
    sheetsParty();
    startHosting();
  });
  $("joinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    cancelSearch();
    clearOnline();
    join($("joinInput").value, { role: "play" });
  });
  $("joinWatchBtn").addEventListener("click", () => {
    cancelSearch();
    clearOnline();
    join($("joinInput").value, { role: "watch" });
  });
  $("roleBtn").addEventListener("click", () => {
    if (P.role !== "guest" || P.phase !== "lobby") return;
    P.guest?.send({ type: "role", role: P.mine === "play" ? "watch" : "play" });
  });
  $("partyStartBtn").addEventListener("click", startAsHost);
  $("newCodeBtn").addEventListener("click", newCode);
  $("partyRetryBtn").addEventListener("click", () => join(P.code, { role: P.want }));
  $("partyLeaveBtn").addEventListener("click", () => {
    leave();
    showSetup(currentGame());
  });
  $("copyLinkBtn").addEventListener("click", async () => {
    $("copyLinkLabel").textContent = (await copyText(joinLink(P.code))) ? "Link copied" : "Could not copy";
  });

  // A reload or close: tell the guests, who then keep asking for this code.
  window.addEventListener("pagehide", (e) => {
    if (P.role !== "host" || e.persisted) return;
    if (!P.online && (P.host?.links.size || P.phase === "playing")) session.set(RELOAD_KEY, packReload(P.code));
    P.host?.send({ type: "host-reload" });
  });

  // Back from the background with a channel that died meanwhile.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (P.role) holdScreen();
    if (P.role === "guest" && P.status === "dropped") join(P.code, { role: P.want });
  });

  // A join link, or the code this device used last.
  let remembered = "";
  try {
    remembered = localStorage.getItem(LAST_CODE_KEY) || "";
  } catch {
    // Storage blocked: nothing remembered.
  }
  const initial = normaliseCode(joinCode) || "";
  const resume = parseResume(session.get(MATCH_KEY), GAME_IDS);
  if (initial) {
    forgetMatch(); // a join link is a new party
    $("joinInput").value = initial;
    join(initial, { forceRelay });
  } else if (resume) {
    resumeMatch(resume);
  } else if (readReload(session.get(RELOAD_KEY), isValidCode)) {
    reopenHosting(readReload(session.get(RELOAD_KEY), isValidCode));
  } else {
    forgetMatch(); // stale or damaged
    if (normaliseCode(remembered)) $("joinInput").value = normaliseCode(remembered);
  }
  render();
}

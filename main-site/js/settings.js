// Player settings, after MRT Station Guesser's: the leaderboard name, saved
// ahead of time under the same check a submission gets, the switches, and
// the graphics quality. Kept in this browser. Each game's difficulty,
// length and shot clock are kept here too, but picked on its start panel
// rather than in the window.

import { api } from "./api.js";
import { GAME_IDS, cleanDifficulty, cleanLength, cleanClock } from "./rules.js";
import { openModal, store } from "./ui.js";

const STORAGE = "uwushooty.settings";

const DEFAULTS = {
  name: null,
  auto_submit: false,
  auto_replay: true,
  aim_help: true,
  sound: true,
  heartbeat: true,
  haptics: true,
  // A bowling party's other lanes, drawn live in their tiles.
  lane_views: true,
  quality: "high",
  // Per game: { difficulty, length, clock }, and bowling's gutter guide
  // (bumpers).
  games: {},
  // The names last used for a match on one device.
  local: ["", ""],
  // Whether each of those two has their gutter guide up in Bowling; null
  // until they pick, when the bowling setting is what they start from.
  localGuide: [null, null],
};

// The switches in the window, in the order they appear.
const SWITCHES = ["auto_submit", "auto_replay", "aim_help", "sound", "heartbeat", "haptics", "lane_views"];

let current = null;
const listeners = new Set();

function load() {
  const saved = store.getJSON(STORAGE) ?? {};
  const out = { ...DEFAULTS, games: {} };
  if (typeof saved.name === "string" && saved.name.trim()) out.name = saved.name.trim();
  for (const key of SWITCHES) if (typeof saved[key] === "boolean") out[key] = saved[key];
  out.quality = saved.quality === "low" ? "low" : "high";
  for (const game of GAME_IDS) {
    const g = saved.games?.[game] ?? {};
    out.games[game] = { difficulty: cleanDifficulty(g.difficulty), length: cleanLength(g.length), clock: cleanClock(g.clock) };
    if (game === "bowling") out.games[game].bumpers = g.bumpers === true;
  }
  if (Array.isArray(saved.local)) out.local = [0, 1].map((i) => (typeof saved.local[i] === "string" ? saved.local[i].slice(0, 20) : ""));
  if (Array.isArray(saved.localGuide)) out.localGuide = [0, 1].map((i) => (typeof saved.localGuide[i] === "boolean" ? saved.localGuide[i] : null));
  // Adding matches automatically needs a name to add them under.
  if (!out.name) out.auto_submit = false;
  return out;
}

export function getSettings() {
  current ??= load();
  return { ...current, games: { ...current.games }, local: [...current.local], localGuide: [...current.localGuide] };
}

export function saveSettings(changes) {
  current = { ...getSettings(), ...changes };
  if (!current.name) current.auto_submit = false;
  store.set(STORAGE, current);
  render();
  listeners.forEach((fn) => fn(getSettings()));
  return getSettings();
}

export function saveGameSettings(game, changes) {
  const games = getSettings().games;
  games[game] = { ...games[game], ...changes };
  return saveSettings({ games });
}

export function onSettings(fn) {
  listeners.add(fn);
}

const $ = (id) => document.getElementById(id);

function render() {
  const s = getSettings();
  $("clearNameBtn").classList.toggle("hidden", !s.name);
  $("savedName").textContent = `Now: ${s.name ?? "Not set"}`;

  document.querySelectorAll("#settingsModal [data-setting]").forEach((el) => {
    const on = s[el.dataset.setting];
    el.setAttribute("aria-checked", String(on));
    el.querySelector(".switch-state").textContent = on ? "On" : "Off";
  });
  document.querySelectorAll("#qualityPick [data-quality]").forEach((el) => {
    el.setAttribute("aria-checked", String(el.dataset.quality === s.quality));
  });
  const auto = document.querySelector('[data-setting="auto_submit"]');
  auto.disabled = !s.name;
  $("autoNote").classList.toggle("hidden", Boolean(s.name));
}

async function onSaveName(event) {
  event.preventDefault();
  const input = $("settingsName");
  const msg = $("nameMsg");
  const name = input.value.trim();
  if (!name) {
    msg.textContent = "Enter a name.";
    input.focus();
    return;
  }
  $("saveNameBtn").disabled = true;
  msg.textContent = "";
  try {
    // The API cleans and checks it, the same check a submission gets.
    const result = await api.checkName(name);
    saveSettings({ name: result.name });
    input.value = "";
    msg.textContent = "Saved.";
  } catch (err) {
    msg.textContent =
      err.code === "offline"
        ? "Checking a name needs a connection."
        : err.message || "That did not go through. Try again in a moment.";
  } finally {
    $("saveNameBtn").disabled = false;
  }
}

export function openSettings() {
  $("nameMsg").textContent = "";
  $("settingsName").value = "";
  render();
  openModal("settingsModal");
}

export function initSettings() {
  $("settingsBtn").addEventListener("click", openSettings);
  $("nameForm").addEventListener("submit", onSaveName);
  $("clearNameBtn").addEventListener("click", () => {
    saveSettings({ name: null });
    $("nameMsg").textContent = "Name cleared.";
  });
  document.querySelectorAll("#settingsModal [data-setting]").forEach((el) => {
    el.addEventListener("click", () => saveSettings({ [el.dataset.setting]: !getSettings()[el.dataset.setting] }));
  });
  $("qualityPick").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-quality]");
    if (btn) saveSettings({ quality: btn.dataset.quality });
  });
  render();
}

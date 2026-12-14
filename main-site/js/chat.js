// Live chat in a party or an online match, peer to peer over the game's own
// connection, relayed by the host. Nothing is sent to or kept by a server,
// and it is gone when the game ends. The word filter and limits are in
// js/chat-core.js (the same file in every uwu game).
//
// Two parts:
//   makeChatRelay, makeBanList  no DOM, so scripts/test-chat.mjs can run them.
//                               The host's side: clean, rate limit, name,
//                               relay; and who it has removed.
//   createChatPanel             the button and panel. Text goes in with
//                               textContent only, never innerHTML.

import { validPlayerId } from "./player-id.js";
import { cleanChat, makeRateLimit, QUICK_CHAT, CHAT_MAX, CHAT_KEEP, chatEnabled, setChatEnabled } from "./chat-core.js";

export { chatEnabled, setChatEnabled, CHAT_MAX, CHAT_KEEP };

// A raw message is cut to this before it is cleaned, so a huge one costs little.
const RAW_MAX = 1000;

// The host's relay. `nameOf(key)` is the sender's name from the host's own
// player list, or null for somebody not in it; names never come from a
// message. `deliver(msg)` shows it on the host's screen, `broadcast(msg)`
// sends it to every guest, and `slow(key)` tells one sender to slow down.
// Returns "ok", "slow" or "dropped".
export function makeChatRelay({ nameOf, deliver, broadcast, slow }) {
  const limit = makeRateLimit();
  return {
    post(from, raw, now = Date.now()) {
      if (typeof raw !== "string") return "dropped";
      const name = nameOf(from);
      if (name === null || name === undefined) return "dropped";
      const text = cleanChat(raw.slice(0, RAW_MAX));
      if (!text) return "dropped";
      if (!limit.allow(from, now)) {
        slow(from);
        return "slow";
      }
      const msg = { type: "chat", from, name, text };
      broadcast(msg);
      deliver(msg);
      return "ok";
    },
    forget(from) {
      limit.forget(from);
    },
  };
}

// Who the host removed: their broker ids, their browser's client key and
// their hidden player id (js/player-id.js), for as long as the session
// lasts. A browser that comes back under a new broker id, or after a reload,
// is still refused. Player ids are never shown, relayed or sent anywhere;
// at most PID_CAP are kept, the oldest forgotten first.
export const PID_CAP = 50;
export function makeBanList() {
  const ids = new Set();
  const clients = new Set();
  const pids = new Set();
  return {
    add({ id, client, pid }) {
      if (id) ids.add(id);
      if (client) clients.add(client);
      if (pid) {
        pids.delete(pid);
        pids.add(pid);
        while (pids.size > PID_CAP) pids.delete(pids.values().next().value);
      }
    },
    has({ id, client, pid }) {
      return Boolean((id && ids.has(id)) || (client && clients.has(client)) || (pid && pids.has(pid)));
    },
    pids() {
      return [...pids];
    },
    restore(list) {
      for (const pid of Array.isArray(list) ? list : []) this.add({ pid });
    },
    clear() {
      ids.clear();
      clients.clear();
      pids.clear();
    },
  };
}

// The banned player ids survive a host reload that hosts the same code, in
// sessionStorage (this tab only) under `${prefix}.bannedPids`, with the code
// they belong to under `${prefix}.bannedCode`. `storage` is sessionStorage.
// Hosting any other code, or leaving, forgets them.
export function saveBannedPids(storage, prefix, code, pids) {
  try {
    if (!pids.length) {
      storage.removeItem(`${prefix}.bannedPids`);
      storage.removeItem(`${prefix}.bannedCode`);
      return;
    }
    storage.setItem(`${prefix}.bannedPids`, JSON.stringify(pids.slice(-PID_CAP)));
    storage.setItem(`${prefix}.bannedCode`, code);
  } catch {
    // Storage blocked: the bans last until the page reloads.
  }
}

export function loadBannedPids(storage, prefix, code) {
  try {
    if (storage.getItem(`${prefix}.bannedCode`) !== code) {
      saveBannedPids(storage, prefix, code, []);
      return [];
    }
    const list = JSON.parse(storage.getItem(`${prefix}.bannedPids`));
    return Array.isArray(list) ? list.filter((p) => validPlayerId(p)).slice(-PID_CAP) : [];
  } catch {
    return [];
  }
}

/* ---- the panel ---- */

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// options:
//   send(text)       the player sent this (already cleaned)
//   self()           this device's sender key
//   people()         host only: [{ key, name }] who could be removed
//   kick(key, name)  host only: remove that person (after a confirm)
export function createChatPanel({ send, self, people = null, kick = null }) {
  const $ = (id) => document.getElementById(id);
  const panel = $("chatPanel");
  const list = $("chatLog");
  const input = $("chatInput");
  const count = $("chatCount");
  const peopleBox = $("chatPeople");
  const buttons = [$("chatBtn"), $("chatLobbyBtn")];
  const badges = [$("chatBadge"), $("chatLobbyBadge")];

  let active = false;
  let open = false;
  let unread = 0;
  let stuck = true; // scrolled to the bottom: stay there as lines arrive
  const muted = new Set();
  const seen = new Map(); // key -> name, everybody who has spoken
  const lines = []; // { key, name, text, own }

  function refreshBadge() {
    for (const b of badges) {
      b.textContent = unread > 99 ? "99+" : String(unread);
      b.classList.toggle("hidden", unread === 0 || open);
    }
  }

  function renderLines() {
    list.replaceChildren();
    for (const m of lines) {
      if (m.system) {
        list.append(el("li", "chat-line chat-system", m.text));
        continue;
      }
      if (muted.has(m.key)) continue;
      const li = el("li", `chat-line${m.own ? " own" : ""}`);
      li.append(el("span", "chat-name", `${m.name}: `), el("span", "chat-text", m.text));
      list.append(li);
    }
    if (stuck) list.scrollTop = list.scrollHeight;
  }

  function renderPeople() {
    peopleBox.replaceChildren();
    const rows = new Map();
    for (const [key, name] of seen) if (key !== self()) rows.set(key, { key, name });
    for (const p of people?.() ?? []) rows.set(p.key, { key: p.key, name: p.name });
    for (const r of rows.values()) {
      const li = el("li", "chat-person");
      li.append(el("span", "chat-person-name", r.name));
      const mute = el("button", "chat-mini", muted.has(r.key) ? "Unmute" : "Mute");
      mute.type = "button";
      mute.setAttribute("aria-label", `${muted.has(r.key) ? "Unmute" : "Mute"} ${r.name}`);
      mute.addEventListener("click", () => {
        if (muted.has(r.key)) muted.delete(r.key);
        else muted.add(r.key);
        renderLines();
        renderPeople();
      });
      li.append(mute);
      if (kick && people?.().some((p) => p.key === r.key)) {
        const x = el("button", "chat-mini", "Remove");
        x.type = "button";
        x.setAttribute("aria-label", `Remove ${r.name} from the game`);
        x.addEventListener("click", () => kick(r.key, r.name));
        li.append(x);
      }
      peopleBox.append(li);
    }
    $("chatPeopleWrap").classList.toggle("hidden", rows.size === 0);
  }

  function setOpen(on) {
    open = on && active;
    panel.classList.toggle("hidden", !open);
    for (const b of buttons) b.setAttribute("aria-expanded", String(open));
    if (open) {
      unread = 0;
      stuck = true;
      renderLines();
      renderPeople();
      input.focus();
    }
    refreshBadge();
  }

  function submit(raw) {
    const text = cleanChat(raw);
    if (!text) return;
    send(text);
  }

  // The field and the buttons.
  input.maxLength = CHAT_MAX;
  input.addEventListener("input", () => {
    const left = CHAT_MAX - Array.from(input.value).length;
    count.textContent = String(left);
    count.classList.toggle("hidden", left > 30);
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the game's keys are not for the chat field
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      submit(input.value);
      input.value = "";
      input.dispatchEvent(new Event("input"));
    } else if (e.key === "Escape") setOpen(false);
  });
  input.addEventListener("keyup", (e) => e.stopPropagation());
  $("chatSendBtn").addEventListener("click", () => {
    submit(input.value);
    input.value = "";
    input.dispatchEvent(new Event("input"));
    input.focus();
  });
  const quick = $("chatQuick");
  for (const q of QUICK_CHAT) {
    const b = el("button", "chat-chip", q);
    b.type = "button";
    b.addEventListener("click", () => submit(q));
    quick.append(b);
  }
  $("chatCloseBtn").addEventListener("click", () => setOpen(false));
  $("chatOffBtn").addEventListener("click", () => {
    setChatEnabled(false);
    api.sync();
  });
  for (const b of buttons) b.addEventListener("click", () => setOpen(!open));
  list.addEventListener("scroll", () => {
    stuck = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
  });
  document.querySelectorAll("[data-chat-switch]").forEach((b) => {
    b.addEventListener("click", () => {
      setChatEnabled(!chatEnabled());
      api.sync();
    });
  });

  const api = {
    // Whether chat is on and there is a session: the button shows or not.
    sync(connected = active) {
      const on = connected && chatEnabled();
      active = on;
      const inParty = !$("party").classList.contains("hidden");
      $("chatBtn").classList.toggle("hidden", !on || inParty);
      $("chatLobbyBtn").classList.toggle("hidden", !on || !inParty);
      if (!on && open) setOpen(false);
      document.querySelectorAll("[data-chat-switch]").forEach((b) => {
        const v = chatEnabled();
        b.setAttribute("aria-checked", String(v));
        const s = b.querySelector(".switch-state");
        if (s) s.textContent = v ? "On" : "Off";
      });
      if (open) renderPeople();
      refreshBadge();
    },
    // A message from the host, checked here.
    add({ from, name, text }) {
      if (!active || !chatEnabled()) return;
      if (typeof from !== "string" || typeof name !== "string" || typeof text !== "string") return;
      const own = from === self();
      const m = { key: from.slice(0, 64), name: name.slice(0, 40), text: text.slice(0, CHAT_MAX * 2), own };
      if (!own) seen.set(m.key, m.name);
      lines.push(m);
      while (lines.length > CHAT_KEEP) lines.shift();
      if (!own && !muted.has(m.key) && !open) unread += 1;
      if (open) {
        renderLines();
        renderPeople();
      }
      refreshBadge();
    },
    slow() {
      lines.push({ system: true, text: "Slow down a little." });
      while (lines.length > CHAT_KEEP) lines.shift();
      if (open) renderLines();
    },
    // The session ended: everything goes, mutes included.
    clear() {
      lines.length = 0;
      seen.clear();
      muted.clear();
      unread = 0;
      input.value = "";
      setOpen(false);
      renderLines();
      refreshBadge();
    },
  };
  api.sync(false);
  return api;
}

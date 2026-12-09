#!/usr/bin/env node
// docs/STUN-p2p-spec.md rule 1, as docs/CFTURN-p2p-spec.md keeps it: every
// peer is made with this app's own ICE list. The built output names no TURN
// server: the relay's URLs and credentials arrive at runtime from
// /api/turn. Fails on:
//   - a turn: or turns: URL, a Cloudflare TURN key or token anywhere in the
//     app's own code (js/, the html, the worker)
//   - a `new Peer(` that does not pass peerOptions(...)
//   - peerOptions not setting config.iceServers, or STUN_SERVERS not STUN only
//   - api/turn.js sending anything but iceServers and ttl, or reading the
//     token from anywhere but the environment
//
// PeerJS itself loads from cdnjs only when somebody hosts or joins, and is
// not in this repo; its built-in default config names PeerJS's public TURN
// servers, and passing our own config is what replaces it.
//
// Run: node scripts/check-p2p.mjs

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "main-site");
const JS = join(SITE, "js");
const failures = [];

const served = [
  ...readdirSync(JS).filter((f) => f.endsWith(".js")).map((f) => join("js", f)),
  ...readdirSync(SITE).filter((f) => /\.(html|js)$/.test(f)),
];
for (const file of served) {
  const code = readFileSync(join(SITE, file), "utf8");
  // A TURN URL in a string, such as "turn:host:3478".
  if (/["'`]turns?:[a-z0-9[]/i.test(code)) failures.push(`${file}: names a turn: or turns: server`);
  if (/CF_TURN_(KEY_ID|API_TOKEN)/.test(code)) failures.push(`${file}: mentions the Cloudflare TURN key or token`);
  for (const call of code.matchAll(/new Peer\(([^)]*\)?)\)/g)) {
    if (!call[1].includes("peerOptions(")) failures.push(`${file}: new Peer(${call[1]}) without peerOptions()`);
  }
}

const p2p = readFileSync(join(JS, "net.js"), "utf8");
if (!/function peerOptions\(iceServers = STUN_SERVERS\)\s*\{\s*return \{ debug: 0, config: \{ iceServers \} \};/.test(p2p)) {
  failures.push("net.js: peerOptions does not default to STUN_SERVERS and set config.iceServers");
}
const stun = p2p.match(/const STUN_SERVERS = \[([\s\S]*?)\];/);
if (!stun) failures.push("net.js: no STUN_SERVERS list");
else {
  const urls = [...stun[1].matchAll(/urls:\s*"([^"]+)"/g)].map((m) => m[1]);
  if (!urls.length || urls.some((u) => !u.startsWith("stun:"))) failures.push("net.js: STUN_SERVERS has something other than stun: URLs");
}
if (/localStorage[^\n]*relayCache|relayCache[^\n]*localStorage/.test(p2p)) failures.push("net.js: relay credentials put in localStorage");

const turn = readFileSync(join(SITE, "api", "turn.js"), "utf8");
if (!/json\(\{ iceServers, ttl: TTL_SECONDS \}\)/.test(turn)) failures.push("api/turn.js: the 200 reply is not just { iceServers, ttl }");
if (!/process\.env/.test(turn) || /["'`][A-Za-z0-9_-]{32,}["'`]/.test(turn)) failures.push("api/turn.js: a credential looks hard-coded");

if (failures.length) {
  console.error("p2p check failed:");
  failures.forEach((f) => console.error(`  - ${f}`));
  process.exit(1);
}
console.log("p2p ok: no TURN server in the built output, every peer passes peerOptions(), STUN first.");

#!/usr/bin/env node
// api/turn.js, per docs/CFTURN-p2p-spec.md, without Cloudflare: fetch is
// stubbed, so nothing leaves this machine and no real key is needed.
//
// Run: node scripts/test-turn.mjs

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "main-site", "api", "turn.js");
const { default: handler } = await import(pathToFileURL(FILE).href);

const SITE = "shooty.uwuapps.org";
const CF_ICE = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
  {
    urls: [
      "turn:turn.cloudflare.com:3478?transport=udp",
      "turn:turn.cloudflare.com:53?transport=udp",
      "turn:turn.cloudflare.com:3478?transport=tcp",
      "turns:turn.cloudflare.com:5349?transport=tcp",
      "turns:turn.cloudflare.com:443?transport=tcp",
    ],
    username: "u",
    credential: "c",
  },
];

let upstream = { ok: true, body: { iceServers: CF_ICE } };
let calls = [];
globalThis.fetch = async (url, init) => {
  calls.push({ url, init });
  if (upstream.throws) throw new Error("down");
  return { ok: upstream.ok, json: async () => upstream.body };
};

function env(vars) {
  for (const k of ["CF_TURN_KEY_ID", "CF_TURN_API_TOKEN", "TURN_ALLOWED_ORIGINS", "TURN_DISABLED"]) delete process.env[k];
  Object.assign(process.env, { CF_TURN_KEY_ID: "key-id", CF_TURN_API_TOKEN: "secret-token" }, vars);
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k];
}

async function call({ method = "POST", origin = `https://${SITE}`, host = SITE } = {}) {
  const headers = { host };
  if (origin) headers.origin = origin;
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    end() {
      return this;
    },
  };
  await handler({ method, headers }, res);
  return res;
}

let failed = 0;
async function test(name, fn) {
  calls = [];
  upstream = { ok: true, body: { iceServers: CF_ICE } };
  env({});
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}: ${e.message}`);
  }
}
function eq(a, b, what) {
  if (a !== b) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

await test("same site gets iceServers with a turn: URL", async () => {
  const r = await call();
  eq(r.statusCode, 200, "status");
  eq(r.headers["cache-control"], "no-store", "cache-control");
  eq(r.headers["access-control-allow-origin"], undefined, "no CORS for same site");
  const urls = r.body.iceServers.flatMap((s) => s.urls);
  if (!urls.some((u) => /^turns?:/.test(u))) throw new Error("no turn: URL");
  if (urls.some((u) => /:53(\?|$)/.test(u))) throw new Error("port 53 not dropped");
  eq(r.body.ttl, 14400, "ttl");
  eq(Object.keys(r.body).sort().join(), "iceServers,ttl", "reply keys");
  eq(calls[0].url, "https://rtc.live.cloudflare.com/v1/turn/keys/key-id/credentials/generate-ice-servers", "upstream URL");
  eq(calls[0].init.headers.Authorization, "Bearer secret-token", "token goes upstream");
  if (JSON.stringify(r.body).includes("secret-token")) throw new Error("token leaked to the client");
});

await test("the .vercel.app URL and a preview get credentials too", async () => {
  for (const host of ["uwushooty.vercel.app", "uwushooty-git-x-augy.vercel.app", "localhost:3000"]) {
    const scheme = host.startsWith("localhost") ? "http" : "https";
    eq((await call({ host, origin: `${scheme}://${host}` })).statusCode, 200, host);
  }
});

await test("another website gets 403", async () => {
  eq((await call({ origin: "https://evil.example" })).statusCode, 403, "status");
  eq(calls.length, 0, "no upstream call");
});

await test("no Origin gets 403", async () => {
  eq((await call({ origin: null })).statusCode, 403, "status");
});

await test("GET is refused with 405", async () => {
  eq((await call({ method: "GET" })).statusCode, 405, "status");
});

await test("a listed extra origin gets CORS and its preflight 204", async () => {
  env({ TURN_ALLOWED_ORIGINS: "https://app.example, https://game.example" });
  const pre = await call({ method: "OPTIONS", origin: "https://game.example" });
  eq(pre.statusCode, 204, "preflight");
  eq(pre.headers["access-control-allow-origin"], "https://game.example", "allow-origin");
  eq(pre.headers["access-control-allow-methods"], "POST", "allow-methods");
  const r = await call({ origin: "https://game.example" });
  eq(r.statusCode, 200, "post");
  eq(r.headers["access-control-allow-origin"], "https://game.example", "allow-origin on post");
  eq((await call({ origin: "https://other.example" })).statusCode, 403, "unlisted");
});

await test("TURN_DISABLED answers 503 without calling Cloudflare", async () => {
  env({ TURN_DISABLED: "1" });
  eq((await call()).statusCode, 503, "status");
  eq(calls.length, 0, "no upstream call");
});

await test("missing key or token answers 503", async () => {
  env({ CF_TURN_KEY_ID: undefined });
  eq((await call()).statusCode, 503, "no key id");
  env({ CF_TURN_API_TOKEN: undefined });
  eq((await call()).statusCode, 503, "no token");
});

await test("Cloudflare refusing (deleted key) answers 502", async () => {
  upstream = { ok: false, body: {} };
  eq((await call()).statusCode, 502, "status");
});

await test("Cloudflare unreachable answers 502", async () => {
  upstream = { throws: true };
  eq((await call()).statusCode, 502, "status");
});

if (failed) {
  console.error(`turn: ${failed} failed`);
  process.exit(1);
}
console.log("turn ok: same site only, 403/405/503/502 as the spec says, nothing but iceServers leaves.");

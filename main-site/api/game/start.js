// POST /api/game/start
//   { client_key, game, difficulty, length, clock } -> { game_id, seed, created_at }
// The start ticket. A match can only go on the leaderboard if it began
// here, which is what gives it a start time no browser can move.
//
// The server picks the seed. It decides every gust and every one of the
// bot's shots, so a match on a seed known ahead could be worked out shot
// by shot before it is played; a match on a seed somebody chose is never
// scored. Matches started offline play the same; they just have no ticket.

import { randomUUID } from "node:crypto";
import { endpoint, HttpError, clientKey, limit } from "../_lib/http.js";
import { rest, rpc } from "../_lib/supabase.js";
import { planJoin, holdsSeat, raceMax, RACE_COLUMNS } from "../_lib/race.js";
import { newSeed } from "../../js/seed.js";
import { GAME_IDS, DIFFICULTIES, LENGTHS, CLOCKS } from "../../js/rules.js";

// Ranked online matches (migration 005; _lib/race.js):
//
//   { client_key, game, difficulty, length, clock, race: true, race_size }
//     -> { game_id, seed, created_at, race_id }
//     The host opens a race: an ordinary ticket, plus the id the guests join
//     by and how many people have a seat (2 to 2, or 2 to 10 in Bowling).
//     The host is seat 0.
//   { client_key, race_id }
//     -> { game_id, seed, created_at, race_id, game, difficulty, length, clock }
//     A guest takes a ticket of its own in that race, on the host's seed and
//     settings. Asking again from the same browser gives the same ticket.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function joined(row, raceId) {
  return {
    game_id: row.id,
    seed: row.seed,
    created_at: row.created_at,
    race_id: raceId,
    game: row.game,
    difficulty: row.difficulty,
    length: row.length,
    clock: row.clock,
  };
}

async function joinRace(key, value) {
  const raceId = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!UUID.test(raceId)) throw new HttpError(400, "bad_race_id");
  const list = () => rest(`uwushooty_games?race_id=eq.${raceId}&select=${RACE_COLUMNS}&order=created_at.asc,id.asc&limit=12`).then((r) => r ?? []);

  const rows = await list();
  const plan = planJoin(rows, key, Date.now());
  if (plan.existing) return joined(plan.existing, raceId);

  const h = plan.host;
  const [row] = await rest("uwushooty_games?select=id,seed,game,difficulty,length,clock,created_at", {
    method: "POST",
    prefer: "return=representation",
    body: { game: h.game, seed: h.seed, difficulty: h.difficulty, length: h.length, clock: h.clock, client_key: key, race_id: raceId },
  });

  // Two guests can both have passed the check above; whoever is not among
  // the first race_size rows now gives the seat back.
  const after = await list();
  if (!holdsSeat(after, row.id, h.race_size ?? 2)) {
    await rest(`uwushooty_games?id=eq.${row.id}`, { method: "DELETE" });
    throw new HttpError(409, "race_full", "Every seat in that match is taken.");
  }
  return joined(row, raceId);
}

export default endpoint("POST", async ({ req, body }) => {
  const key = clientKey(body.client_key);
  if (body.race_id !== undefined) {
    if (body.race !== undefined) throw new HttpError(400, "bad_race");
    await limit(req, "start", 600, 120);
    return joinRace(key, body.race_id);
  }
  if (body.race !== undefined && typeof body.race !== "boolean") throw new HttpError(400, "bad_race");
  if (!GAME_IDS.includes(body.game)) throw new HttpError(400, "bad_game");
  if (!Object.hasOwn(DIFFICULTIES, body.difficulty)) throw new HttpError(400, "bad_difficulty");
  if (!Object.hasOwn(LENGTHS, body.length)) throw new HttpError(400, "bad_length");
  if (!Object.hasOwn(CLOCKS, String(body.clock))) throw new HttpError(400, "bad_clock");

  await limit(req, "start", 600, 120);

  let race = null;
  if (body.race === true) {
    const size = body.race_size;
    if (!Number.isInteger(size) || size < 2 || size > raceMax(body.game)) throw new HttpError(400, "bad_race_size");
    race = { race_id: randomUUID(), race_host: true, race_size: size, race_seat: 0 };
  }

  const seed = newSeed();
  const [row] = await rest("uwushooty_games?select=id,created_at", {
    method: "POST",
    prefer: "return=representation",
    body: {
      game: body.game,
      seed,
      difficulty: body.difficulty,
      length: body.length,
      clock: Number(body.clock),
      client_key: key,
      // Only a race writes these, so a solo ticket works before migration 005.
      ...(race ?? {}),
    },
  });

  // Now and then, clear out what nobody will submit.
  if (Math.random() < 0.02) rpc("uwushooty_prune", {}).catch(() => {});

  return { game_id: row.id, seed, created_at: row.created_at, ...(race ? { race_id: race.race_id } : {}) };
});

// POST /api/game/submit  { game_id, client_key, name, record }
//   -> { name, score, result, elapsed_ms, rank, best_score, total, matches, total_rank }
// The score is worked out here from the record and the server's own times;
// see verify.js for the checks on the match and the SQL function for the
// ones that need the database. Ranks are within the match's game.

import { endpoint, HttpError, clientKey, gameId, limit } from "../_lib/http.js";
import { cleanName } from "../_lib/names.js";
import { rest, rpc } from "../_lib/supabase.js";
import { readRecord, check, checkParty } from "../_lib/verify.js";
import { guestSeat, recordDiffers, RACE_COLUMNS } from "../_lib/race.js";

const REFUSALS = {
  not_found: [404, "That match does not exist."],
  expired: [410, "That match started more than 12 hours ago."],
  not_yours: [403, "That match was started in a different browser."],
  already_submitted: [409, "That match is already on the leaderboard."],
  mismatch: [409, "That match already ended with other shots."],
  overlap: [409, "That match was played at the same time as another one already on the leaderboard under this name."],
  not_race: [409, "That is not an online match."],
  seat_taken: [409, "Your seat is not the one the host named."],
  host_pending: [409, "Waiting for the host's device to report the match. Try again in a moment."],
};

export default endpoint("POST", async ({ req, body }) => {
  const id = gameId(body.game_id);
  const key = clientKey(body.client_key);
  const name = cleanName(body.name);
  // A ranked online match's guest may send its own record, which is only
  // compared with the host's; it is read leniently below.
  const sent = body.record;

  await limit(req, "submit", 600, 60);

  const [game] = (await rest(`uwushooty_games?id=eq.${id}&select=*`)) ?? [];
  if (!game) throw new HttpError(404, "not_found", REFUSALS.not_found[1]);

  // A ranked online match goes on the Online board, as the seat it played.
  if (game.race_id) return submitOnline({ game, id, key, name, sent });
  const record = readRecord(sent);

  // The match's end as the server saw it: when the page reported it, if
  // that was this record, and otherwise now.
  const same = game.record && JSON.stringify(readRecord(game.record)) === JSON.stringify(record);
  const endedAt = game.finished_at && same ? Date.parse(game.finished_at) : Date.now();
  const elapsed = endedAt - Date.parse(game.created_at);

  const result = check(game, record, elapsed);

  const [row] =
    (await rpc("uwushooty_submit", {
      p_game_id: id,
      p_client_key: key,
      p_name: name,
      p_record: record,
      p_score: result.score,
      p_result: result.result,
    })) ?? [];
  if (row?.status !== "ok") {
    const [status, message] = REFUSALS[row?.status] ?? [500, "Could not submit."];
    throw new HttpError(status, row?.status ?? "server", message);
  }

  return {
    name,
    score: result.score,
    result: result.result,
    elapsed_ms: elapsed,
    rank: Number(row.rank),
    best_score: row.best_score,
    total: Number(row.total),
    matches: row.matches,
    total_rank: Number(row.total_rank),
  };
});

// A ranked online match.
//
//   host   its own record, as for any match: played again, seat 0 scored.
//   guest  the HOST's stored record is played again and the guest's bound
//          seat (the host named it, _lib/race.js) is scored; the guest's own
//          record, if it sent one, is only compared with the host's. A
//          difference never blocks the result: it is counted and shown as
//          record_differs in the reply, for debugging.
async function submitOnline({ game, id, key, name, sent }) {
  const rows = (await rest(`uwushooty_games?race_id=eq.${game.race_id}&select=${RACE_COLUMNS}&order=created_at.asc,id.asc&limit=12`)) ?? [];
  let record;
  let seat = 0;
  let differs;
  let endedAt;
  if (game.race_host) {
    record = readRecord(sent, { lanes: true });
    const same = game.record && JSON.stringify(readRecord(game.record, { lanes: true })) === JSON.stringify(record);
    endedAt = game.finished_at && same ? Date.parse(game.finished_at) : Date.now();
  } else {
    if (game.client_key !== key) throw new HttpError(403, "not_yours", "That match was started in a different browser.");
    const g = guestSeat(rows, game);
    seat = g.seat;
    record = readRecord(g.host.record, { lanes: true });
    differs = sent === undefined || sent === null ? undefined : recordDiffers(g.host, sent);
    if (differs) console.warn(`online record differs from the host's (race ${game.race_id})`);
    // The match ended when the host's device said so.
    endedAt = g.host.finished_at ? Date.parse(g.host.finished_at) : Date.now();
  }
  const elapsed = endedAt - Date.parse(game.created_at);

  const result = checkParty(game, record, elapsed, seat);

  const [row] =
    (await rpc("uwushooty_online_submit", {
      p_game_id: id,
      p_client_key: key,
      p_name: name,
      p_record: game.race_host ? record : null,
      p_score: result.score,
      p_result: result.result,
      p_seat: seat,
    })) ?? [];
  if (row?.status !== "ok") {
    const [status, message] = REFUSALS[row?.status] ?? [500, "Could not submit."];
    throw new HttpError(status, row?.status ?? "server", message);
  }
  return {
    board: "online",
    seat,
    name,
    score: result.score,
    result: result.result,
    elapsed_ms: elapsed,
    ...(differs === undefined ? {} : { record_differs: differs }),
    rank: Number(row.rank),
    best_score: row.best_score,
    total: Number(row.total),
    matches: row.matches,
    total_rank: Number(row.total_rank),
  };
}

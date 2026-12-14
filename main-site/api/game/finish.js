// POST /api/game/finish  { game_id, client_key, record, seats? } -> { elapsed_ms }
//   seats: a ranked online match's host only, a map of seat to ticket id,
//   { "1": "<game_id>", ... }, binding the guests' seats (see _lib/race.js).
// Sent by the page the moment a match ends, so the server's clock stops
// then and not whenever somebody gets round to submitting, and so the
// match is kept for a checked replay link. The record is checked as it
// would be on submit; a match that would be refused there is refused here.

import { endpoint, HttpError, clientKey, gameId, limit } from "../_lib/http.js";
import { rest, rpc } from "../_lib/supabase.js";
import { readRecord, check, checkParty, humanSeat } from "../_lib/verify.js";
import { cleanSeatMap, RACE_COLUMNS } from "../_lib/race.js";

const REFUSALS = {
  not_found: [404, "That match does not exist."],
  expired: [410, "That match started more than 12 hours ago."],
  not_yours: [403, "That match was started in a different browser."],
  mismatch: [409, "That match already ended with other shots."],
  not_race: [409, "That is not an online match."],
  bad_seats: [400, "That seat list is not right."],
  seat_taken: [409, "A seat is already held by another ticket."],
};

export default endpoint("POST", async ({ req, body }) => {
  const id = gameId(body.game_id);
  const key = clientKey(body.client_key);
  const record = readRecord(body.record, { lanes: true });

  await limit(req, "finish", 600, 120);

  const [game] = (await rest(`uwushooty_games?id=eq.${id}&select=*`)) ?? [];
  if (!game) throw new HttpError(404, "not_found", REFUSALS.not_found[1]);

  // A ranked online match (_lib/race.js). Only the host's report counts: it
  // holds the match's record, and binds the seats from its map of seat to
  // ticket id. A guest's result is scored from that record, so a guest has
  // nothing to report and its call changes nothing.
  if (game.race_id) {
    if (game.client_key !== key) throw new HttpError(403, "not_yours", REFUSALS.not_yours[1]);
    if (!game.race_host) return { elapsed_ms: null };
    const elapsed = Date.now() - Date.parse(game.created_at);
    checkParty(game, record, elapsed, 0);
    const rows = (await rest(`uwushooty_games?race_id=eq.${game.race_id}&select=${RACE_COLUMNS}&order=created_at.asc,id.asc&limit=12`)) ?? [];
    const seats = cleanSeatMap(body.seats, game, rows, (seat) => humanSeat(record, seat));
    const [row] = (await rpc("uwushooty_race_finish", { p_game_id: id, p_client_key: key, p_record: record, p_seats: seats })) ?? [];
    if (row?.status !== "ok") {
      const [status, message] = REFUSALS[row?.status] ?? [500, "Could not record the end of the match."];
      throw new HttpError(status, row?.status ?? "server", message);
    }
    return { elapsed_ms: Date.parse(row.finished_at) - Date.parse(row.created_at) };
  }
  check(game, record, Date.now() - Date.parse(game.created_at));

  const [row] = (await rpc("uwushooty_finish", { p_game_id: id, p_client_key: key, p_record: record })) ?? [];
  if (row?.status !== "ok") {
    const [status, message] = REFUSALS[row?.status] ?? [500, "Could not record the end of the match."];
    throw new HttpError(status, row?.status ?? "server", message);
  }
  return { elapsed_ms: Date.parse(row.finished_at) - Date.parse(row.created_at) };
});

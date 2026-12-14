// Ranked online matches (migration 005): who may join a match's race, and
// whether a record agrees with the host's. Kept apart from the database calls
// so scripts/test-race.mjs can test it alone.
//
// A race is the host's row plus one row for every other person with a seat.
// Each row is that person's own start ticket, under their own client_key,
// with the host's seed and settings. They are scored one by one, from the
// whole match's record, each for their own seat.

import { HttpError } from "./http.js";

// A race is joined as the match starts; past this, its host's row is just an
// old game and a guest joining it would be handed a match already played.
export const RACE_FRESH_MS = 10 * 60 * 1000;

// Most people with a seat: two in Archery, Darts, Hoops and Kicks, ten in
// Bowling (js/lanes.js MAX_PLAYERS).
export const raceMax = (game) => (game === "bowling" ? 10 : 2);

export const RACE_COLUMNS = "id,race_id,client_key,seed,game,difficulty,length,clock,created_at,finished_at,race_host,race_size,race_seat,record";

// `rows` are the race's rows, oldest first. Returns { existing } when this
// browser already has a row in the race (a reload asking again gets the same
// one back), or { host } for a new row copied from the host's.
export function planJoin(rows, key, now) {
  const host = rows.find((r) => r.race_host);
  if (!host) throw new HttpError(404, "no_race", "That match does not exist.");
  if (now - Date.parse(host.created_at) > RACE_FRESH_MS) {
    throw new HttpError(410, "race_over", "That match started too long ago to rank.");
  }
  const mine = rows.find((r) => r.client_key === key);
  if (mine) return { existing: mine };
  if (rows.length >= (host.race_size ?? 2)) throw new HttpError(409, "race_full", "Every seat in that match is taken.");
  return { host };
}

// Whether `id` is among the first `size` rows. Two guests joining at the
// same moment can both pass planJoin; the one that did not make the cut
// takes its row back out.
export function holdsSeat(rows, id, size) {
  return rows.slice(0, size).some((r) => r.id === id);
}

// A record in a form two records can be compared in: keys in order, and
// without the display names, which no result depends on.
export function canon(record) {
  const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v);
  const { names, ...rest } = record;
  return JSON.stringify(sort(rest));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The host's map of seat to ticket id, checked: a plain object of seats
// 1 to race_size - 1 (the host is seat 0), each naming a different row of
// THIS race that is not the host's own, and each a person in the match
// (`isHuman(seat)`). Returns the clean map, or throws bad_seats. The same
// checks are in uwushooty_race_bind, where they cannot be raced.
export function cleanSeatMap(value, host, rows, isHuman) {
  const bad = (why) => new HttpError(400, "bad_seats", `That seat list is not right: ${why}.`);
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw bad("not a list of seats");
  const out = {};
  const used = new Set();
  const size = host.race_size ?? 2;
  for (const [k, id] of Object.entries(value)) {
    if (!/^[1-9]$/.test(k) || Number(k) >= size) throw bad("a seat outside the match");
    const ticket = typeof id === "string" ? id.trim().toLowerCase() : "";
    if (!UUID.test(ticket)) throw bad("a ticket that is not a ticket");
    if (ticket === host.id || used.has(ticket)) throw bad("a ticket named twice");
    used.add(ticket);
    const row = rows.find((r) => r.id === ticket);
    if (!row || row.race_host || (row.race_id !== undefined && row.race_id !== host.race_id)) throw bad("a ticket from another match");
    if (!isHuman(Number(k))) throw bad("a seat nobody plays");
    out[k] = ticket;
  }
  return out;
}

// THE RULES, as uwushooty_race_finish and uwushooty_online_submit have them
// in SQL.
//
//   Seats: only the host binds them, with its map at the end of the match.
//   The host is seat 0; a guest has the seat the host named for its ticket.
//
//   A guest's result is its bound seat's, scored from the record on the
//   HOST's row. Until the host has reported, or while the guest's seat is not
//   bound, it waits (host_pending). A record the guest sends is only compared
//   with the host's, ignoring display names, and a difference changes
//   nothing but `record_differs` in the reply.
export function guestSeat(rows, mine) {
  const host = rows.find((r) => r.race_host);
  if (!host?.record || mine.race_seat === null || mine.race_seat === undefined) {
    throw new HttpError(409, "host_pending", "Waiting for the host's device to report the match. Try again in a moment.");
  }
  return { host, seat: mine.race_seat };
}

// Whether what a guest sent differs from the host's record. Anything
// unreadable differs.
export function recordDiffers(host, sent) {
  if (sent === undefined || sent === null) return false;
  try {
    return canon(host.record) !== canon(sent);
  } catch {
    return true;
  }
}

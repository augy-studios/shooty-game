// Ranked online matches: a guest's ticket that reaches the host AFTER the
// host has sent its end-of-match report. The host sends the report once more,
// the SAME record and the full map of seat to ticket id with the new seat
// added; the server binds any new seats and never changes a bound one
// (uwushooty_race_finish, migration 005). Kept apart from js/game.js so
// scripts/test-race.mjs can run it headless.
//
// The rule:
//   - it starts only once the host's finish call succeeded (`start`);
//   - a ticket that arrives (`ticket`) counts only if `seatTickets()` (the
//     frozen seat list of this match: no watchers, no bots, not the host)
//     names a seat that is not in the reported map;
//   - one resend per late ticket or batch: the call waits `delay` ms after the
//     last late ticket, so several go in one call;
//   - `stop` ends it (the host left the match screen, or a new match started);
//   - a failed resend is logged with `warn` and not retried; the next late
//     ticket, if any, asks again.

export const LATE_DELAY_MS = 1500;

export function createLateSeats({ id, record, seats, seatTickets, send, delay = LATE_DELAY_MS, warn = (...a) => console.warn(...a), setTimer = setTimeout, clearTimer = clearTimeout }) {
  // The record as it was reported: the server compares it whole.
  const reported = { ...seats };
  let timer = null;
  let stopped = false;
  let sending = Promise.resolve();

  const missing = () => Object.entries(seatTickets() ?? {}).filter(([seat]) => !(seat in reported));

  function flush() {
    timer = null;
    if (stopped) return;
    const fresh = missing();
    if (!fresh.length) return;
    const map = { ...reported, ...Object.fromEntries(fresh) };
    sending = sending.then(async () => {
      if (stopped) return;
      try {
        await send(id, record, map);
        if (!stopped) Object.assign(reported, map);
      } catch (err) {
        warn("Late ranked ticket: could not report the extra seat.", err?.code ?? err?.message ?? err);
      }
    });
  }

  return {
    ticket() {
      if (stopped || !missing().length) return false;
      clearTimer(timer);
      timer = setTimer(flush, delay);
      return true;
    },
    stop() {
      stopped = true;
      clearTimer(timer);
      timer = null;
    },
    settled: () => sending,
    reported: () => ({ ...reported }),
  };
}

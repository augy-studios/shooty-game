// A browser's skill for online matches: its percentile (0 to 1, 1 the best)
// among everyone with a ranked match, from the matches this browser started
// that are on the leaderboard (uwushooty_match_skill, migrations/004). Null
// when it has none, or when the function is not there yet: the browser is
// then matched unrated rather than not at all. Nothing here comes from the
// browser but its client key.

import { rpc } from "./supabase.js";

export async function skillFor(clientKey) {
  try {
    const value = await rpc("uwushooty_match_skill", { p_client_key: clientKey });
    const n = typeof value === "string" ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
  } catch {
    return null;
  }
}

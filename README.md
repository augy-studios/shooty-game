# uwuShooty

Five games of aim: Archery, Darts, Hoops and Kicks against the wind, and
ten-pin Bowling indoors, with its own lights and no wind at all. Every
shot is flown through real physics, pushed by the wind on that shot, and
aimed by hands that sway, and sway more on the shots that decide the
match. Outdoors it sometimes rains, and on Hard it storms: everything is
slippery, and the thunder does nobody's nerves any good. The computer in
goal keeps goal the way real keepers face penalties, better the harder the
difficulty, and every replay can be saved as a 4K picture. Play the bot at Easy, Medium or Hard, or a friend on the same
device or on another one, best on the same wifi. Every match has a seed that can be copied and
played again, an instant replay that can be stepped through shot by shot,
a replay link to share, and each game has its own leaderboards.

Live at <https://shooty.uwuapps.org>. A PWA drawn with three.js: once
opened, it plays offline.

## What runs where

| Part | Runs on |
| --- | --- |
| `main-site/`, the PWA and its API (`main-site/api/`) | Vercel, root directory `main-site` |
| Database, `uwushooty_*` tables | The shared uwuapps Supabase project |
| Matches between two devices | Browser to browser over WebRTC. PeerJS's public broker introduces the devices. When they cannot reach each other directly, the guest relays through Cloudflare's TURN, with short-lived credentials from `/api/turn`; the relay carries only encrypted packets |

There is nothing on the VPS.

## Layout

```text
README.md
docs/            the specs this is built to
migrations/      SQL to run in the Supabase SQL editor, in number order
scripts/         pre-deploy checks and the tests
main-site/       the site Vercel deploys, including api/
```

`docs/` holds `uwuapps-theme.md` and `uwuapps-retrofit-time-mode.md` (the
theme, with time-based mode), `update-bar-spec.md` (the update prompt),
`edge-tray-spec.md` (the tray of buttons top right),
`liquid-glass-spec.md` (the glass over the game) and
`STUN-p2p-spec.md` (two devices on one network) with
`CFTURN-p2p-spec.md` (its Cloudflare TURN relay fallback).
`main-site/README.md` covers the app itself.

## First setup

1. Run every file in `migrations/`, in number order, in the Supabase SQL
   editor of the shared uwuapps project.
2. On the Vercel project (root directory `main-site`), set the variables in
   `main-site/.env.example`: `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`,
   and for the relay `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` (a TURN key
   from the Cloudflare dashboard, **Realtime > TURN Server**; best as
   team-level shared variables linked to each project).
3. In the Vercel project's **Firewall**, add the rate limit that guards the
   relay's cost: if Request Path equals `/api/turn`, rate limit by IP to
   30 requests per 60 seconds, and deny with 429.
4. Add the domain `shooty.uwuapps.org` to the Vercel project.
5. Deploy.

Without the Supabase variables the site still plays in full; the API
answers `not_configured`, every match says it is not scored, and shared
replays use long links. Without the Cloudflare ones, `/api/turn` answers
503 and two devices pair STUN only, as before the relay.

## The relay, its cost and its off switch

Cloudflare bills data it sends to clients: the first 1,000 GB a month is
free, then $0.05 a GB. Only guests whose direct path failed use it, at
about 80 MB a relayed guest-hour (20 snapshots a second), so the free
allowance is about 12,000 relayed guest-hours a month. Watch usage in
Cloudflare's dashboard, under Realtime. To stop it, fastest first:

1. Delete or regenerate the TURN key in Cloudflare (**Realtime > TURN
   Server**). Immediate; the app falls back to STUN only. To restore,
   make a new key, update both variables in Vercel, and redeploy.
2. Set `TURN_DISABLED=1` in Vercel and redeploy. Remove it and redeploy to
   turn the relay back on.

Credentials already handed out last their TTL (4 hours) unless the key is
deleted. See `docs/CFTURN-p2p-spec.md`.

## Migrations

**Never edit a file once it has been run.** Every change to the schema is a
new file with the next number. Each file is safe to run again.

| File | What it does |
| --- | --- |
| `001_uwushooty_schema.sql` | Matches (the start tickets), the leaderboard and its best and total views per game, the short replay links, rate limits, and the finish, submit and prune functions. |
| `002_uwushooty_bowling.sql` | Lets matches and leaderboard rows be Bowling, the fifth game. |
| `003_uwugames_matchmaking.sql` | The queue for online matches, shared by every uwugames app. |
| `004_uwushooty_match_skill.sql` | `uwushooty_match_skill`: a browser's percentile for online matches. |

Every table has row level security on with no policies. Only the service
role key, used by the Vercel functions, can read or write, and only it can
call the functions.

## Online matches

"Find a match" on the Play a friend sheet pairs strangers who are searching at
the same time, then plays over the existing peer to peer pairing (STUN, with
the Cloudflare TURN relay as fallback). The searcher picks the match size: 2,
or 2 to 10 in Bowling, the only game with bigger parties. Only players who
picked the same mini-game (the one selected when they press Find a match) and
the same size are matched: a Darts searcher never meets a Bowling one.

- **Queue.** One table shared by every uwugames app (`uwugames_matchmaking`),
  used through `POST /api/match` (`api/match.js`, one queue per game, app name `shooty-<game>`: `shooty-archery`,
  `shooty-darts`, `shooty-hoops`, `shooty-kicks`, `shooty-bowling`; a missing or
  unknown `game` is a 400; poll and cancel both send it) and
  `js/matchmaking.js`, which polls about every two seconds.
- **Skill first, then anyone.** Skill is this browser's percentile (0 to 1)
  among everyone with a leaderboard match, worked out on the server from the
  matches this browser started (`api/_lib/skill.js`, SQL function
  `uwushooty_match_skill`): the mean of its three best scores in a game, its
  best percentile over the games it has played. No history is unrated and
  counts as 0.5. The window starts at plus or minus 0.1 and widens to anyone
  after 30 seconds.
- **Host.** The longest waiting player hosts, with their code and options;
  the others join that code and see the host's options on "Match found". The
  match starts when everyone is in, or after 30 seconds with at least two. A
  guest retries a host that is not on the broker yet for about 20 seconds.
- **Reload.** The match is remembered for the tab (`sessionStorage`
  `uwushooty.onlineMatch`: role, code, game, size, players, options, time).
  After a reload within 15 minutes the host hosts the same code again (its
  personal host code is left alone) with the same game, as an ordinary party it
  starts by hand: "Reopened your online match: players can rejoin with code
  ABC123." A guest joins the same code again, retrying while the host is itself
  reloading, and on failure shows the normal error. No new search starts. The
  key is cleared when the player leaves, cancels, is removed or the match fails.
- Online matches are ranked on the Online leaderboard (see Ranked online matches below); if that cannot be set up the match is played Unranked.
- **Migrations:** `003_uwugames_matchmaking.sql` (shared, already applied to the
  live database, safe to run again) and `004_uwushooty_match_skill.sql`. Until
  004 is applied everyone searches unrated.
- **Manual Vercel Firewall rule:** `/api/match`, keyed by IP, 120 requests per
  60 seconds, action Deny.

## Ranked online matches

Matches between people, found online or played with a code, go on their own
**Online** leaderboard (the Online tab beside "Against the bot"), not the solo
boards. Matches on one device, and watching, are never ranked.

- **A ticket each.** The host's ranked start (`POST /api/game/start` with
  `race: true, race_size`) is an ordinary ticket plus a `race_id`, on the
  server's seed. Each guest with a seat calls it with that `race_id` and gets
  a ticket of its own under its own client key, on the host's seed and
  settings. Seats: 2, or up to 10 in Bowling; ten minutes to join; a guest
  that loses the race for the last seat gives it back; the same browser
  asking again gets the same ticket. Everyone's seed is the server's, so
  nobody can know it ahead. Each ticket keeps its own start time, which the
  overlap check and the 12 hour expiry use.
- **The host binds the seats.** A guest tells the host its ticket id, privately
  over the data channel (`ticket`), and the host never passes it on. When the
  match ends the host's device reports it (`POST /api/game/finish` with
  `seats`, a map of seat to ticket id), and the server binds those seats in
  one step, only for rows of the same race. The host is seat 0. A map is
  refused (`bad_seats`) if it names a row twice, the host's own row, a row of
  another race or one that does not exist, a seat outside `race_size` or one
  nobody plays (a bot). Seats are never bound by guests and never change once
  bound. A guest sends no seat and no report.
- **Scored from the host's record.** The match's one record is the host's,
  stored on the host's row. When a guest submits, the API plays that record
  again (`api/_lib/verify.js` `checkParty`: `js/sim.js` for two players,
  `js/lanes.js` for a Bowling party) and scores the guest's bound seat: its
  points, the difficulty and length, and the win bonus if it won. The timing
  and precision checks look at that seat's own shots in the host's record.
  The host's own submit is its own record, seat 0.
- **If the host has not reported yet,** or the guest's seat is not bound yet, a
  guest's submit answers `host_pending`; the page asks again for about twenty
  seconds.
- **A late ticket still gets a seat.** If a guest's ticket reaches the host after
  its report, the host reports again (`js/late-seats.js`) with the same record and
  the full map plus the new seat, once per late ticket or batch (about 1.5 s
  debounce), never for a watcher or bot, until the host leaves the match screen;
  a failed resend is only logged.
- **A guest's own record** may still be sent. It is compared with the host's,
  ignoring display names, but a difference never blocks the result: it is
  logged and the reply carries `record_differs: true`, for debugging.
- **Trust.** The host is the referee, as in play: a dishonest host could
  report shots its guests did not play, and its guests are scored from them.
  Two people agreeing to trade results are not stopped, as with any game that
  runs in the browser.
- **Unranked.** If the ranked start fails (offline, or migration 005 is not
  applied) the match is played Unranked on a seed dealt by the host, and says
  so on screen and on the result.
- **Migration 005** (`migrations/005_uwushooty_online_ranked.sql`): race
  columns on `uwushooty_games`, `uwushooty_online_leaderboard` with its two
  views, and the service-role-only functions `uwushooty_race_bind`,
  `uwushooty_race_finish` and `uwushooty_online_submit`. Run it before
  deploying this version. `GET /api/leaderboard?scope=online` reads the board.
- The party protocol is version 4: the host's state carries the race id.
- `node scripts/test-race.mjs` tests it against an in-memory stand-in for
  Supabase.

## Live chat

Every multiplayer mode (online matches and hosted or joined parties, in the
lobby and during play) has a chat button; watchers can read and send too.
Chat is peer to peer only: it travels over the game's own connection,
relayed by the host, and is never sent to or stored on a server. It is gone
when the game ends.

- **Filter.** Free text up to 140 characters through the GFTV word filter
  (`js/chat-core.js`, the same file in every uwu game), plus quick reaction
  chips. The host cleans every message, so a modified guest cannot skip it.
- **Rate limit.** The host allows 3 messages in 5 seconds per person; a faster
  sender is told "Slow down a little."
- **Mute and off.** Mute a person from the chat panel's People list (this
  device, this session). Settings has a "Chat in multiplayer games" switch
  (also "Turn chat off" in the panel): off, there is no chat button, nothing
  is sent, incoming chat is dropped. The host still relays for others.
- **Remove.** The host can remove a guest or watcher (button beside their name,
  with a confirm). They are refused for the rest of the session, by broker id
  and by browser, and see "The host removed you from the game." Kicks also
  use a hidden random per-browser id so a reload doesn't get round them; the
  id isn't the leaderboard key and never leaves the game connection.

## Before every deploy

1. Bump `VERSION` in `main-site/sw.js`. Without it, returning visitors keep
   the previous build and never see the update bar.
2. Run the checks, from the repo root, with Node 20 or later and nothing to
   install:

```text
node scripts/check-sw.mjs          # the worker only activates when asked
node scripts/check-precache.mjs    # everything the app loads works offline
node scripts/check-theme.mjs       # pre-paint script matches js/theme.js
node scripts/check-p2p.mjs         # no TURN server or key in the built output, STUN first
node scripts/test-chat.mjs         # chat filter, rate limit, relay and removal, without a browser
node scripts/test-race.mjs         # ranked online matches: joins, seats, the host's record rule
node scripts/test-sim.mjs          # every game plays, ends, and replays to the same score
node scripts/test-lanes.mjs        # bowling parties of 2 to 10 on 1 to 10 lanes replay and pack
node scripts/test-verify.mjs       # the API's check on a match, without a database
node scripts/test-turn.mjs         # /api/turn's origin check and replies, without Cloudflare
```

**If you change `js/sim.js`, any `js/sim-<game>.js`, `js/sim-shared.js`,
`js/physics.js`, `js/fmath.js`, `js/rules.js`, `js/seed.js` or
`js/record.js`,** (or `js/sim-bowling.js`), matches played on the old build change with them: matches
still open in someone's tab stop verifying, since the API plays every match
again with the code it has now, and old replay links play out differently.
Bump `RULES_VERSION` in `js/rules.js` for any change that alters how a
record plays or scores, and add it to `READABLE_RULES`. A record carries
the version it was played by and `js/sim.js` plays it by that version:
rules 2 brought the rain, so a rules 1 record (an old replay link) still
plays out dry, exactly as it did; rules 3 stopped the hoop drifting on
Hard, so a rules 1 or 2 Hard hoops record still drifts.

## The physics is the same everywhere

The API checks a score by playing the match again, so a shot has to fly
the same way on the server as it did in the browser, to the bit. The
physics runs in fixed steps and uses only the operations JavaScript rounds
exactly (`+ - * /` and `Math.sqrt`); sine, cosine and arctangent are
`js/fmath.js`'s own, built from those, because `Math.sin` and friends may
differ in the last bit between engines. Randomness is `js/seed.js`'s,
from the seed, never `Math.random`.

## Leaderboard integrity

A browser game cannot prove its score. What the API does instead, with
`main-site/api/_lib/verify.js` and the SQL functions, is refuse a match
real play could not have made:

- only matches against the bot, started online: the start ticket's time is
  the server's, and so is the seed, so nobody can work the match out ahead
- the score is worked out from the shots by playing the match again; a
  record that does not make a finished match is refused
- a match that ran faster than the server's clock
- shots quicker than a hand, more than now and then: an arrow loosed a
  quarter second after drawing, darts stopped faster than a tap
- precision no person has: arrows grouped tighter than an Olympic archer's
  in wind, nearly every dart in a treble, double or bull, nearly every shot
  a swish
- a match from another browser, a second ending, or one played at the same
  time as another under the same name

A match on a seed somebody typed in, or two people on one device, is never sent; an online match is checked as above.
This bounds cheating; it does not prevent it.

## Sounds

The impacts, the crowd, the swish, the rim, the bounce, the post and the
whistle are short clips from [myinstants.com](https://www.myinstants.com),
trimmed and normalised (`main-site/sounds/`). Clips ripped from games or
films were left alone; these are general sound effects, but myinstants is
user uploaded and gives no licence, so check them before relying on them.
The kick is stack-game's `SoccerKick.wav`. Bowling's are myinstants clips
too, trimmed and normalised into `main-site/sounds/bowl-*.mp3`: the ball
rolling (`bowl-roll`, looped under the ball and following its speed), the
ball let go onto the lane (`bowl-release`), the crash into the pins
(`bowl-pin-hit`, and `bowl-strike` for a full rack), the pins going down
(`bowl-pins-fall`), the gutter guide's rails coming up (`bowl-bumpers-up`)
and the ball knocking off them (`bowl-bumper`), the ball into the gutter
(`bowl-gutter`), back up the ball return (`bowl-return`) and into the
rack (`bowl-rack`). The drop into the pit is silent (it was a loud clank). myinstants has nothing
named for a pinsetter, a ball return or bumper rails, so those are the
nearest general clips (a hydraulic machine, a rolling metal ball, a
clunk); check these as well. The rain (`Rain.mp3`, looped)
and the thunder (`Thunder.mp3`, played quieter and through a lower
low-pass filter the further off its strike is, as air soaks up a sound's
high notes over distance) were added with the weather; check their source
and licence too. Thunder is one of three takes, as stack-game cuts them:
the clap in `Thunder.mp3`, or one of the two rolls cut out of
`RainAndThunder.mp3`, a near strike more likely the clap and a far one a
roll. The splash of a ball or a keeper on the wet ground is stack-game's
`waterSplash.wav`, trimmed to `splash.mp3`. The bowstring, the bow's creak,
the wind and the heartbeat are synthesised in `js/audio.js`.

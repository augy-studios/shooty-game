# main-site

What Vercel deploys, served at <https://shooty.uwuapps.org>. No build step:
the files are served as they are, and `api/` holds the serverless functions.

| Path | What it is |
| --- | --- |
| `index.html` | The only page. Its `<head>` is the template for any page added later. |
| `404.html`, `404.css` | The shared not-found page. |
| `sw.js` | Service worker: the offline shell, and the update bar's waiting worker. |
| `manifest.json` | PWA manifest. Opens full screen when installed. |
| `UST-main.png`, `UST-192.png`, `UST-512.png`, `favicon.ico` | The app icon. Everything sits inside the circle a launcher crops to, so the 512 doubles as the maskable icon. |
| `tile.png`, `tile-wide.png`, `browserconfig.xml` | Windows tiles, from the same icon. |
| `css/theme.css` | The uwuapps theme, verbatim from `docs/uwuapps-theme.md`, time-based mode included. |
| `css/style.css` | Layout: the full-bleed game, the scoreboard, the sheets and the Edge Tray. |
| `js/` | ES modules, below. |
| `css/liquid-glass.css` | The liquid glass styles, unchanged from the spec. |
| `vendor/three/` | three.js r187, with its licence, vendored so it is precached and every game draws offline: the build, and the post-processing passes High graphics uses (`examples/jsm/`, unchanged from the same release). |
| `sounds/` | The recorded sounds; see the root README for where they came from. |
| `api/` | The API, below. |
| `images/` | Manifest screenshots, at the sizes `manifest.json` gives. Placeholders until real ones replace them. |

## js

Every file here is precached; `scripts/check-precache.mjs` fails if one is
not. The first group is pure, with no DOM, and the API imports it too, so
the browser and the server always agree on a match.

| File | What it does |
| --- | --- |
| `matchmaking.js` | Finding an online match: polls `/api/match`, then hands over to `party.js`. |
| `fmath.js` | Sine, cosine and arctangent built from exactly rounded operations, so every engine agrees. |
| `seed.js` | Seeds, and the random numbers a match draws from. |
| `rules.js` | The settings (difficulty, length, shot clock, mode), the timing every turn shares, the nerves, and scoring. |
| `physics.js` | Flight in fixed steps: gravity, drag against moving air, spin; aiming; bounces. |
| `sim-shared.js` | The weather, the wind, the sway of a hand, the arm tiring, and the pressure on a shot. |
| `sim.js` | A match as data: turns, the bot's turns, timing, points, and playing a record back. |
| `sim-archery.js`, `sim-darts.js`, `sim-hoops.js`, `sim-kicks.js`, `sim-bowling.js` | Each game's rules, sizes, bot and flight; bowling's ball down the lane and every pin on the deck. |
| `lanes.js` | A bowling party: two to ten players on one to ten lanes, every lane a match of its own on the one clock, and the standings across them. |
| `record.js` | A match as it is kept, sent and shared, and the token a long replay link carries. |
| `scene.js` | The three.js stage, its materials and outlines, the light, the wind's motes (soft round dots on High), High graphics' post-processing (MSAA, god rays, bloom, SMAA), and the 4K capture. |
| `godrays.js` | High graphics' god rays, after stack-game's: light shafts fanning out of the open sky past the trees, clouds and goal, towards the sun, and a lens flare over them; faint at dusk, nearly gone in the rain, none indoors. |
| `scene-props.js` | Trees, hills, clouds and the wind flags. |
| `weather.js` | When lightning flashes and thunder rolls in a wet match, from the seed and the game clock, so a replay storms the same. |
| `scene-weather.js` | The weather drawn: the grey sky and dark rain cloud, the drops and their splashes and ripples on the GPU, bigger splashes where things land, the wet ground and puddles, the forked lightning, and the stars on a clear night. |
| `scene-archery.js`, `scene-darts.js`, `scene-hoops.js`, `scene-kicks.js`, `scene-bowling.js` | Each game's world, and its aiming layer: reticles, sweeps, the power meter, the drag. Bowling's alley is drawn for realism rather than in the toon look: a glossy lane, pins and ball built to the USBC sizes, the gutters, the gutter guide's rails, the pinsetter's sweep and table, and the ball return. |
| `controls.js` | Each game's hands: how a press, a drag or a tap becomes a shot, and how a turn's aim looked, for the replay. |
| `game.js` | The screens, the match loop, the scoreboard, the result, submitting, seeds, sharing and shared replays. |
| `replay.js` | The instant replay's clock and controls. |
| `shot.js` | The replay's 4K picture: the caption band and the download, after stack-game's. |
| `party.js` | Playing a friend: on one device, or on two over `net.js`. |
| `net.js` | Pairing over PeerJS, from `docs/STUN-p2p-spec.md`, after stack-game's and uwuPromptr's, with the guest's Cloudflare TURN fallback from `docs/CFTURN-p2p-spec.md`. |
| `qr.js` | QR encoder for the join link, from uwuPromptr, so it works offline. |
| `audio.js` | Every sound: the recordings, and the synthesised bowstring, wind and heartbeat. |
| `tray.js` | The Edge Tray (`docs/edge-tray-spec.md`). |
| `api.js`, `leaderboard.js`, `settings.js` | The API client, and the leaderboard and settings windows, after MRT Station Guesser's. |
| `glass.js`, `liquid-glass.js`, `glass-page.js`, `glass-blobs.js` | Liquid glass, below. |
| `theme.js`, `icons.js`, `ui.js`, `update-bar.js`, `app.js` | Theme, inline SVG icons, modal and storage helpers, the update bar, and boot. |

## Liquid glass

The brand line, scoreboard, chips, callouts, round buttons, tray, panels and
dialogs are liquid glass over the game's canvas, to
`docs/liquid-glass-spec.md` at the repo root. The chat button and panel,
toasts and the update bar lie over other parts of the page, so they bend the
page itself in Chromium and are frosted elsewhere. `js/liquid-glass.js`,
`js/glass-page.js`, `js/glass-blobs.js` and `css/liquid-glass.css` are copied from the spec
unchanged; `js/glass.js` says what is glass here. Graphics Low in Settings
brings back the plain frosted glass.

## The games

Pick a game, a difficulty, a match length and a shot clock, and play the
bot or a friend. The players take turns; the bot's shots are drawn from the
seed, so a replay of a match has the same bot.

**Archery.** Three arrows each a round, 3, 5 or 7 rounds, on a World
Archery 122 cm face; the target walks back every round (15 to 30 m on Easy,
25 to 50 on Medium, 40 to 70 on Hard). Press and hold to draw, drag to aim,
let go to loose. The bow is sighted for the distance, so in still air an
arrow lands where the reticle is; the wind is the part to allow for. A
ring round the reticle fills as the draw is held, and turns red after four
seconds, when the arm starts to tire and the sway grows. Ties go to the
most Xs, then tens. The keyboard works too: hold Space, aim with the arrows.

**Darts.** Count down from 101, 301 or 501, three darts a visit, the last
dart landing the exact score; under zero is a bust. Tap to stop the side to
side sweep, tap again to stop the up and down one (Space or Enter work).
The sweeps carry the hand's tremor, and the throw adds a little more. The
board is a regulation one at the regulation height. After thirty visits
each, the nearer zero wins.

**Hoops.** Five spots round the arc each round, 2, 3 or 4 rounds, further
out every round; both players shoot from each spot. Press, pull back for
power and to the side to aim the other way, and let go. Two inside the
6.75 m line, three beyond, and a point more for a swish. The ball comes off
the rim and the glass. The hoop stays still on every difficulty (matches
recorded before rules 3 had it drift side to side on Hard, and their
replays still do).

**Kicks.** A penalty shootout, 3, 5 or 7 kicks each, then sudden death; it
ends early once one side cannot be caught. Drag from the ball to where you
want it on the goal and flick: a faster flick strikes harder, which gives
the keeper less time but spreads the shot; a drag that bows to one side
curls the ball that way. Against the bot you keep goal for its kicks: tap
where to dive. Dive too early and a good bot sees it and goes the other
way. Between two people the computer keeps goal for both.

**Bowling.** Ten-pin, indoors, with no wind: 3, 5 or 10 frames each (10
is a regulation game, 300 at most), a frame at a time. A strike is ten and
the next two balls, a spare ten and the next one, and the last frame gives
a strike two more balls and a spare one more. Drag sideways to pick where
to let the ball go, then flick up the lane: the flick's speed is the
ball's, its direction the line, and a flick that curves hooks the ball
that way. The lane is regulation (41.5 in wide, the head pin 60 ft from the
foul line, the pins 12 in apart), oiled for its first 40 ft, so a ball
skids there and hooks in the dry back end. The ball's weight is the
difficulty's: 10 lb on Easy, 13 on Medium, 16 on Hard; a heavier ball
barely deflects off the pins and carries them better, but it sways more in
the hand and cannot be thrown as fast. The pins are worked out one by one:
a pin hit hard enough tips over towards where it was pushed and its top
sweeps across the deck, which is how most of a strike's pins go down; one
pushed less wobbles and stays up; fallen pins slide, spin, come off the
kickbacks and drop into the pit. The pocket (a hooking ball into the 1 and
3 pins) strikes most often, and wider with a heavier ball. A gutter guide
is each player's own: rails come up out of both gutters for that player's
balls and the ball comes off them, and every pin counts eight instead of
ten. Against the bot it is set in the game's panel and the bot bowls
without it; with friends each player sets their own, and the rails go up
and down between balls. After every ball the pinsetter's sweep comes down, clears the fallen
pins into the pit, and the table respots the pins left standing or sets a
fresh rack, while the ball comes back up the return.

**The computer in goal** keeps goal the way a real keeper faces a
penalty. A kick reaches the line in 0.35 to 0.65 s, and a keeper needs
about 0.2 s to react and 0.6 s or more to dive to a corner, so against a
well struck kick it cannot wait to see the ball: it commits, a moment
before the strike, on what the kicker's run up gives away, and the better
the keeper the more often it reads the right side and the closer it gets
to where the ball is going. Against a soft kick, with time to watch it, it
reacts to the ball's first flight and goes for where that says it will
cross, which a curling or wind blown kick can still beat. And though
keepers nearly always dive (most kicks go to the sides), the good ones
stand up to a kick down the middle. Its skill is the difficulty's:

| | Reads the side | Reaction | Dive | Stands up to the middle |
| --- | --- | --- | --- | --- |
| Easy | 50%, a guess | 300 ms | 3.4 m/s | 35% |
| Medium | 60% | 240 ms | 4.0 m/s | 60% |
| Hard | 66% | 200 ms | 4.5 m/s | 85% |

Against a stand-in kicker it saves about one firm kick in ten on Easy,
one in five on Medium and one in four on Hard, more of the soft ones and
the ones down the middle; corners are the hardest to save, as they are.
Before rules 2 the keeper guessed blindly or read the kick outright;
those old matches still play with it.

**Rain, outdoors.** Archery, Hoops and Kicks are played outside, and the
seed decides the weather for the whole match: one match in five is in
light rain, with the odd roll of distant thunder (6 to 15 km off, so a
rumble, half a minute after a glow on the clouds); on Hard three in five
are, and that is a thunderstorm, heavier, with a strike every ten seconds
or so under 6 km away, the bolt in sight and the crack close behind (the
thunder comes about 2.9 s after the flash for every kilometre, the speed of
sound). Darts and Bowling are indoors and stay dry. A deck of dark rain cloud comes
over and the sky greys. The rain is drawn to scale and the way stack-game
draws it, every drop a streak worked out on the GPU: drops of about 1 mm
falling at about 4 m/s in light rain and 2 to 3 mm at about 7 m/s in a
storm, carried sideways at the wind's speed, so in a strong wind the rain
slants hard. On High every drop splashes where it lands, a crown of
droplets for a fifth of a second, and rings spread across the puddles (and
faintly across the court's film of water) at about 24 cm/s, the slowest a
ripple on water can travel. A ball bouncing, an arrow burying itself or a
keeper landing from a dive throws up a spray of droplets and sends out
bigger, faster rings, with a splash you can hear. Lightning is a forked
bolt brighter than white, which the bloom spreads into a glow. A chip says
it is wet, and everything is slippery, which makes the game a little
harder:

| Game | What the rain does |
| --- | --- |
| Archery | The grip and the footing are slick, so the reticle sways 7% more in light rain and 12% in a storm; wet fletching drags a little more than the bow is sighted for, so arrows sit a touch low and the wind has longer to push them. |
| Hoops | A wet ball slips in the hand, so aim and pull wander 5 to 8% more; off a wet rim and glass it skids instead of gripping, and off the court it comes up lower and slides on. |
| Kicks | The standing foot slides, so kicks spread up to 35% more; the ball skids on off the wet grass, squirts off the keeper's gloves instead of sticking, and the keeper pushes off the turf a little slower. |

Rain also adds to the pressure on every shot (0.05 in light rain, 0.08 in
a storm), so the heart runs faster and the hands shake more, and since
pressure scales points, a wet shot that goes in is worth a little more.
The bot plays in the same rain. In the stand-in tests a wet match scores
about 7% less in Archery, 10 to 13% less in Hoops and 2% less in Kicks.

**Wind, accuracy and nerves, in every game.** Every shot but a bowling ball (indoors, in still air) has its own wind,
shown as a chip with its speed and an arrow (up is down the range), as
motes drifting through the scene, and as flags. A shot flies with drag
against the moving air, so the wind pushes it as much as it would push the
real thing: a fast arrow a little, a slow ball a lot. Every aim sways, from
the body's drift, breathing, the hand's tremor and a kick on every
heartbeat. The pressure on a shot (how late in the match, how close the
score, whether it can win or lose it, how tight the clock) raises the
heart rate, shown on its own chip and heard on the big shots, and makes the
sway up to 2.6 times larger. The bot feels it too: its spread widens under
pressure, and how much of the wind it allows for depends on its difficulty.
On Easy, a setting shows aim guides: where the wind will take an arrow, and
the power band that drops a still air shot in.

## Scoring

The score grows as the match goes on. Each shot scores its game's points:

| Game | Points |
| --- | --- |
| Archery | 10 a ring, 5 more for an X |
| Darts | what the dart scores, 50 more for the dart that finishes; nothing for a bust |
| Hoops | 50 for two, 75 for three, 25 more for a swish |
| Kicks | 60 a goal, 30 more in a top corner, 60 a save |
| Bowling | 10 for every point the ball adds to the bowling score (its pins, and the bonus it pays an earlier strike or spare), 8 with the gutter guide |

Each shot's points are then scaled by the round (8% more each round), the
shot clock (Off 100%, 10 s 110%, 5 s 125%, 3 s 150%), the wind (up to 40%
more at the strongest the difficulty blows) and the pressure (up to 30% more
on the shot that decides it). The match's total is scaled by the difficulty
(75%, 100%, 150%) and the length (100%, 115%, 130%), and beating the bot
adds a quarter, drawing a tenth.

## Seeds, replays and sharing

**Seeds.** Every match has one, such as `BXK4-M9TR`. It decides the weather, the wind on
every shot, every one of the bot's shots, the sway, the archery distances
and the hoops spots. It shows on the result, with Copy and Play it; paste
one into a game's panel to play that match again. A match on a typed seed
is not scored.

**Instant replay.** When a match ends it plays itself back (a setting turns
this off): the aim with its sway, every flight and every landing, with the
scoreboard as it stood and a line saying what happened. Play and pause, a
step back or forward one shot at a time, a timeline, and 0.5x, 1x, 2x or 4x
as in Word Rain, the speed picked last remembered. Space and the arrow keys
work too. On a narrow screen the panel folds to its controls while the
replay runs.

**A picture.** The camera button in the replay's controls (or P) saves a
picture of the moment showing, as stack-game does: drawn at 4K, 3840 pixels
along the longer side (held to 4K UHD's pixel count in all, and about 6
megapixels on a phone), in the graphics quality picked, with nothing of the
page over it. A frosted band along the bottom gives the player's name, how
the match went and the score, the game, difficulty, length, weather, seed
and day, and uwuShooty's icon and address; the view is zoomed out just
enough that all the screen showed sits above the band. It goes straight
into the browser's downloads.

**Sharing.** Share replay makes a link, through the device's share sheet
where it has one and the clipboard otherwise. Online it is a short link,
`/r/Xk3m9QaB`, stored by the API; one for a match the API started is copied
from the server's own record and marked checked. Offline, or if the API is
unavailable, the link carries the whole match instead, `/?watch=...`, as
chess-game's do, and opens offline once the site has been visited.

## Playing a friend

**On this device.** Two names, and the device is passed between you; the
intro gives a moment to hand it over when the shooter changes. At Bowling
each name has its own gutter guide.

**A bowling party,** online: up to ten players, the host, up to nine
friends who join by the code, and bots the host adds, each bot with its own
difficulty (its ball and how well it bowls). Every person bowls the host's
ball. The host picks how many lanes, one to ten: players are spread across
them evenly in seat order, and the host can move anyone to another lane.
Players on a lane take turns frame by frame, and every lane bowls at once,
each on the one clock (`js/lanes.js`). Your lane fills the screen and every
other lane plays live in a small view along the edge; tap one to watch it,
and the view comes back to your lane for your turn. The party ends when the
last lane finishes, ranked by bowling score across every lane. Its replay
plays every lane, and shares like any other. The other games stay two
players.

**Watching,** in any of the five games: up to ten people can join a
party to watch, on top of the players. The join form has "Join to play"
and "Join to watch"; whoever comes to play when every seat is taken, or
while a match is under way, watches instead, and has a seat in the next
match if one is free. Between matches each person can switch themselves,
"Play next match" or "Sit out and watch", from the lobby. A watcher sees
the match live with no controls, and its own neutral result. In a bowling
party anyone can tap a name in the standings to follow that player from
lane to lane ("Following ..." chip to stop); a watcher, or a player whose
own lane is over, is otherwise moved by itself to the lane bowling next.
When a match ends, Play again takes everyone back to the lobby, with the
seats, bots and lanes kept, and the host starts the next one. The host
sends the whole record only when it changes (and every two seconds), so a
full party with watchers stays light.

**On two devices,** per `docs/STUN-p2p-spec.md` and
`docs/CFTURN-p2p-spec.md`. The guest tries the direct path first (STUN
only, 15 seconds). If that cannot open, it fetches short-lived Cloudflare
TURN credentials from `/api/turn` and tries once more through the relay (20
seconds), showing "Trying another route." meanwhile, and "Via relay." once
connected through it. A code that needed the relay is remembered for the
tab, so coming back to it goes straight to the relay. If the relay is
unavailable (switched off, rate limited, offline), the guest says it could
not reach the other device, exactly as before. The host is always STUN
only. Same wifi, or a hotspot, is still best: it stays direct. To try the
relay on purpose, add `&relay=1` to a join link. PeerJS loads from cdnjs only when somebody
hosts or joins, and is never cached. One device hosts with a six character
code, a link (`/join?id=CODE`) or a QR code, and the other joins. The match
is the host's game and settings on a fresh seed. The host's device referees:
it plays every shot through `js/sim.js` and sends the other device the
record and its clock 20 times a second, which is also the heartbeat; each
device sends its shots, and its hands while it aims, so each sees the other
aim live.

Matches with other people are ranked on the separate Online leaderboard (see Ranked online matches); two people on one device are not ranked.

**Privacy:** between two devices on a direct path each learns the other's
public IP address, as any peer-to-peer connection does, and PeerJS's broker
sees peer ids and IP addresses, never the match. When the relay is used,
Cloudflare carries the encrypted traffic and sees both devices' IP
addresses and how much passes, never the match; the host then sees a
Cloudflare address, not the guest's. The privacy policy should say so.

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
  guest's submit answers `host_pending`; the page asks again for about ten
  seconds.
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
  and by browser, and see "The host removed you from the game."

## Settings

Kept in this browser, after MRT Station Guesser's:

| Setting | Default | What it does |
| --- | --- | --- |
| Leaderboard name | not set | Checked by `/api/leaderboard/name`. |
| Add finished matches automatically | off | Needs a name. |
| Play the replay when a match ends | on | |
| Show the aim guides on Easy | on | |
| Sound effects | on | Also the button at the top of the tray. |
| Hear your heartbeat on the big shots | on | |
| Short buzzes | on | Where the device can vibrate. |
| Graphics | High | High has liquid glass, and draws through post-processing: 4x MSAA, god rays and a lens flare from the sky outdoors, a soft bloom on anything brighter than white (lightning above all), and SMAA. Low has plain frosted glass, and draws one pixel per CSS pixel, no shadows and no post-processing. |
| Live lane views | on | In a bowling party, the small views of the other lanes play live. Off, their tiles still show who is bowling and the scores. On Low graphics they are redrawn a few times a second instead of every few frames. |

Each game's difficulty, length and shot clock are remembered too, and
your own gutter guide at Bowling (and each name's, on one device).

## Leaderboards

Each game has two, after MRT Station Guesser's: each name's best match, and
every match under a name added up (with its matches and wins). See the root
README for what is checked.

## Offline and updates

Everything the page loads is precached, three.js and the sounds included, so
the site opens and plays with no connection, replays and long replay links
too. Only the leaderboards, short replay links and two-device matches need
the network. Nothing under `/api/` is ever cached.

A new service worker installs and waits. The update bar offers Reload or Not
now, and nothing reloads until the player asks
(`docs/update-bar-spec.md`). Bump `VERSION` in `sw.js` on every change to
anything in this directory.

## API

| Endpoint | Body | Returns |
| --- | --- | --- |
| `POST /api/game/start` | `client_key, game, difficulty, length, clock` | `game_id, seed, created_at` |
| `POST /api/game/finish` | `game_id, client_key, record` | `elapsed_ms` |
| `POST /api/game/submit` | `game_id, client_key, name, record` | `name, score, result, elapsed_ms, rank, best_score, total, matches, total_rank` |
| `POST /api/leaderboard/name` | `name` | `name`, cleaned, or a `400` saying why not |
| `GET /api/leaderboard` | `?game=archery\|darts\|hoops\|kicks\|bowling&board=best\|total` | `game, board, entries`, cached 30 s |
| `POST /api/match` | `action: poll\|cancel, client_key, ticket?, size, code, name?, settings?` | `status: waiting\|matched\|expired`, and for a match its `role, code, players, settings`. Never cached |
| `POST /api/turn` | `{}`, from this site only | `iceServers, ttl`: Cloudflare TURN credentials for 4 hours. `403` from another site, `503` off or not configured, `502` Cloudflare failed. Never cached |
| `POST /api/replay/create` | `game_id, client_key, name?`, or `record, name?, played_at?` | `id`, for `/r/<id>` |
| `GET /api/replay` | `?id=` | `record, name, verified, created_at, played_at`, cached a day |

`record` is `js/record.js`'s shape. Errors are `{ error, message? }` with a
matching status: `400` bad input or name, `403` another browser's match,
`404` no such match, `409` refused (`not_this_game`, `bad_record`,
`unfinished`, `too_fast`, `inhuman`, `already_submitted`, `mismatch`,
`overlap`), `410` older than 12 hours, `429` too many requests. Start and
finish are limited to 120 an address per 10 minutes, submit and replay
create to 60.

## Environment variables (Vercel)

Documented in `.env.example`. `.vercelignore` keeps every env file out of
deployments, since anything in this directory would otherwise be served.

| Variable | Used for |
| --- | --- |
| `SUPABASE_URL` | The shared uwuapps project. |
| `SUPABASE_SERVICE_KEY` | Service role key. Server side only, never sent to a browser. |
| `CF_TURN_KEY_ID` | Cloudflare TURN key ID. Without it, `/api/turn` answers 503 and pairing stays STUN only. |
| `CF_TURN_API_TOKEN` | That key's API token. Server side only; only the credentials it makes leave `/api/turn`. |
| `TURN_ALLOWED_ORIGINS` | Optional. Other origins, comma separated, allowed to use this `/api/turn` besides this site. |
| `TURN_DISABLED` | Optional. Any value switches the relay off after a redeploy. |

// Bowling: ten-pin, indoors, no wind. Three, five or ten frames each
// (ten is a regulation game, 300 at most), turn about a frame at a time.
// A strike is ten and the next two balls; a spare ten and the next one;
// the last frame gives a strike two more balls and a spare one more, so
// the last frame alone can make thirty.
//
// The lane is a regulation one: 41.5 inches (1.054 m) between the
// gutters, the head pin 60 feet (18.288 m) from the foul line, the pins
// on spots 12 inches apart in a triangle, the pin deck ending 2 ft 10 3/16
// in past the head pin, where the pit is. Gutters 9.25 in wide either side
// and kickbacks (the side walls of the pin deck) past them. The pins are
// 15 in tall and 4.766 in across at the belly, 1.59 kg; the ball 8.5 in
// across. The first 40 feet are oiled: the ball skids there and hooks in
// the dry back end, the way a house shot plays.
//
// The ball's weight is the difficulty's: 10 lb on Easy, 13 lb on Medium,
// 16 lb on Hard. A heavier ball carries the pins better, since it barely
// deflects off them, but it is harder to hold steady: the hand sways and
// the arm tires more, and it cannot be thrown as fast.
//
// The physics is the top-down picture of the deck, in fixed steps with
// only exactly rounded operations (js/fmath.js), so the API plays every
// pin the same way the browser did. Standing pins are discs at the
// height the ball meets them. A pin hit hard enough falls: it tips over
// its base towards where it was pushed, and while it does its top sweeps
// out across the deck, so a falling pin takes its neighbours with it, the
// way most of a strike's pins go down. A pin pushed less than that only
// wobbles and stays up, and how hard is enough differs a little pin to
// pin, from the seed. Fallen pins slide, spin and knock others, come off
// the kickbacks, and drop into the pit or the gutters.
//
// With the gutter guide on, rails come up out of both gutters and the
// ball comes off them instead of going in. It is each player's own: in a
// match with the bot, the person's (record.bumpers; the bot bowls without
// it, by rules 4), and with friends, each player's (record.players). It
// scores eight a pin, not ten.
//
// Shot, as recorded: [press ms, release ms, x mm where it is let go,
// across the foul line, angle in hundredths of a degree (to the right
// positive), power permille, hook permille (the way it curls, to the
// right positive)].

import { gauss, unit, SALT } from "./seed.js";
import { sin, cos, PI } from "./fmath.js";
import { MAX_AIM_MS } from "./rules.js";
import { fatigue } from "./sim-shared.js";
import { DT } from "./physics.js";

const IN = 0.0254;
export const LANE_HALF = (41.5 * IN) / 2;
export const GUTTER_W = 9.25 * IN;
export const GUTTER_X = LANE_HALF + GUTTER_W / 2;
export const KICKBACK_X = LANE_HALF + GUTTER_W;
export const HEAD_Z = 18.288;
export const PIN_SPACING = 12 * IN;
export const ROW = PIN_SPACING * 0.8660254037844386;
export const PIT_Z = HEAD_Z + (34 + 3 / 16) * IN;
export const OIL_Z = 12.192;
export const BALL_R = 0.1085;
export const PIN_R = 0.0605;
export const PIN_H = 15 * IN;
export const PIN_MASS = 1.59;
// How far a ball is let go past the foul line.
export const RELEASE_Z = 0.35;
// The furthest either side a ball can be let go, metres.
export const MAX_X = 0.46;
// Where the gutter guide's rails stand, their inside faces.
export const BUMPER_X = LANE_HALF + 0.035;
// The gutter guide runs from just past the foul line to the pin deck.
export const BUMPER_Z = [0.5, HEAD_Z - 0.3];
// How deep the ball sits in the gutter.
export const GUTTER_DROP = 0.065;

// The ten spots, numbered as on a pinsetter: 1 the head pin, 2 and 3
// behind it (2 on the left), then 4 5 6, then 7 8 9 10.
export const SPOTS = (() => {
  const out = [];
  const rows = [[0], [-1, 1], [-2, 0, 2], [-3, -1, 1, 3]];
  rows.forEach((row, r) => {
    for (const k of row) out.push({ x: (k * PIN_SPACING) / 2, z: HEAD_Z + r * ROW });
  });
  return out;
})();

// Ball weights, lb and kg; the fastest it can be thrown, m/s; how much it
// sways; how the bot plays with it.
const TUNING = {
  easy: { lb: 10, mass: 4.536, vMax: 9.4, sway: 0.0024, err: 0.0010, botSd: 0.0040, botSpeed: 7.4 },
  medium: { lb: 13, mass: 5.897, vMax: 8.9, sway: 0.0036, err: 0.0015, botSd: 0.0026, botSpeed: 7.7 },
  hard: { lb: 16, mass: 7.257, vMax: 8.4, sway: 0.0052, err: 0.0021, botSd: 0.0016, botSpeed: 7.6 },
};
export const V_MIN = 4.2;
// The most sideways speed a full hook gives the ball, m/s.
export const HOOK_MAX = 0.95;

// The lane: grip in the oil and on the dry boards, and how fast the ball
// slows on each.
const MU_OIL = 0.022;
const MU_DRY = 0.19;
const SLOW_OIL = 0.28;
const SLOW_DRY = 0.7;
// The ball and the pins.
const E_BALL_PIN = 0.62;
const E_PIN_PIN = 0.7;
const E_KICKBACK = 0.55;
const E_BUMPER = 0.38;
// A fallen pin sliding on the deck.
const PIN_SLIDE = 3.6;
// A standing pin that wobbles settles fast.
const PIN_WOBBLE = 9;
const FALL_MS = 300;
// The length of a fallen pin's top on the deck, metres.
const PIN_REACH = PIN_H * 0.86;
const DOWN_R = 0.055;
const MAX_STEPS = 240 * 9;
const SAMPLE = 4;
const SAMPLE_MS = (1000 * SAMPLE) / 240;

const int = (v) => Number.isInteger(v);
const mm = (v) => Math.round(v * 1000) / 1000;

// A frame's balls into its total and how much each ball adds, with the
// bonus of earlier strikes and spares, as the balls come.
export function frameScores(frames, count) {
  const balls = [];
  frames.forEach((f, k) => f.forEach((p) => balls.push({ p, k })));
  const totals = [];
  let run = 0;
  let b = 0;
  for (let k = 0; k < frames.length; k++) {
    const f = frames[k];
    const last = k === count - 1;
    let total = null;
    if (last) {
      const done = f.length === 3 || (f.length === 2 && f[0] + f[1] < 10);
      if (done) total = f.reduce((s, p) => s + p, 0);
    } else if (f[0] === 10) {
      if (balls.length > b + 2) total = 10 + balls[b + 1].p + balls[b + 2].p;
    } else if (f.length === 2) {
      if (f[0] + f[1] === 10) {
        if (balls.length > b + 2) total = 10 + balls[b + 2].p;
      } else total = f[0] + f[1];
    }
    b += f.length;
    if (total === null) break;
    run += total;
    totals.push(run);
  }
  return totals;
}

// Pins down so far plus every bonus already known: the score a ball adds
// is this after it less this before, so a match's balls add up to the
// bowling score.
export function credited(frames, count) {
  const balls = [];
  frames.forEach((f, k) => f.forEach((p, j) => balls.push({ p, k, j })));
  let sum = 0;
  for (let i = 0; i < balls.length; i++) {
    const { p, k, j } = balls[i];
    sum += p;
    if (k === count - 1) continue;
    const f = frames[k];
    const strike = j === 0 && p === 10;
    const spare = j === 1 && f[0] + p === 10;
    const take = strike ? 2 : spare ? 1 : 0;
    for (let n = 1; n <= take && i + n < balls.length; n++) sum += balls[i + n].p;
  }
  return sum;
}

// The marks a frame shows: X, / and - as on a scoresheet.
export function marks(f, last = false) {
  const out = [];
  for (let j = 0; j < f.length; j++) {
    const p = f[j];
    const fresh = j === 0 || (last && (f[j - 1] === 10 || (j === 2 && f[0] + f[1] === 10 && f[0] !== 10)));
    if (fresh && p === 10) out.push("X");
    else if (!fresh && f[j - 1] + p === 10 && !(last && j === 2 && f[0] === 10 && f[1] === 10)) out.push("/");
    else if (last && j === 2 && f[0] === 10 && f[1] !== 10 && f[1] + p === 10) out.push("/");
    else out.push(p === 0 ? "-" : String(p));
  }
  return out;
}

/* ---- the ball down the lane, alone ---- */

// One step of the ball: the hook in the dry, the grip in the oil, and the
// slowing. b: { x, z, vx, vz, s } where s is the sideways speed its spin
// can still give it.
function ballStep(b) {
  const dry = b.z > OIL_Z;
  const grip = (dry ? MU_DRY : MU_OIL) * 9.81 * 0.5;
  if (b.s !== 0) {
    const d = grip * DT;
    if (b.s > 0) {
      const dv = b.s < d ? b.s : d;
      b.vx += dv;
      b.s -= dv;
    } else {
      const dv = -b.s < d ? -b.s : d;
      b.vx -= dv;
      b.s += dv;
    }
  }
  const slow = (dry ? SLOW_DRY : SLOW_OIL) * DT;
  if (b.vz > slow) b.vz -= slow;
  b.x += b.vx * DT;
  b.z += b.vz * DT;
}

// The ball as it leaves the hand.
function launch(x, angle, speed, hook) {
  return { x, z: RELEASE_Z, vx: speed * sin(angle), vz: speed * cos(angle), s: hook * HOOK_MAX };
}

// Where a ball crosses z, rolled alone with no pins, gutters or rails;
// the bot's sight.
export function crossing(x, angle, speed, hook, z) {
  const b = launch(x, angle, speed, hook);
  for (let n = 0; n < MAX_STEPS && b.z < z; n++) ballStep(b);
  return b.x;
}

/* ---- the deck ---- */

function freshRack() {
  return SPOTS.map((s, k) => ({ n: k + 1, x: s.x, z: s.z }));
}

// Contact between a disc (the ball, or a standing pin) at (px, pz) of
// radius r and a pin. Returns the normal from the pin to the disc and
// the overlap, or null.
function contact(px, pz, r, pin) {
  let cx = pin.x;
  let cz = pin.z;
  let rr = PIN_R;
  if (pin.state !== "up") {
    // Fallen or falling: the top reaches out along its axis.
    const reach = pin.reach;
    const ux = pin.ux;
    const uz = pin.uz;
    let t = (px - pin.x) * ux + (pz - pin.z) * uz;
    t = t < 0 ? 0 : t > reach ? reach : t;
    cx = pin.x + ux * t;
    cz = pin.z + uz * t;
    rr = DOWN_R;
  }
  const dx = px - cx;
  const dz = pz - cz;
  const d2 = dx * dx + dz * dz;
  const lim = r + rr;
  if (d2 >= lim * lim) return null;
  const d = Math.sqrt(d2);
  if (d < 1e-9) return { nx: 0, nz: -1, over: lim };
  return { nx: dx / d, nz: dz / d, over: lim - d };
}

// Equal and opposite push along the normal, from a (moving along n) and b.
function bounce(a, ma, b, mb, nx, nz, e) {
  const rel = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  if (rel >= 0) return 0;
  const j = (-(1 + e) * rel) / (1 / ma + 1 / mb);
  a.vx += (j / ma) * nx;
  a.vz += (j / ma) * nz;
  b.vx -= (j / mb) * nx;
  b.vz -= (j / mb) * nz;
  return j;
}

// A pin knocked hard enough goes over, towards where it was pushed.
function topple(pin, at, seedNum, i, k) {
  const speed = Math.sqrt(pin.vx * pin.vx + pin.vz * pin.vz);
  pin.state = "falling";
  pin.fellAt = at;
  pin.ux = speed > 1e-6 ? pin.vx / speed : 0;
  pin.uz = speed > 1e-6 ? pin.vz / speed : 1;
  pin.reach = 0;
  // A spin about its middle as it lands, from the seed.
  pin.w = (unit(seedNum, i, SALT.pinSpin, k) - 0.5) * 7;
}

// Sends the ball down the lane into the pins. Returns what happened, and
// what the drawing needs: the ball's path, every pin's, and the moments
// to be heard.
export function roll(standing, shot, opts) {
  const { mass, bumpers, seedNum, i } = opts;
  const ball = { ...launch(shot.x, shot.angle, shot.speed, shot.hook), y: BALL_R, state: "lane" };
  const pins = standing.map((p) => ({ n: p.n, x: p.x, z: p.z, vx: 0, vz: 0, state: "up", fellAt: -1, ux: 0, uz: 1, reach: 0, w: 0, moved: false, path: [], from: -1 }));
  const thresholds = pins.map((p) => 0.32 + 0.3 * unit(seedNum, i, SALT.pinFall, p.n));
  const ballPath = [];
  const events = [];
  let gutterAt = -1;
  let pitAt = -1;
  let firstHit = -1;
  let lastMove = 0;
  let quiet = 0;
  let bumped = 0;
  const pushBall = () => ballPath.push(mm(ball.x), mm(ball.y), mm(ball.z));
  pushBall();
  let n = 0;
  for (n = 1; n <= MAX_STEPS; n++) {
    const ms = n * DT * 1000;

    // The ball.
    if (ball.state === "lane") {
      ballStep(ball);
      const side = ball.x < 0 ? -1 : 1;
      const onRails = bumpers && ball.z >= BUMPER_Z[0] && ball.z <= BUMPER_Z[1];
      if (onRails && side * ball.x + BALL_R > BUMPER_X) {
        ball.x = side * (BUMPER_X - BALL_R);
        if (side * ball.vx > 0) {
          const hit = side * ball.vx;
          ball.vx = -ball.vx * E_BUMPER;
          ball.vz *= 0.985;
          ball.s *= 0.45;
          if (ms - bumped > 120) events.push({ kind: "bumper", ms: Math.round(ms), speed: mm(hit), side });
          bumped = ms;
        }
      } else if (side * ball.x > LANE_HALF) {
        ball.state = "gutter";
        gutterAt = ms;
        ball.vx = 0;
        ball.s = 0;
        events.push({ kind: "gutter", ms: Math.round(ms), side });
      }
      if (ball.z > PIT_Z) {
        ball.state = "pit";
        pitAt = ms;
        events.push({ kind: "pit", ms: Math.round(ms) });
      }
    } else if (ball.state === "gutter") {
      const side = ball.x < 0 ? -1 : 1;
      const to = side * GUTTER_X;
      ball.x += (to - ball.x) * 0.12;
      ball.y += (BALL_R - GUTTER_DROP - ball.y) * 0.12;
      if (ball.vz > 0.4 * DT) ball.vz -= 0.4 * DT;
      ball.z += ball.vz * DT;
      if (ball.z > PIT_Z) {
        ball.state = "pit";
        pitAt = ms;
        events.push({ kind: "pit", ms: Math.round(ms) });
      }
    } else if (ball.state === "pit") {
      // Over the edge and down into the pit, onto the cushion.
      ball.z += ball.vz * DT * 0.6;
      ball.vz *= 0.97;
      ball.y = Math.max(-0.35, ball.y - 2.5 * DT);
    }

    // The ball on the deck meets the pins.
    if (ball.state === "lane") {
      for (let k = 0; k < pins.length; k++) {
        const p = pins[k];
        if (p.state === "pit" || p.state === "gutter") continue;
        const c = contact(ball.x, ball.z, BALL_R, p);
        if (!c) continue;
        const before = Math.sqrt(p.vx * p.vx + p.vz * p.vz);
        const j = bounce(ball, mass, p, PIN_MASS, c.nx, c.nz, E_BALL_PIN);
        // Push them apart, the pin most.
        p.x -= c.nx * c.over * 0.8;
        p.z -= c.nz * c.over * 0.8;
        ball.x += c.nx * c.over * 0.2;
        ball.z += c.nz * c.over * 0.2;
        if (j > 0) {
          scatter(p, seedNum, i, k * 7 + 1);
          const dv = Math.sqrt(p.vx * p.vx + p.vz * p.vz) - before;
          if (firstHit < 0) firstHit = ms;
          events.push({ kind: "ball", ms: Math.round(ms), n: p.n, speed: mm(j / PIN_MASS) });
          if (p.state === "up" && (dv > thresholds[k] || j / PIN_MASS > thresholds[k])) topple(p, ms, seedNum, i, k);
          if (!p.moved) {
            p.moved = true;
            p.from = n;
          }
        }
      }
    }

    // The pins among themselves.
    for (let a = 0; a < pins.length; a++) {
      const pa = pins[a];
      if (pa.state === "pit" || pa.state === "gutter") continue;
      for (let b = a + 1; b < pins.length; b++) {
        const pb = pins[b];
        if (pb.state === "pit" || pb.state === "gutter") continue;
        if (pa.state !== "up" && pb.state !== "up") {
          // Two fallen pins: their middles, as discs.
          const mx = pa.x + pa.ux * pa.reach * 0.5;
          const mz = pa.z + pa.uz * pa.reach * 0.5;
          const nx0 = pb.x + pb.ux * pb.reach * 0.5;
          const nz0 = pb.z + pb.uz * pb.reach * 0.5;
          const dx = mx - nx0;
          const dz = mz - nz0;
          const d2 = dx * dx + dz * dz;
          const lim = 0.11;
          if (d2 < lim * lim && d2 > 1e-12) {
            const d = Math.sqrt(d2);
            bounce(pa, PIN_MASS, pb, PIN_MASS, dx / d, dz / d, 0.3);
          }
          continue;
        }
        // A standing one against the other: whichever stands is the disc.
        const [up, other] = pa.state === "up" ? [pa, pb] : [pb, pa];
        const c = contact(up.x, up.z, PIN_R, other);
        if (!c) continue;
        const before = Math.sqrt(up.vx * up.vx + up.vz * up.vz);
        const j = bounce(up, PIN_MASS, other, PIN_MASS, c.nx, c.nz, E_PIN_PIN);
        up.x += c.nx * c.over * 0.5;
        up.z += c.nz * c.over * 0.5;
        other.x -= c.nx * c.over * 0.5;
        other.z -= c.nz * c.over * 0.5;
        if (j > 0) {
          const k = pins.indexOf(up);
          scatter(up, seedNum, i, k * 7 + 3);
          const dv = Math.sqrt(up.vx * up.vx + up.vz * up.vz) - before;
          if (j / PIN_MASS > 0.15) events.push({ kind: "pin", ms: Math.round(ms), n: up.n, speed: mm(j / PIN_MASS) });
          if (up.state === "up" && (dv > thresholds[k] || j / PIN_MASS > thresholds[k])) topple(up, ms, seedNum, i, k);
          for (const q of [up, other]) {
            if (!q.moved) {
              q.moved = true;
              q.from = n;
            }
          }
        }
      }
    }

    // Every pin moves on.
    let moving = ball.state === "lane" || ball.state === "gutter";
    for (const p of pins) {
      if (p.state === "pit") continue;
      const sp = Math.sqrt(p.vx * p.vx + p.vz * p.vz);
      const drag = (p.state === "up" ? PIN_WOBBLE : PIN_SLIDE) * DT;
      if (sp > drag) {
        p.vx -= (p.vx / sp) * drag;
        p.vz -= (p.vz / sp) * drag;
      } else {
        p.vx = 0;
        p.vz = 0;
      }
      p.x += p.vx * DT;
      p.z += p.vz * DT;
      if (p.state === "falling") {
        const u = (ms - p.fellAt) / FALL_MS;
        p.reach = PIN_REACH * (u >= 1 ? 1 : u * (2 - u));
        if (u >= 1) p.state = "down";
      }
      if (p.state === "falling" || p.state === "down") {
        // Its spin turns its length round on the deck, slowing.
        if (p.w !== 0) {
          const a = p.w * DT;
          const nx = p.ux - p.uz * a;
          const nz = p.uz + p.ux * a;
          const len = Math.sqrt(nx * nx + nz * nz);
          p.ux = nx / len;
          p.uz = nz / len;
          // Spinning is slowed by the deck, hard once it stops sliding.
          p.w *= 1 - (p.vx === 0 && p.vz === 0 ? 9 : 2.5) * DT;
          if (p.w < 0.08 && p.w > -0.08) p.w = 0;
        }
        // Off the kickbacks.
        const ends = [p.x, p.x + p.ux * p.reach];
        for (const ex of ends) {
          if (ex > KICKBACK_X && p.vx > 0) {
            p.vx = -p.vx * E_KICKBACK;
            p.x -= ex - KICKBACK_X;
            events.push({ kind: "wall", ms: Math.round(ms), speed: mm(-p.vx) });
          } else if (ex < -KICKBACK_X && p.vx < 0) {
            p.vx = -p.vx * E_KICKBACK;
            p.x += -KICKBACK_X - ex;
            events.push({ kind: "wall", ms: Math.round(ms), speed: mm(p.vx) });
          }
        }
        // Into the pit off the back of the deck, or down into a gutter.
        if (p.z > PIT_Z && p.z + p.uz * p.reach > PIT_Z) p.state = "pit";
        else if (p.state === "down" && (p.x > LANE_HALF + 0.03 || p.x < -LANE_HALF - 0.03) && p.z < PIT_Z) {
          if (p.z < HEAD_Z - 0.4 || (p.x > LANE_HALF + 0.06 || p.x < -LANE_HALF - 0.06)) p.state = "gutter";
        }
      }
      if (p.vx !== 0 || p.vz !== 0 || p.state === "falling" || p.w !== 0) moving = true;
      if (p.moved && n % SAMPLE === 0) p.path.push(mm(p.x), mm(p.z), mm(p.ux), mm(p.uz), mm(p.reach), p.state === "pit" ? 1 : 0);
    }
    if (n % SAMPLE === 0) pushBall();
    if (moving) {
      lastMove = n;
      quiet = 0;
    } else quiet += 1;
    // Done once the ball is gone and nothing has moved for a moment.
    if (ball.state === "pit" && quiet > 24 && n * DT * 1000 - pitAt > 250) break;
  }
  pushBall();
  const endMs = Math.round(Math.min(n, MAX_STEPS) * DT * 1000);
  const after = pins.map((p) => ({ n: p.n, x: mm(p.x), z: mm(p.z), up: p.state === "up" }));
  return {
    ballPath,
    pins: pins.map((p) => ({ n: p.n, x0: mm(standing.find((s) => s.n === p.n).x), z0: mm(standing.find((s) => s.n === p.n).z), fellAt: p.fellAt < 0 ? -1 : Math.round(p.fellAt), fromMs: p.from < 0 ? -1 : Math.round(((p.from - (p.from % SAMPLE)) * 1000) / 240), path: p.path, up: p.state === "up", spin: mm(p.w) })),
    after,
    events,
    gutterAt: gutterAt < 0 ? -1 : Math.round(gutterAt),
    pitAt: pitAt < 0 ? -1 : Math.round(pitAt),
    hitAt: firstHit < 0 ? -1 : Math.round(firstHit),
    endMs,
    lastMs: Math.round((lastMove * 1000) / 240),
  };
}

// A struck pin flies off a little to one side or the other of the push,
// as the round of a real pin and the ball's spin send it.
function scatter(p, seedNum, i, k) {
  const a = gauss(seedNum, i, SALT.pinScatter, k) * 0.09;
  const c = 1 - (a * a) / 2;
  const vx = p.vx * c - p.vz * a;
  const vz = p.vz * c + p.vx * a;
  p.vx = vx;
  p.vz = vz;
}

// Where a pin is at `ms` after the release, for the drawing: x, z on the
// deck, the axis it lies along (ux, uz), how far its top reaches out,
// whether it is down in the pit.
export function pinAt(pin, ms) {
  const pts = pin.path;
  const n = pts.length / 6;
  if (pin.fromMs < 0 || n === 0 || ms < pin.fromMs) return { x: pin.x0, z: pin.z0, ux: 0, uz: 1, reach: 0, pit: false };
  const f = (ms - pin.fromMs) / SAMPLE_MS;
  const a = Math.min(n - 1, Math.max(0, Math.floor(f)));
  const b = Math.min(n - 1, a + 1);
  const u = Math.min(1, Math.max(0, f - a));
  const at = (j) => pts[a * 6 + j] + (pts[b * 6 + j] - pts[a * 6 + j]) * u;
  return { x: at(0), z: at(1), ux: at(2), uz: at(3), reach: at(4), pit: pts[a * 6 + 5] === 1 };
}

export const PIN_SAMPLE_MS = SAMPLE_MS;

/* ---- the game ---- */

export const bowling = {
  id: "bowling",

  // Two players, one a person and one the bot or another person, both
  // with the match's ball; or, on a party's lane, one to ten players each
  // with their own ball (settings.players, from js/sim.js).
  setup(settings) {
    const count = { short: 3, standard: 5, long: 10 }[settings.length];
    const n = settings.players?.length ?? 2;
    const up = settings.bumpers === true;
    return {
      count,
      // Each player's gutter guide. By rules 4 the bot bowls without one
      // and a party's players choose their own; before, one for both.
      guide: settings.players
        ? settings.players.map((p) => p.bumpers === true)
        : [up, settings.rules >= 4 && settings.mode === "bot" ? false : up],
      frames: Array.from({ length: n }, () => []),
      player: 0,
      frame: Array(n).fill(0),
      rack: freshRack(),
      done: false,
      tune: Array.from({ length: n }, (_, p) => TUNING[settings.players?.[p]?.level ?? settings.difficulty]),
    };
  },

  nextTurn(g) {
    if (g.done) return null;
    const p = g.player;
    const k = g.frame[p];
    const f = g.frames[p][k] ?? [];
    const ball = f.length;
    return {
      player: p,
      round: k,
      frame: k,
      ball,
      sameGo: false,
      last: k === g.count - 1,
      pins: g.rack.map((q) => ({ ...q })),
      label: `Frame ${k + 1}${k === g.count - 1 && g.count === 10 ? " (tenth)" : ""}, ball ${ball + 1}`,
    };
  },

  conditions(g, desc, ctx) {
    const p = desc.player;
    const t = g.tune[p];
    // Indoors: still air on every ball.
    const wind = ctx.windFor(ctx.seedNum, ctx.i, 0, 0);
    const mine = credited(g.frames[p], g.count);
    const lastFrame = desc.frame === g.count - 1;
    const spareTry = desc.ball > 0 && desc.pins.length <= 3 ? 0.25 : 0;
    let close;
    let decisive;
    if (g.frames.length > 1) {
      // Against the best of the others on the lane.
      let theirs = -Infinity;
      g.frames.forEach((list, q) => {
        if (q !== p) theirs = Math.max(theirs, credited(list, g.count));
      });
      close = Math.max(0, 1 - Math.abs(mine - theirs) / 40);
      decisive = lastFrame ? (Math.abs(mine - theirs) <= 30 ? 1 : 0.3) : spareTry;
    } else {
      // Alone on a lane: the other lanes are out of sight of the sim.
      close = 0.5;
      decisive = lastFrame ? 0.6 : spareTry;
    }
    const pressure = ctx.pressureOf({
      progress: desc.frame / Math.max(1, g.count - 1),
      close,
      decisive,
      clock: ctx.settings.clock,
    });
    const base = ctx.base("bowling", wind, pressure);
    return {
      ...base,
      lb: t.lb,
      mass: t.mass,
      vMax: t.vMax,
      sway: t.sway * base.nerves,
      err: t.err * base.nerves,
      bumpers: g.guide[p],
    };
  },

  inputOf(desc, humans) {
    return humans[desc.player] ? "shot" : null;
  },

  cleanShot(kind, s) {
    if (kind !== "shot" || !Array.isArray(s) || s.length !== 6 || !s.every(int)) return null;
    const [press, release, x, angle, power, hook] = s;
    if (press < 0 || release < press || release > MAX_AIM_MS) return null;
    if (Math.abs(x) > MAX_X * 1000 || Math.abs(angle) > 600 || power < 0 || power > 1000 || Math.abs(hook) > 1000) return null;
    return [press, release, x, angle, power, hook];
  },

  releaseMs: (kind, s) => s[1],

  // Out of time: let go where the hands are, or a soft straight one.
  timeout(kind, live, clockMs) {
    if (live?.pulling) return [Math.min(live.press, clockMs), clockMs, Math.round(live.x ?? 0), Math.round(live.angle ?? 0), Math.max(150, Math.round(live.power ?? 300)), Math.round(live.hook ?? 0)];
    return [Math.max(0, clockMs - 400), clockMs, 0, 0, 300, 0];
  },

  // The aim with the hand's sway, at `ms` into the aim, held since
  // `press`: the angle wanders more the heavier the ball and the longer it
  // is held. Radians.
  sway(cond, ctx, press, ms) {
    const hold = press >= 0 ? ms - press : 0;
    const s = ctx.sway(ctx.seedNum, ctx.i, ms, cond.sway * fatigue(hold), cond.bpm);
    return { angle: s.x, speed: s.y * 6 };
  },

  // What the hands meant as the ball leaves them: position, angle, speed
  // and hook, before the sway and the release's own error.
  intent(cond, s) {
    return {
      x: s[2] / 1000,
      angle: ((s[3] / 100) * PI) / 180,
      speed: V_MIN + ((cond.vMax - V_MIN) * s[4]) / 1000,
      hook: s[5] / 1000,
    };
  },

  botShot(g, turn, ctx) {
    const cond = turn.cond;
    const t = g.tune[turn.player];
    const standing = turn.pins;
    const full = standing.length === 10;
    const speedPick = t.botSpeed + 0.5 * (unit(ctx.seedNum, ctx.i, SALT.botAim, 9) - 0.5);
    let x0;
    let hook;
    let target;
    if (full) {
      // The 1-3 pocket, curling in from the right.
      x0 = 0.24 + 0.06 * unit(ctx.seedNum, ctx.i, SALT.botAim, 8);
      hook = -(0.45 + 0.3 * unit(ctx.seedNum, ctx.i, SALT.botAim, 7));
      target = 0.062;
    } else {
      // A spare: at the front pin, leaning towards the rest of them, and
      // straighter.
      let front = standing[0];
      for (const p of standing) if (p.z < front.z - 0.01) front = p;
      const cx = standing.reduce((s, p) => s + p.x, 0) / standing.length;
      target = front.x + (cx - front.x) * 0.35;
      // Cross the lane at it: from the other side for a corner pin.
      x0 = target > 0.15 ? -0.2 : target < -0.15 ? 0.2 : 0.12;
      hook = target > 0.15 ? 0.15 : -0.2;
    }
    const speed = Math.min(t.vMax, speedPick);
    // Find the angle that rolls it to the target, as a bowler learns a
    // line: aim, see where it went, aim off by that.
    let angle = 0;
    for (let k = 0; k < 6; k++) {
      const at = crossing(x0, angle, speed, hook, standing.length ? Math.max(HEAD_Z, Math.min(...standing.map((p) => p.z))) : HEAD_Z);
      angle -= (at - target) / 18;
      if (angle > 0.1) angle = 0.1;
      if (angle < -0.1) angle = -0.1;
    }
    angle += gauss(ctx.seedNum, ctx.i, SALT.botAim, 0) * t.botSd * cond.nerves;
    const press = 300 + Math.floor(500 * unit(ctx.seedNum, ctx.i, SALT.botTime, 0));
    const release = press + 500 + Math.floor(900 * unit(ctx.seedNum, ctx.i, SALT.botTime, 1));
    const deg = Math.max(-600, Math.min(600, Math.round((angle * 18000) / PI)));
    const power = Math.max(0, Math.min(1000, Math.round(((speed - V_MIN) / (cond.vMax - V_MIN)) * 1000)));
    return [press, release, Math.round(x0 * 1000), deg, power, Math.round(hook * 1000)];
  },

  resolve(g, turn, shot, ctx) {
    const cond = turn.cond;
    const aim = this.intent(cond, shot);
    // A person sees the ball sway in the hand and times the swing to it;
    // the bot's own spread stands in for most of it.
    const steady = turn.input ? 1 : 0.35;
    const sw = this.sway(cond, ctx, shot[0], shot[1]);
    sw.angle *= steady;
    const ea = gauss(ctx.seedNum, ctx.i, SALT.release, 0) * cond.err * steady;
    const es = gauss(ctx.seedNum, ctx.i, SALT.release, 1) * 0.12 * cond.nerves * steady;
    const eh = gauss(ctx.seedNum, ctx.i, SALT.release, 2) * 0.06 * cond.nerves * steady;
    const thrown = {
      x: aim.x,
      angle: aim.angle + sw.angle + ea,
      speed: Math.max(V_MIN * 0.8, aim.speed + sw.speed * 0.4 + es),
      hook: Math.max(-1, Math.min(1, aim.hook + eh)),
    };
    const r = roll(turn.pins, thrown, { mass: cond.mass, bumpers: cond.bumpers, seedNum: ctx.seedNum, i: ctx.i });
    const standing = r.after.filter((p) => p.up);
    const down = turn.pins.length - standing.length;
    const p = turn.player;
    const frames = g.frames[p].map((f) => [...f]);
    const k = turn.frame;
    frames[k] = [...(frames[k] ?? []), down];
    const before = credited(g.frames[p], g.count);
    const after = credited(frames, g.count);
    const f = frames[k];
    const fresh = turn.pins.length === 10;
    const strike = fresh && down === 10;
    const spare = !fresh && standing.length === 0;
    const raw = Array(g.frames.length).fill(0);
    // Ten a pin, eight with the gutter guide up.
    raw[p] = (after - before) * (g.guide[p] ? 8 : 10);
    const gutter = r.gutterAt >= 0;
    let label;
    if (strike) label = "Strike";
    else if (spare) label = "Spare";
    else if (gutter && down === 0) label = "Gutter ball";
    else if (down === 0) label = "Missed them all";
    else label = `${down} pin${down === 1 ? "" : "s"}`;
    const split = fresh && !strike && isSplit(standing);
    if (split) label += ", a split";
    // The pinsetter's cycle after the ball, unless the match is over.
    return {
      releaseMs: shot[1],
      flightMs: Math.max(r.endMs, 900),
      settleMs: 3400,
      thrown,
      ...r,
      down,
      standing,
      strike,
      spare,
      split,
      gutter,
      frame: f,
      raw,
      label,
    };
  },

  apply(g, turn, r) {
    const p = turn.player;
    const k = turn.frame;
    g.frames[p][k] = [...(g.frames[p][k] ?? []), r.down];
    const f = g.frames[p][k];
    const last = k === g.count - 1;
    let over;
    let fresh;
    if (!last) {
      over = f[0] === 10 || f.length === 2;
      fresh = over;
    } else {
      const bonus = f[0] === 10 || (f.length >= 2 && f[0] + f[1] === 10);
      over = f.length === 3 || (f.length === 2 && !bonus);
      // A fresh rack after a strike, or after a spare, in the last frame.
      fresh = over || r.standing.length === 0;
    }
    if (over) {
      g.frame[p] += 1;
      g.player = (p + 1) % g.frames.length;
      if (g.frame.every((k) => k >= g.count)) g.done = true;
      g.rack = freshRack();
    } else g.rack = fresh ? freshRack() : r.standing.map((q) => ({ n: q.n, x: q.x, z: q.z }));
  },

  board(g) {
    return {
      scores: g.frames.map((list) => credited(list, g.count)),
      frames: g.frames.map((list) => list.map((f) => [...f])),
      totals: g.frames.map((list) => frameScores(list, g.count)),
      count: g.count,
    };
  },

  // The highest score wins; a tie at the top is a draw.
  outcome(g) {
    const scores = g.frames.map((list) => credited(list, g.count));
    const best = Math.max(...scores);
    const top = scores.filter((v) => v === best).length;
    return { winner: top === 1 ? scores.indexOf(best) : null };
  },
};

// A split: the head pin down and two or more pins left with a gap
// between them, none in front of the gap.
function isSplit(standing) {
  if (standing.length < 2 || standing.some((p) => p.n === 1)) return false;
  const xs = standing.map((p) => p.x).sort((a, b) => a - b);
  for (let k = 1; k < xs.length; k++) if (xs[k] - xs[k - 1] > PIN_SPACING * 0.9) return true;
  return false;
}

// For the scene: the wobble of a pin that was knocked but stayed up is in
// its path; the turn's spin of a fallen pin is `spin`. cos is exported
// for the scene's convenience.
export { cos, sin };

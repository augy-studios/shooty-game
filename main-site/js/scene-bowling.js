// The bowling alley: a regulation ten-pin lane, lit from the ceiling the
// way a real house is, in a hall of thirteen of them, a masking unit over
// each pin deck, and a pinsetter that sweeps the deadwood into the pit and
// puts the pins back after every ball. A party's lanes (up to ten, all
// bowling at once) take the middle of the hall, each with its own ball,
// pins, pinsetter, gutter rails and monitor; the camera is over the one on
// show and glides to another when it changes, and the others are drawn live
// into small tiles for the game's HUD (see beforeRender). Any other match is
// on the middle lane, as it always was; the lanes at the ends stand idle. Everything is indoors: no sun, no
// sky, only the alley's own lights (ceiling panels, a bright light over
// the deck, the glow of the scoring monitor). In dark mode it is cosmic
// bowling: house lights down, a blacklight purple wash, neon on every edge
// and the pins fluorescing.
//
// It is meant to look real. Everything is physically shaded: the lane is
// lacquered maple and pine (39 boards, arrows, dots, spots, the foul line)
// under a clear coat that mirrors the ceiling's light panels; the pins are
// lathed to the USBC profile (15 in tall, 4.766 in at the belly) with the
// two red neck stripes; the ball is a swirled reactive resin with its
// three holes, and rolls on the lane by exactly the distance it travels.
//
// Game coordinates are the sim's (metres, z down the lane from the foul
// line, x to the bowler's right); things are placed through v3(), which
// flips x for three.js. Everything drawn is a pure function of the game
// clock and the turn's own times, so a replay can scrub back and forth: the
// pins are told by the sim's paths (pinAt), the ball by its recorded path,
// the camera by a spring that follows the ball, worked out once per throw
// and read back by time.
//
// The turn's story: the bowler stands at the approach and aims (the ball
// waits in hand at the bottom of the screen), lets go, and the camera
// chases the ball down the lane and settles into a view of the pin deck
// from a few metres in front. After it lands the pinsetter cycles for 3400
// ms: the sweep drops in front of the pins, the table lifts the ones left
// standing, the sweep rakes the deadwood into the pit, the table sets them
// down again (or a fresh rack), and the sweep goes back up. The ball comes
// back up the return and rolls onto its rack. The next turn's intro glides
// the camera back to the bowler.

import { THREE, v3, canvasTexture, project, stageSize, smooth, shadowsOn, isHigh } from "./scene.js";
import { pathAt } from "./physics.js";
import {
  LANE_HALF, GUTTER_W, GUTTER_X, KICKBACK_X, HEAD_Z, PIT_Z, OIL_Z, BALL_R, PIN_R, PIN_H,
  RELEASE_Z, MAX_X, BUMPER_X, BUMPER_Z, SPOTS, pinAt, PIN_SAMPLE_MS, marks, bowling,
} from "./sim-bowling.js";

// A player's colour, by their place on the lane: the first two are the red
// and blue of a pair, and a lane can hold up to ten. It is their ball, their
// row on the monitor and the dot where the aim starts.
const PLAYER = [0xe2464f, 0x1f8fd6, 0x8e5bd9, 0xe0b82a, 0x1fb5b0, 0xd9558f, 0x7bbf3a, 0x6c7a89, 0xc5683a, 0x4a5fd1];
const PLAYER_CSS = PLAYER.map((c) => `#${c.toString(16).padStart(6, "0")}`);
const HOUSE = [0x2f9a72, 0xe58a2b];
const FONT = 'Jua, "Segoe UI", Arial, sans-serif';

const TAU = Math.PI * 2;
const IN = 0.0254;
// Lane centre to lane centre. The hall has thirteen lanes; a match's lanes
// (up to ten) take the middle of them and the rest stand idle at the ends.
const PITCH = 2.224;
const SLOTS = 13;
const MID = 6;
const MAX_LIVE = 10;
const LANES = Array.from({ length: SLOTS }, (_, k) => k - MID);
// Where a hall lane's middle is, in game x.
const laneX = (slot) => (slot - MID) * PITCH;
// Where the approach starts, the wall behind the seats, the ceiling, and
// the side walls of the hall.
const FLOOR_Z = -4.6;
const BACK_Z = -9.8;
const CEIL = 3.9;
const OUTER = (SLOTS / 2) * PITCH;
const WALL_X = OUTER + 0.9;
// The masking unit's front face and the underside of it over the deck.
const HOOD_Z = HEAD_Z - 0.9;
const HOOD_Y = 1.62;
const END_Z = PIT_Z + 1.5;
const GUTTER_DEPTH = 0.07;
const PIN_REACH = PIN_H * 0.86;
const PIN_BASE_R = 1.0155 * IN;
// The pinsetter's cycle after the ball lands.
const SETTLE_MS = 3400;
const SWEEP_UP = 2.05;
const SWEEP_Y = 0.15;
const SWEEP_Z0 = HEAD_Z - 0.35;
const SWEEP_Z1 = PIT_Z + 0.1;
const TABLE_UP = 2.3;
const GRIP_Y = 0.5;
const HOLD = 0.46;
// The ball return: where it stands, and when the ball comes back to it.
const RETURN_X = -(LANE_HALF + GUTTER_W + 0.35);
const RETURN_BACK = 2600;
const RETURN_DONE = 3000;
const RACK_Y = 0.78;
const RACK_REST = [-3.93, -3.71, -3.49];
const CAM_STEP = 1000 / 60;
// Easing the camera from one lane to the next, ms.
const VIEW_MS = 400;
// The mini views of the other lanes: how often each may be redrawn, ms (on
// Low a few times a second, plenty to follow a ball and easy on the
// device), how many go in one frame, and how much bigger than its tile it
// is drawn (and shrunk back, which smooths it).
const MINI_EVERY = { high: 70, low: 350 };
const MINI_PER_FRAME = { high: 2, low: 1 };
const MINI_SCALE = { high: 1.5, low: 1 };
// What a mini's camera keeps in view: half a height and half a width, metres.
const MINI_HALF_H = 1.0;
const MINI_HALF_W = 1.5;

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, u) => a + (b - a) * u;
// A little overshoot, for the rails rising out of the gutters.
const back = (u) => {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const c = 1.1;
  return 1 + (c + 1) * (u - 1) ** 3 + c * (u - 1) ** 2;
};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The height of the lane's surface at |x|: flat on the lane, a shallow arc
// in the gutter.
const GUT_HW = GUTTER_W / 2;
const GUT_R = (GUT_HW * GUT_HW + GUTTER_DEPTH * GUTTER_DEPTH) / (2 * GUTTER_DEPTH);
function surfaceY(ax) {
  const d = ax - GUTTER_X;
  if (d <= -GUT_HW || d >= GUT_HW) return 0;
  return GUT_R - GUTTER_DEPTH - Math.sqrt(GUT_R * GUT_R - d * d);
}

/* ---- textures ---- */

function tex(w, h, draw, { wrap = true, aniso = 8 } = {}) {
  const t = canvasTexture(w, h, draw);
  if (wrap) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = aniso;
  return t;
}

// Thirty-nine boards across, running along the lane (the canvas's
// vertical): each its own shade, with grain, butt joints and a seam. One
// tile is 4 m long and repeats down the lane.
function woodTexture(tone, seed) {
  const BW = 16;
  const H = 1024;
  return tex(BW * 39, H, (g, W) => {
    const r = rng(seed);
    for (let b = 0; b < 39; b++) {
      const k = 1 + (r() - 0.5) * 0.17;
      g.fillStyle = `rgb(${Math.min(255, tone[0] * k) | 0},${Math.min(255, tone[1] * k) | 0},${Math.min(255, tone[2] * k) | 0})`;
      g.fillRect(b * BW, 0, BW, H);
      g.save();
      g.beginPath();
      g.rect(b * BW, 0, BW, H);
      g.clip();
      for (let n = 0; n < 30; n++) {
        const x0 = b * BW + r() * BW;
        const amp = 0.4 + r() * 2.2;
        const per = 1 + Math.floor(r() * 3);
        const ph = r() * TAU;
        g.strokeStyle = r() < 0.72 ? `rgba(78,42,12,${0.03 + r() * 0.1})` : `rgba(255,236,196,${0.03 + r() * 0.08})`;
        g.lineWidth = 0.5 + r() * 1.5;
        g.beginPath();
        for (let y = 0; y <= H; y += 16) {
          const x = x0 + Math.sin((y / H) * TAU * per + ph) * amp;
          if (y) g.lineTo(x, y);
          else g.moveTo(x, y);
        }
        g.stroke();
      }
      // The butt joints where one plank ends and the next begins.
      for (let n = 0; n < 2; n++) {
        const y = r() * H;
        g.fillStyle = "rgba(40,20,6,0.42)";
        g.fillRect(b * BW, y, BW, 1.2);
        g.fillStyle = "rgba(255,240,205,0.12)";
        g.fillRect(b * BW, y + 1.2, BW, 1);
      }
      g.restore();
    }
    // The seams between the boards.
    for (let b = 0; b <= 39; b++) {
      g.fillStyle = "rgba(34,17,5,0.62)";
      g.fillRect(b * BW - 0.6, 0, 1.2, H);
      g.fillStyle = "rgba(255,238,205,0.14)";
      g.fillRect(b * BW + 0.7, 0, 1, H);
    }
    // Flecks of dust and scuffs.
    for (let n = 0; n < 2600; n++) {
      g.fillStyle = r() < 0.5 ? "rgba(30,15,4,0.07)" : "rgba(255,245,225,0.06)";
      g.fillRect(r() * W, r() * H, 1 + r() * 2, 1 + r() * 5);
    }
  });
}

// A bowling pin's skin: white with its two red neck stripes and a small
// red mark on the crown. v runs up the pin by height, 15 in to a canvas.
function pinTexture() {
  return tex(128, 1024, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, w, 0);
    grd.addColorStop(0, "#f7f4ee");
    grd.addColorStop(0.5, "#fffdf8");
    grd.addColorStop(1, "#f7f4ee");
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
    const y = (inch) => (1 - inch / 15) * h;
    g.fillStyle = "#c61f2b";
    for (const [a, b] of [[9.95, 10.5], [11.0, 11.55]]) g.fillRect(0, y(b), w, y(a) - y(b));
    g.fillRect(0, 0, w, y(14.62));
    // A small mark on the belly.
    g.fillStyle = "rgba(198,31,43,0.8)";
    g.beginPath();
    g.ellipse(w / 2, y(6.4), 9, 22, 0, 0, TAU);
    g.fill();
  });
}

// A ball's swirls, as an equirectangle, with the three holes painted in a
// line across the middle (the 3D discs go over the top).
const HOLES = [
  { u: 512 - 56, v: 256 - 25, r: 15 },
  { u: 512 - 56, v: 256 + 25, r: 15 },
  { u: 512 + 96, v: 256, r: 17 },
];
function ballTexture(hex, seed, size = 1) {
  const base = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl);
  return tex(1024 * size, 512 * size, (g) => {
    // Drawn on a 1024 by 512 page whatever its size, so the holes land.
    const w = 1024;
    const h = 512;
    g.scale(size, size);
    const r = rng(seed);
    g.fillStyle = `hsl(${hsl.h * 360},${Math.round(hsl.s * 80)}%,${Math.round(hsl.l * 55)}%)`;
    g.fillRect(0, 0, w, h);
    for (let n = 0; n < 34; n++) {
      const cx = r() * w;
      const cy = r() * h;
      const rad = 40 + r() * 190;
      const a0 = r() * TAU;
      const len = 1.4 + r() * 3.2;
      const hue = (hsl.h * 360 + (r() - 0.5) * 70 + 360) % 360;
      const light = 30 + r() * 48;
      g.strokeStyle = `hsla(${hue},${60 + r() * 35}%,${light}%,${0.22 + r() * 0.38})`;
      g.shadowColor = g.strokeStyle;
      g.shadowBlur = 16;
      g.lineWidth = 12 + r() * 62;
      g.lineCap = "round";
      for (const dx of [-w, 0, w]) {
        g.beginPath();
        g.arc(cx + dx, cy, rad, a0, a0 + len);
        g.stroke();
      }
    }
    g.shadowBlur = 0;
    // Flecks of pearl.
    for (let n = 0; n < 700; n++) {
      g.fillStyle = `rgba(255,255,255,${0.04 + r() * 0.18})`;
      g.fillRect(r() * w, r() * h, 1.5, 1.5);
    }
    for (const hole of HOLES) {
      const grad = g.createRadialGradient(hole.u, hole.v, hole.r * 0.6, hole.u, hole.v, hole.r * 1.5);
      grad.addColorStop(0, "rgba(0,0,0,0.85)");
      grad.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = grad;
      g.beginPath();
      g.arc(hole.u, hole.v, hole.r * 1.5, 0, TAU);
      g.fill();
    }
  });
}

// The masking unit's printed graphic, in the style of a 1980s house.
function maskTexture() {
  return tex(1024, 1024, (g, w, h) => {
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#150a3a");
    sky.addColorStop(0.55, "#3b1a6e");
    sky.addColorStop(1, "#1b0d3d");
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    // A sunburst.
    g.save();
    g.translate(w / 2, h * 0.5);
    for (let n = 0; n < 24; n++) {
      g.rotate(TAU / 24);
      g.fillStyle = n % 2 ? "rgba(255,120,200,0.07)" : "rgba(80,220,255,0.06)";
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(w, -50);
      g.lineTo(w, 50);
      g.closePath();
      g.fill();
    }
    g.restore();
    g.fillStyle = "#ff4fa3";
    g.beginPath();
    g.arc(w / 2, h * 0.5, 190, 0, TAU);
    g.fill();
    const sun = g.createLinearGradient(0, h * 0.5 - 190, 0, h * 0.5 + 190);
    sun.addColorStop(0, "#ffd45a");
    sun.addColorStop(1, "#ff4fa3");
    g.fillStyle = sun;
    g.beginPath();
    g.arc(w / 2, h * 0.5, 190, 0, TAU);
    g.fill();
    g.fillStyle = "#3b1a6e";
    for (let n = 0; n < 6; n++) g.fillRect(w / 2 - 200, h * 0.5 + 20 + n * 28, 400, 5 + n * 2);
    // Pins and a ball.
    const pin = (x, s) => {
      g.save();
      g.translate(x, h * 0.72);
      g.scale(s, s);
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.ellipse(0, 0, 36, 56, 0, 0, TAU);
      g.fill();
      g.beginPath();
      g.ellipse(0, -66, 20, 24, 0, 0, TAU);
      g.fill();
      g.fillRect(-12, -52, 24, 30);
      g.fillStyle = "#ff3d4f";
      g.fillRect(-14, -54, 28, 7);
      g.fillRect(-14, -42, 28, 7);
      g.restore();
    };
    pin(w * 0.2, 1.2);
    pin(w * 0.8, 1.2);
    pin(w * 0.12, 0.9);
    pin(w * 0.88, 0.9);
    g.fillStyle = "#101026";
    g.beginPath();
    g.arc(w * 0.5, h * 0.76, 62, 0, TAU);
    g.fill();
    g.fillStyle = "#6a3cff";
    g.beginPath();
    g.arc(w * 0.5 - 14, h * 0.76 - 14, 26, 0, TAU);
    g.fill();
    // The name.
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `italic bold 180px ${FONT}`;
    g.lineJoin = "round";
    g.shadowColor = "#22d6ff";
    g.shadowBlur = 36;
    g.lineWidth = 16;
    g.strokeStyle = "#22d6ff";
    g.strokeText("uwuShooty", w / 2, h * 0.17);
    g.shadowBlur = 0;
    g.fillStyle = "#ffffff";
    g.fillText("uwuShooty", w / 2, h * 0.17);
    g.font = `bold 120px ${FONT}`;
    g.fillStyle = "#ffe14d";
    g.shadowColor = "#ff8a00";
    g.shadowBlur = 24;
    g.fillText("L A N E S", w / 2, h * 0.31);
    g.shadowBlur = 0;
    // The stripes.
    const stripes = ["#22d6ff", "#ff4fa3", "#ffb02e"];
    stripes.forEach((c, k) => {
      g.fillStyle = c;
      g.fillRect(0, h * 0.9 + k * 24, w, 14);
    });
    g.fillStyle = "#08051a";
    g.fillRect(0, 0, w, 10);
  });
}

function carpetTexture() {
  return tex(256, 256, (g, w, h) => {
    const r = rng(77);
    g.fillStyle = "#1c1636";
    g.fillRect(0, 0, w, h);
    const cols = ["#ff4fa3", "#22d6ff", "#ffb02e", "#7a5cff", "#35e0a0"];
    for (let n = 0; n < 46; n++) {
      g.save();
      g.translate(r() * w, r() * h);
      g.rotate(r() * TAU);
      g.fillStyle = cols[Math.floor(r() * cols.length)];
      g.globalAlpha = 0.55;
      if (r() < 0.5) {
        g.beginPath();
        g.moveTo(0, -9);
        g.lineTo(8, 7);
        g.lineTo(-8, 7);
        g.closePath();
        g.fill();
      } else g.fillRect(-2, -10, 4, 20);
      g.restore();
    }
    g.globalAlpha = 1;
    for (let n = 0; n < 1800; n++) {
      g.fillStyle = `rgba(0,0,0,${r() * 0.18})`;
      g.fillRect(r() * w, r() * h, 1, 1);
    }
  });
}

function ceilingTexture() {
  return tex(256, 256, (g, w, h) => {
    const r = rng(5);
    g.fillStyle = "#dcdfe4";
    g.fillRect(0, 0, w, h);
    for (let n = 0; n < 2500; n++) {
      g.fillStyle = `rgba(90,96,110,${r() * 0.08})`;
      g.fillRect(r() * w, r() * h, 2, 1);
    }
    g.fillStyle = "rgba(40,45,60,0.5)";
    g.fillRect(0, 0, w, 3);
    g.fillRect(0, 0, 3, h);
  });
}

function curtainTexture() {
  return tex(128, 8, (g, w, h) => {
    for (let n = 0; n < 16; n++) {
      g.fillStyle = n % 2 ? "#070707" : "#121214";
      g.fillRect((n * w) / 16, 0, w / 16, h);
    }
  });
}

function railTexture(css) {
  return tex(8, 64, (g, w, h) => {
    g.fillStyle = "#f4f4f6";
    g.fillRect(0, 0, w, h);
    g.fillStyle = css;
    g.fillRect(0, h / 2, w, h / 2);
  });
}

function blobTexture() {
  return canvasTexture(64, 64, (g, w) => {
    const grad = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    grad.addColorStop(0, "rgba(0,0,0,0.75)");
    grad.addColorStop(0.55, "rgba(0,0,0,0.3)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, w);
  });
}

// What an unused lane's monitor shows.
function idleScreen() {
  return canvasTexture(512, 288, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, w, h);
    grd.addColorStop(0, "#2a1166");
    grd.addColorStop(1, "#0e3a66");
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#ffffff";
    g.font = `bold 62px ${FONT}`;
    g.fillText("uwuShooty", w / 2, h * 0.38);
    g.fillStyle = "#ffe14d";
    g.font = `bold 40px ${FONT}`;
    g.fillText("OPEN LANE", w / 2, h * 0.64);
  });
}

/* ---- the scoreboard ---- */

// One lane's monitor: a row for each player on it (two at a pair's lane, up
// to ten when everybody shares one), the frames across.
function drawBoard(g, w, h, board, count, cur, label = "", names = null) {
  const grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, "#0b1233");
  grd.addColorStop(1, "#1d0f40");
  g.fillStyle = grd;
  g.fillRect(0, 0, w, h);
  g.textBaseline = "middle";
  g.textAlign = "left";
  g.fillStyle = "#ffffff";
  g.font = `bold 40px ${FONT}`;
  g.fillText(label ? `uwuShooty  ${label}` : "uwuShooty LANES", 30, 40);
  g.textAlign = "right";
  g.fillStyle = "#ffe14d";
  g.font = `bold 34px ${FONT}`;
  g.fillText(cur ? `FRAME ${cur.frame + 1}` : "READY", w - 30, 40);
  const n = board.scores.length;
  const x0 = 24;
  const y0 = 82;
  const nameW = 120;
  const cell = (w - x0 * 2 - nameW) / (count + 0.6);
  const rowH = (h - y0 - 22) / n;
  for (let p = 0; p < n; p++) {
    const y = y0 + p * rowH;
    const active = cur && cur.player === p;
    g.fillStyle = PLAYER_CSS[p % PLAYER_CSS.length];
    g.globalAlpha = active ? 1 : 0.7;
    g.fillRect(x0, y + 3, nameW - 8, rowH - 6);
    g.globalAlpha = 1;
    g.fillStyle = "#ffffff";
    g.textAlign = "center";
    g.font = `bold ${Math.round(Math.min(40, rowH * 0.34))}px ${FONT}`;
    const name = names?.[p] ? String(names[p]).slice(0, rowH > 90 ? 7 : 9) : `P${p + 1}`;
    g.fillText(name, x0 + (nameW - 8) / 2, y + rowH * 0.32);
    g.font = `bold ${Math.round(Math.min(54, rowH * 0.42))}px ${FONT}`;
    g.fillText(String(board.scores[p]), x0 + (nameW - 8) / 2, y + rowH * 0.7);
    for (let k = 0; k < count; k++) {
      const last = k === count - 1;
      const cw = last ? cell * 1.6 : cell;
      const cx = x0 + nameW + k * cell;
      const hot = active && cur.frame === k;
      g.fillStyle = hot ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.06)";
      g.fillRect(cx + 2, y + 3, cw - 4, rowH - 6);
      g.strokeStyle = hot ? PLAYER_CSS[p % PLAYER_CSS.length] : "#3c4585";
      g.lineWidth = hot ? 5 : 2;
      g.strokeRect(cx + 2, y + 3, cw - 4, rowH - 6);
      const f = board.frames[p][k] ?? [];
      const mk = marks(f, last);
      const nb = last ? 3 : 2;
      const bw = Math.min(46, cw / (nb + 0.6), rowH * 0.42);
      g.font = `bold ${Math.round(bw * 0.78)}px ${FONT}`;
      for (let j = 0; j < nb; j++) {
        const bx = cx + cw - 6 - (nb - j) * bw;
        g.strokeStyle = "#5a63b0";
        g.lineWidth = 2;
        g.strokeRect(bx, y + 7, bw, bw);
        if (mk[j]) {
          g.fillStyle = mk[j] === "X" || mk[j] === "/" ? "#ffe14d" : "#ffffff";
          g.fillText(mk[j], bx + bw / 2, y + 7 + bw * 0.54);
        }
      }
      const total = board.totals[p][k];
      if (total !== undefined) {
        g.fillStyle = "#ffffff";
        g.font = `bold ${Math.round(Math.min(cw * 0.46, 58, rowH * 0.4))}px ${FONT}`;
        g.fillText(String(total), cx + cw / 2, y + rowH * 0.76);
      }
    }
  }
}

/* ---- geometry ---- */

// A flat strip of the floor, its texture running the way the boards do.
function flat(w, z0, z1, y, tile) {
  const g = new THREE.PlaneGeometry(w, z1 - z0);
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, (z0 + z1) / 2);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, (uv.getY(i) * (z1 - z0)) / tile);
  return g;
}

function boxGeo(w, h, l, x, y, z) {
  const g = new THREE.BoxGeometry(w, h, l);
  g.translate(x, y, z);
  return g;
}

// A merged lump of shapes: arrows, dots, spots, the pinsetter's trim. With
// `colours` (one per shape) each vertex carries its shape's colour.
function mergeGeos(list, colours = null) {
  const pos = [];
  const nor = [];
  const col = [];
  const c = new THREE.Color();
  list.forEach((g, k) => {
    const n = g.index ? g.toNonIndexed() : g;
    pos.push(...n.attributes.position.array);
    nor.push(...n.attributes.normal.array);
    if (colours) {
      c.set(colours[k]);
      for (let i = 0; i < n.attributes.position.count; i++) col.push(c.r, c.g, c.b);
    }
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  if (colours) out.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  return out;
}

function laneMarks() {
  const list = [];
  const Y = 0.0014;
  const board = LANE_HALF / 19.5;
  const bx = (b) => -(b - 20) * board;
  const disc = (x, z, r) => {
    const g = new THREE.CircleGeometry(r, 18);
    g.rotateX(-Math.PI / 2);
    g.translate(-x, Y, z);
    list.push(g);
  };
  // The arrows, pointing at the pins, tips in a V at about 15 ft.
  for (const b of [5, 10, 15, 20, 25, 30, 35]) {
    const tip = 4.88 - Math.abs(b - 20) * 0.063 - (Math.abs(b - 20) > 10 ? 0.06 : 0);
    const s = new THREE.Shape();
    s.moveTo(0, tip);
    s.lineTo(0.034, tip - 0.2);
    s.lineTo(-0.034, tip - 0.2);
    s.closePath();
    const g = new THREE.ShapeGeometry(s);
    // Shape's y runs along the lane: lay it flat so y becomes z.
    g.rotateX(-Math.PI / 2);
    g.scale(1, 1, -1);
    g.translate(-bx(b), Y, 0);
    for (let i = 0; i < g.index.count; i += 3) {
      const t = g.index.array[i + 1];
      g.index.array[i + 1] = g.index.array[i + 2];
      g.index.array[i + 2] = t;
    }
    g.computeVertexNormals();
    list.push(g);
  }
  for (const b of [5, 10, 15, 20, 25, 30, 35]) disc(bx(b), 2.134, 0.0095);
  for (const s of SPOTS) disc(s.x, s.z, 0.026);
  return mergeGeos(list);
}

// The USBC pin's profile, lathed, with its texture running up by height.
function pinGeometry(radial, samples = 90) {
  const raw = [
    [0, 2.031], [0.75, 2.828], [2.25, 3.906], [3.375, 4.51], [4.5, 4.766], [5.875, 4.52], [7.25, 3.705],
    [8.625, 2.67], [9.375, 2.261], [10, 1.797], [10.875, 1.9], [11.75, 2.2], [12.5, 2.473], [13.5, 2.547],
  ];
  const curve = new THREE.CatmullRomCurve3(raw.map(([h, d]) => new THREE.Vector3((d / 2) * IN, h * IN, 0)), false, "centripetal");
  const pts = [new THREE.Vector2(0, 0), new THREE.Vector2(PIN_BASE_R * 0.9, 0)];
  for (const p of curve.getPoints(samples)) pts.push(new THREE.Vector2(p.x, p.y));
  // The crown: an ellipse from the head's widest to the tip.
  const rHead = (2.547 / 2) * IN;
  for (let k = 1; k <= 14; k++) {
    const a = (k / 14) * (Math.PI / 2);
    pts.push(new THREE.Vector2(rHead * Math.cos(a), 13.5 * IN + 1.5 * IN * Math.sin(a)));
  }
  pts[pts.length - 1].x = 0;
  const geo = new THREE.LatheGeometry(pts, radial);
  const uv = geo.attributes.uv;
  const pos = geo.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setY(i, pos.getY(i) / PIN_H);
  return { geo, pts };
}

// How far a tipping pin must be lifted, by tilt from upright, so no part of
// it is ever below the deck: it pivots on its base edge, then rolls onto
// its belly.
const LIFT_N = 64;
function liftTable(pts) {
  const out = new Float32Array(LIFT_N + 1);
  for (let j = 0; j <= LIFT_N; j++) {
    const th = (j / LIFT_N) * (Math.PI / 2);
    const s = Math.sin(th);
    const c = Math.cos(th);
    let low = 0;
    for (const p of pts) low = Math.min(low, PIN_BASE_R * s + p.y * c - p.x * s);
    out[j] = -low;
  }
  return out;
}

function gutterGeometry() {
  const g = new THREE.PlaneGeometry(GUTTER_W, PIT_Z + 1.5, 16, 1);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, (PIT_Z + 1.5) / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, surfaceY(GUTTER_X + p.getX(i)));
  g.computeVertexNormals();
  return g;
}

// A padded rail: a rounded section pulled the length of the guide.
function railGeometry() {
  const w = 0.09;
  const h = 0.16;
  const r = 0.035;
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2);
  s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
  s.lineTo(w / 2, h / 2 - r);
  s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
  s.lineTo(-w / 2 + r, h / 2);
  s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
  s.lineTo(-w / 2, -h / 2 + r);
  s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
  const g = new THREE.ExtrudeGeometry(s, { depth: BUMPER_Z[1] - BUMPER_Z[0], bevelEnabled: false, curveSegments: 6, steps: 1 });
  g.translate(0, 0, BUMPER_Z[0]);
  return { geo: g, w };
}

/* ---- the world ---- */

export function create({ renderer } = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x07070c);
  const camera = new THREE.PerspectiveCamera(44, 1, 0.12, 90);
  camera.position.set(0, 1.55, -3.4);
  const overlay = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(40, 1, 0.05, 6) };
  overlay.camera.position.set(0, 0, 0);
  overlay.camera.lookAt(0, 0, 1);

  let dusk = false;
  let aspect = 1;
  const mood = [];
  // A material whose colour, or emissive, differs between light and dark.
  const moody = (m, light, dark, prop = "color") => {
    mood.push({ m, light, dark, prop });
    m[prop].set(dusk ? dark : light);
    return m;
  };
  const neons = [];
  const neon = (light, dark) => {
    const m = new THREE.MeshBasicMaterial({ color: 0xffffff });
    neons.push({ m, light, dark });
    return m;
  };
  const std = (o) => new THREE.MeshStandardMaterial(o);

  /* ---- the light ---- */

  // The ceiling's rows of panels, shared by the room and its reflection.
  const panels = [];
  for (const k of LANES) {
    for (const side of [-0.55, 0.55]) {
      for (let z = -8; z < HOOD_Z - 1.2; z += 2.6) panels.push([k * PITCH + side, z]);
    }
  }
  const panelGeo = new THREE.BoxGeometry(0.42, 0.04, 1.35);
  const panelMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const setPanel = () => panelMat.color.setRGB(...(dusk ? [0.55, 0.28, 1.9] : [1.7, 1.65, 1.5]));

  function makeEnv(isDusk) {
    if (!renderer) return null;
    const s = new THREE.Scene();
    const col = (r, g, b) => new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(r, g, b), side: THREE.BackSide });
    // Origin at 1.4 m above the lane's middle.
    const room = new THREE.Mesh(new THREE.BoxGeometry(WALL_X * 2, CEIL, END_Z - BACK_Z), col(...(isDusk ? [0.03, 0.02, 0.07] : [0.34, 0.36, 0.42])));
    room.position.set(0, CEIL / 2 - 1.4, (END_Z + BACK_Z) / 2);
    s.add(room);
    const pm = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(...(isDusk ? [0.7, 0.3, 2.4] : [7, 6.8, 6.2])) });
    for (const [x, z] of panels) {
      const m = new THREE.Mesh(panelGeo, pm);
      m.position.set(x, CEIL - 1.4 - 0.03, z);
      s.add(m);
    }
    // The lit masking unit and the deck's strip light.
    const mask = new THREE.Mesh(new THREE.PlaneGeometry(WALL_X * 2, 2.2), new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(...(isDusk ? [0.6, 0.2, 1.1] : [1.2, 1.0, 1.4])) }));
    mask.rotation.y = Math.PI;
    mask.position.set(0, HOOD_Y + 1.1 - 1.4, HOOD_Z - 0.01);
    s.add(mask);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(WALL_X * 2, 0.05, 0.2), new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(...(isDusk ? [0.5, 0.9, 3] : [6, 6, 6])) }));
    strip.position.set(0, HOOD_Y - 1.4 - 0.03, HOOD_Z + 0.2);
    s.add(strip);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(WALL_X * 2, END_Z - BACK_Z), new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(...(isDusk ? [0.03, 0.03, 0.06] : [0.32, 0.24, 0.16])) }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -1.4, (END_Z + BACK_Z) / 2);
    s.add(floor);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const rt = pmrem.fromScene(s, 0.035);
    pmrem.dispose();
    s.traverse((o) => o.geometry && o.geometry !== panelGeo && o.geometry.dispose());
    return rt.texture;
  }
  const envs = [makeEnv(false), makeEnv(true)];

  const hemi = new THREE.HemisphereLight(0xfff4e2, 0x8c8272, 1.2);
  scene.add(hemi);
  // The light that follows the ball and draws its shadow, and over the deck
  // one that draws the pins': the two that cast.
  const follow = new THREE.DirectionalLight(0xfff2de, 1.1);
  follow.castShadow = true;
  follow.shadow.mapSize.set(1024, 1024);
  Object.assign(follow.shadow.camera, { left: -1.5, right: 1.5, top: 1.5, bottom: -1.5, near: 0.5, far: 9 });
  follow.shadow.bias = -0.0004;
  follow.shadow.normalBias = 0.01;
  scene.add(follow, follow.target);
  const deck = new THREE.SpotLight(0xfff0d8, 4.2, 0, 0.8, 0.9, 2);
  deck.position.set(0.1, 1.5, HEAD_Z - 0.55);
  deck.target.position.set(0, 0, HEAD_Z + 0.4);
  deck.castShadow = true;
  deck.shadow.mapSize.set(1024, 1024);
  deck.shadow.camera.near = 0.4;
  deck.shadow.camera.far = 8;
  deck.shadow.bias = -0.0004;
  deck.shadow.normalBias = 0.012;
  scene.add(deck, deck.target);
  const pools = [];
  for (const z of [-1.5, 3.5, 9.5]) {
    const s = new THREE.SpotLight(0xfff0dc, 38, 0, 0.95, 1, 2);
    s.position.set(0, 3.7, z);
    s.target.position.set(0, 0, z + 1.5);
    scene.add(s, s.target);
    pools.push(s);
  }
  const blacklight = new THREE.PointLight(0x7a3cff, 0, 22, 1.4);
  blacklight.position.set(0, 2.6, 5);
  scene.add(blacklight);
  const blacklight2 = new THREE.PointLight(0x2ad4ff, 0, 18, 1.4);
  blacklight2.position.set(0, 2.2, 15);
  scene.add(blacklight2);

  /* ---- materials ---- */

  const maple = woodTexture([222, 170, 104], 11);
  const pine = woodTexture([196, 130, 68], 23);
  const approachTex = woodTexture([218, 164, 100], 31);
  const glossy = (map, dry) =>
    new THREE.MeshPhysicalMaterial({
      map,
      roughness: dry ? 0.5 : 0.34,
      clearcoat: dry ? 0.55 : 1,
      clearcoatRoughness: dry ? 0.2 : 0.035,
      envMapIntensity: 1.1,
    });
  const mapleMat = glossy(maple, false);
  const pineMat = glossy(pine, false);
  const deckMat = glossy(maple, true);
  const laneMats = [mapleMat, pineMat, deckMat];
  const approachMat = new THREE.MeshPhysicalMaterial({ map: approachTex, roughness: 0.5, clearcoat: 0.7, clearcoatRoughness: 0.12, envMapIntensity: 0.9 });
  const gutterMat = moody(std({ color: 0x343a44, roughness: 0.42, metalness: 0.2, envMapIntensity: 1.2 }), 0x343a44, 0x1c1c2c);
  const cappingMat = moody(new THREE.MeshPhysicalMaterial({ color: 0x939aa6, roughness: 0.45, clearcoat: 0.5, clearcoatRoughness: 0.2 }), 0x939aa6, 0x2a2840);
  const kickMat = moody(new THREE.MeshPhysicalMaterial({ color: 0x4a5368, roughness: 0.32, clearcoat: 0.8, clearcoatRoughness: 0.1 }), 0x4a5368, 0x201a38);
  const pitMat = std({ color: 0x050506, roughness: 0.9 });
  const paintMat = moody(std({ color: 0x1b130d, roughness: 0.4, envMapIntensity: 0.8 }), 0x1b130d, 0x1b130d);
  paintMat.emissive = new THREE.Color(0x000000);
  const steelMat = std({ color: 0x2d323b, roughness: 0.42, metalness: 0.65, envMapIntensity: 1.2 });
  const hoodMat = moody(std({ color: 0x14141c, roughness: 0.7, side: THREE.DoubleSide }), 0x14141c, 0x07060e);
  const maskTex = maskTexture();
  const maskMat = new THREE.MeshLambertMaterial({ map: maskTex, emissive: 0xffffff, emissiveMap: maskTex, emissiveIntensity: 0.3 });
  const curtainTex = curtainTexture();
  curtainTex.repeat.set(10, 1);
  const curtainMat = std({ map: curtainTex, roughness: 0.95, side: THREE.DoubleSide });
  const neonA = neon([0.35, 0.4, 0.5], [0.15, 1.5, 3.2]);
  const neonB = neon([0.3, 0.3, 0.34], [3.2, 0.25, 1.9]);
  const neonC = neon([0.9, 0.85, 0.7], [1.2, 0.7, 3.4]);
  const stripMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const setStrip = () => stripMat.color.setRGB(...(dusk ? [0.4, 0.9, 3.6] : [2.2, 2.2, 2.1]));
  const wallMat = moody(std({ color: 0xc4cbd8, roughness: 0.8 }), 0xc4cbd8, 0x18142e);
  const ceilTex = ceilingTexture();
  const ceilMat = moody(std({ map: ceilTex, roughness: 0.9 }), 0xffffff, 0x241f3a);
  const carpetTex = carpetTexture();
  const carpetMat = moody(std({ map: carpetTex, roughness: 0.95 }), 0xffffff, 0x6a5a98);
  const seatMat = moody(std({ color: 0xd8503f, roughness: 0.6 }), 0xd8503f, 0x7a2a6a);
  const seat2Mat = moody(std({ color: 0x2c88b8, roughness: 0.6 }), 0x2c88b8, 0x1d4aa8);
  const woodMat = std({ color: 0x6e4a2c, roughness: 0.55 });

  /* ---- the hall ---- */

  const hall = new THREE.Group();
  scene.add(hall);
  {
    // The approach.
    const approachW = WALL_X * 2;
    const approach = new THREE.Mesh(flat(approachW, FLOOR_Z, 0, 0, 4), approachMat);
    const auv = approach.geometry.attributes.uv;
    const rep = approachW / (LANE_HALF * 2);
    for (let i = 0; i < auv.count; i++) auv.setX(i, auv.getX(i) * rep + 0.5 - rep / 2);
    approach.receiveShadow = true;
    hall.add(approach);
    // The carpet and the wall behind it.
    const carpet = new THREE.Mesh(flat(approachW, BACK_Z, FLOOR_Z, 0.001, 1.6), carpetMat);
    const cuv = carpet.geometry.attributes.uv;
    for (let i = 0; i < cuv.count; i++) cuv.setX(i, (cuv.getX(i) * approachW) / 1.6);
    carpet.receiveShadow = true;
    hall.add(carpet);
    // Beyond the outer lanes: more capping.
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(boxGeo(WALL_X - OUTER + 0.02, 0.12, END_Z, s * (OUTER + (WALL_X - OUTER) / 2), -0.06, END_Z / 2), cappingMat);
      m.receiveShadow = true;
      hall.add(m);
    }
    // The walls: sides, the back, the far end behind the pinsetters.
    const wallH = CEIL;
    for (const s of [-1, 1]) {
      const g = new THREE.PlaneGeometry(END_Z - BACK_Z, wallH);
      g.rotateY(-s * Math.PI / 2);
      g.translate(s * WALL_X, wallH / 2, (END_Z + BACK_Z) / 2);
      const m = new THREE.Mesh(g, wallMat);
      m.receiveShadow = true;
      hall.add(m);
    }
    const back = new THREE.Mesh(new THREE.PlaneGeometry(WALL_X * 2, wallH).translate(0, wallH / 2, BACK_Z), wallMat);
    hall.add(back);
    const far = new THREE.Mesh(new THREE.PlaneGeometry(WALL_X * 2, wallH + 1).rotateY(Math.PI).translate(0, wallH / 2 - 0.5, END_Z), pitMat);
    hall.add(far);
    // The ceiling.
    const cg = new THREE.PlaneGeometry(WALL_X * 2, END_Z - BACK_Z);
    cg.rotateX(Math.PI / 2);
    cg.translate(0, CEIL, (END_Z + BACK_Z) / 2);
    ceilTex.repeat.set((WALL_X * 2) / 0.6, (END_Z - BACK_Z) / 0.6);
    hall.add(new THREE.Mesh(cg, ceilMat));
    // Neon runs along the walls and the top of the back wall.
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(boxGeo(0.04, 0.05, END_Z - BACK_Z - 0.4, s * (WALL_X - 0.03), 2.5, (END_Z + BACK_Z) / 2), neonA);
      hall.add(m);
      const m2 = new THREE.Mesh(boxGeo(0.04, 0.05, END_Z - BACK_Z - 0.4, s * (WALL_X - 0.03), 0.4, (END_Z + BACK_Z) / 2), neonB);
      hall.add(m2);
    }
    hall.add(new THREE.Mesh(boxGeo(WALL_X * 2 - 0.4, 0.05, 0.04, 0, 2.7, BACK_Z + 0.03), neonC));
    // The ceiling's light panels.
    const lights = new THREE.InstancedMesh(panelGeo, panelMat, panels.length);
    const m4 = new THREE.Matrix4();
    panels.forEach(([x, z], i) => lights.setMatrixAt(i, m4.makeTranslation(-x, CEIL - 0.025, z)));
    hall.add(lights);
    // A bench and tables behind the approach.
    const sofa = (x, z, mat) => {
      const gp = new THREE.Group();
      const seat = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.42, 0.7), mat);
      seat.position.y = 0.24;
      const backrest = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.7, 0.18), mat);
      backrest.position.set(0, 0.62, -0.3);
      gp.add(seat, backrest);
      gp.position.set(x, 0, z);
      gp.traverse((o) => (o.receiveShadow = true));
      hall.add(gp);
    };
    for (let k = -5; k <= 5; k++) sofa(k * 2.7, BACK_Z + 0.55, k % 2 ? seatMat : seat2Mat);
    for (let k = -3; k <= 3; k++) {
      const x = k * 3.6;
      const table = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.05, 24), woodMat);
      table.position.set(x, 0.62, -7.4);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 0.6, 12), steelMat);
      leg.position.set(x, 0.3, -7.4);
      hall.add(table, leg);
    }
  }

  /* ---- the mirror in the lane ---- */

  // On High the lacquer shows the pins and the ball: they are drawn again
  // from under the lane, into a half-size target, and the lane lets it
  // through by how slanted the view is (a clear coat is a mirror at a low
  // angle), over its own reflection of the ceiling.
  const mirror = {
    rt: null,
    cam: new THREE.PerspectiveCamera(),
    busy: false,
    floors: [],
    hidden: [],
    u: {
      tMirror: { value: null },
      uMirrorMat: { value: new THREE.Matrix4() },
      uMirrorK: { value: 0 },
      uMirrorPx: { value: new THREE.Vector2(1, 1) },
    },
  };
  function mirrorize(m) {
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, mirror.u);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nuniform mat4 uMirrorMat;\nvarying vec4 vMirror;")
        .replace(
          "#include <project_vertex>",
          // The lanes are instances: their own placing comes into it too.
          "#include <project_vertex>\nvec4 mirrorWorld = vec4( transformed, 1.0 );\n#ifdef USE_INSTANCING\nmirrorWorld = instanceMatrix * mirrorWorld;\n#endif\nvMirror = uMirrorMat * modelMatrix * mirrorWorld;"
        );
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D tMirror;\nuniform float uMirrorK;\nuniform vec2 uMirrorPx;\nvarying vec4 vMirror;")
        .replace(
          "#include <opaque_fragment>",
          `if ( uMirrorK > 0.0 && vMirror.w > 0.0 ) {
  vec2 muv = vMirror.xy / vMirror.w;
  vec3 refl = texture2D( tMirror, muv ).rgb * 0.4
    + texture2D( tMirror, muv + vec2( 0.0, 1.5 ) * uMirrorPx ).rgb * 0.2
    + texture2D( tMirror, muv - vec2( 0.0, 1.5 ) * uMirrorPx ).rgb * 0.2
    + texture2D( tMirror, muv + vec2( 2.5, 0.0 ) * uMirrorPx ).rgb * 0.1
    + texture2D( tMirror, muv - vec2( 2.5, 0.0 ) * uMirrorPx ).rgb * 0.1;
  float inside = step( 0.0, muv.x ) * step( muv.x, 1.0 ) * step( 0.0, muv.y ) * step( muv.y, 1.0 );
  float fres = 0.04 + 0.96 * pow( 1.0 - saturate( dot( normal, geometryViewDir ) ), 5.0 );
  outgoingLight += refl * fres * uMirrorK * inside;
}
#include <opaque_fragment>`
        );
    };
    m.customProgramCacheKey = () => "bowling-lane-mirror";
  }

  for (const m of laneMats) mirrorize(m);

  /* ---- scratch ---- */

  const _m4 = new THREE.Matrix4();
  const _m5 = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _q2 = new THREE.Quaternion();
  const _v = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const _one = new THREE.Vector3(1, 1, 1);
  const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const X_AXIS = new THREE.Vector3(1, 0, 0);
  const Z_AXIS = new THREE.Vector3(0, 0, 1);

  /* ---- the pins ---- */

  // Three levels of detail: the lane on show gets the full lathe, the others
  // a coarser one (a pin is a few dozen pixels tall from where they are
  // seen), and Low graphics takes each a step down.
  const pinGeos = {
    hi: pinGeometry(renderer ? 24 : 12),
    mid: pinGeometry(14, 36),
    low: pinGeometry(9, 20),
  };
  const LIFT = liftTable(pinGeos.hi.pts);
  const pinTex = pinTexture();
  const pinMat = new THREE.MeshPhysicalMaterial({
    color: 0xe6e3dd,
    map: pinTex,
    roughness: 0.3,
    clearcoat: 0.8,
    clearcoatRoughness: 0.1,
    envMapIntensity: 0.65,
  });
  moody(pinMat, 0x000000, 0x4b53ff, "emissive");
  pinMat.emissiveIntensity = 0.26;
  const blobTex = blobTexture();
  // The soft shade under the pins and the ball: a shade of its own on the
  // lane on show (lighter, where the real shadows are drawn), a darker one on
  // the others, which have no shadows.
  const blobMat = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.8, polygonOffset: true, polygonOffsetFactor: -2 });
  const blobFar = blobMat.clone();
  blobFar.opacity = 0.85;
  const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  /* ---- the ball ---- */

  const ballGeoHi = new THREE.SphereGeometry(BALL_R, 56, 36);
  const ballGeoMid = new THREE.SphereGeometry(BALL_R, 28, 18);
  const ballGeoLow = new THREE.SphereGeometry(BALL_R, 16, 10);
  // The three holes as one piece, flat discs on the skin.
  const holesGeo = (() => {
    const list = [];
    for (const h of HOLES) {
      const u = h.u / 1024;
      const v = h.v / 512;
      const dir = new THREE.Vector3(-Math.cos(u * TAU) * Math.sin(v * Math.PI), Math.cos(v * Math.PI), Math.sin(u * TAU) * Math.sin(v * Math.PI));
      const r = h.r * 0.00066;
      const g = new THREE.CircleGeometry(1, 20);
      _m4.compose(
        dir.clone().multiplyScalar(BALL_R * Math.cos(Math.asin(r / BALL_R)) + 0.00005),
        new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir),
        new THREE.Vector3(r * 0.92, r * 0.92, r * 0.92)
      );
      g.applyMatrix4(_m4);
      list.push(g);
    }
    return mergeGeos(list);
  })();
  const holeMat = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.55, side: THREE.DoubleSide });
  const ballMats = [];
  function ballMaterial(hex, seed, size) {
    const m = new THREE.MeshPhysicalMaterial({
      map: ballTexture(hex, seed, size),
      roughness: 0.2,
      clearcoat: 1,
      clearcoatRoughness: 0.025,
      envMapIntensity: 1.3,
    });
    moody(m, 0x000000, new THREE.Color(hex).multiplyScalar(0.22).getHex(), "emissive");
    ballMats.push(m);
    return m;
  }
  // One for each place on a lane (the first two drawn finely, the rest at
  // half size), and two house balls for the return's rack.
  const playerMats = PLAYER.map((c, i) => ballMaterial(c, i < 2 ? 90 + i * 17 : 200 + i * 17, i < 2 ? 1 : 0.5));
  const houseMats = HOUSE.map((c, i) => ballMaterial(c, 90 + (2 + i) * 17, 1));
  // A ball: the sphere with its holes. Its holes face +y, so the group turns
  // them where they should go.
  function makeBall(material, geo = ballGeoHi) {
    const grp = new THREE.Group();
    const inner = new THREE.Group();
    inner.rotation.z = Math.PI / 2;
    const sphere = new THREE.Mesh(geo, material);
    sphere.castShadow = true;
    inner.add(sphere);
    grp.userData.sphere = sphere;
    inner.add(new THREE.Mesh(holesGeo, holeMat));
    grp.add(inner);
    grp.visible = false;
    return grp;
  }

  /* ---- the parts every lane shares ---- */

  // What an unused lane's monitor shows.
  const idleMat = new THREE.MeshBasicMaterial({ map: idleScreen() });
  idleMat.color.setRGB(1.2, 1.2, 1.2);

  const laneGeos = {
    a: flat(LANE_HALF * 2, 0, 4.88, 0, 4),
    b: flat(LANE_HALF * 2, 4.88, OIL_Z, 0, 4),
    c: flat(LANE_HALF * 2, OIL_Z, PIT_Z, 0, 4),
  };
  const gutterGeo = gutterGeometry();
  const markGeo = laneMarks();

  // Everything that stands the same in every lane (the lane, its capping and
  // gutters, the masking unit, the ball return and the house balls on its
  // rack, the monitor's frame) is built once, as one lane, and then baked
  // into instanced meshes for all the lanes: a draw for each distinct part
  // for the whole hall, not for every lane.
  const template = new THREE.Group();
  const add = (geo, mat, { cast = false, receive = true, floor = false, parent = template } = {}) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = receive;
    m.userData.floor = floor;
    parent.add(m);
    return m;
  };
  {
    add(laneGeos.a, mapleMat, { floor: true });
    add(laneGeos.b, pineMat, { floor: true });
    add(laneGeos.c, deckMat, { floor: true });
    add(markGeo, paintMat, { receive: false, floor: true });
    // The foul line.
    add(boxGeo(KICKBACK_X * 2, 0.004, 0.0127, 0, 0.002, 0), paintMat, { receive: false, floor: true });
    for (const s of [-1, 1]) {
      const gm = add(gutterGeo, gutterMat, { floor: true });
      gm.position.x = s * GUTTER_X;
      // The capping between lanes, from the gutter to halfway to the next.
      const capW = PITCH / 2 - KICKBACK_X;
      add(boxGeo(capW, 0.12, PIT_Z + 1.5, s * (KICKBACK_X + capW / 2), -0.06, (PIT_Z + 1.5) / 2), cappingMat, { floor: true });
      // The kickback: the pin deck's side wall.
      add(boxGeo(0.07, 0.42, PIT_Z + 1.5 - (HEAD_Z - 0.75), s * (KICKBACK_X + 0.035), 0.21, (HEAD_Z - 0.75 + PIT_Z + 1.5) / 2), kickMat);
      add(boxGeo(0.02, 0.012, PIT_Z - (HEAD_Z - 0.75), s * (KICKBACK_X + 0.012), 0.425, (HEAD_Z - 0.75 + PIT_Z) / 2), neonA, { receive: false });
      // The edges of the gutter glow.
      add(boxGeo(0.012, 0.01, PIT_Z, s * (LANE_HALF + 0.006), 0.003, PIT_Z / 2), neonB, { receive: false, floor: true });
      // The pit's side walls.
      const pw = new THREE.PlaneGeometry(1.5, 0.5);
      pw.rotateY(-s * Math.PI / 2);
      pw.translate(s * KICKBACK_X, -0.25, PIT_Z + 0.75);
      add(pw, pitMat, { receive: false });
    }
    // The pit.
    const pit = new THREE.PlaneGeometry(KICKBACK_X * 2, 1.5);
    pit.rotateX(-Math.PI / 2);
    pit.translate(0, -0.46, PIT_Z + 0.75);
    add(pit, pitMat, { receive: false, floor: true });
    const cur = new THREE.PlaneGeometry(KICKBACK_X * 2, 1.05);
    cur.translate(0, 0.55, 0);
    add(cur, curtainMat, { receive: false }).position.z = PIT_Z + 0.36;
    // The masking unit above the pin deck, with its graphic, and the underside.
    const mg = new THREE.PlaneGeometry(PITCH - 0.02, CEIL - HOOD_Y);
    mg.rotateY(Math.PI);
    mg.translate(0, (CEIL + HOOD_Y) / 2, HOOD_Z);
    add(mg, maskMat, { receive: false });
    const soffit = new THREE.PlaneGeometry(PITCH, END_Z - HOOD_Z);
    soffit.rotateX(Math.PI / 2);
    soffit.translate(0, HOOD_Y, (HOOD_Z + END_Z) / 2);
    add(soffit, hoodMat, { receive: false });
    add(boxGeo(PITCH - 0.02, 0.05, 0.22, 0, HOOD_Y - 0.03, HOOD_Z + 0.18), stripMat, { receive: false });
    add(boxGeo(PITCH - 0.02, 0.03, 0.03, 0, HOOD_Y + 0.02, HOOD_Z - 0.015), neonC, { receive: false });
    add(boxGeo(PITCH - 0.02, 0.03, 0.03, 0, CEIL - 0.04, HOOD_Z - 0.015), neonB, { receive: false });

    // The ball return, beside the approach.
    const ret = new THREE.Group();
    ret.position.copy(v3(RETURN_X, 0, 0));
    template.add(ret);
    const hoodMatBlue = new THREE.MeshPhysicalMaterial({ color: 0x2457c5, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05, side: THREE.DoubleSide });
    add(new THREE.BoxGeometry(0.52, 0.72, 2.45).translate(0, 0.36, -2.925), std({ color: 0xcfd3da, roughness: 0.4, metalness: 0.1 }), { cast: true, parent: ret });
    add(new THREE.BoxGeometry(0.56, 0.04, 2.5).translate(0, 0.74, -2.925), std({ color: 0x2b2f38, roughness: 0.35, metalness: 0.5 }), { parent: ret });
    const hoodGeo = new THREE.SphereGeometry(1, 28, 14, 0, Math.PI, 0, Math.PI / 2);
    hoodGeo.scale(0.3, 0.27, 0.62);
    hoodGeo.translate(0, 0.76, -2.2);
    add(hoodGeo, hoodMatBlue, { cast: true, parent: ret });
    // The two rails the ball rolls on and the stop at the end of them.
    const steelBits = [];
    for (const sx of [-0.058, 0.058]) {
      const g = new THREE.CylinderGeometry(0.012, 0.012, 1.7, 10);
      g.rotateX(Math.PI / 2);
      g.translate(sx, RACK_Y, -3.2);
      steelBits.push(g);
    }
    steelBits.push(new THREE.BoxGeometry(0.2, 0.1, 0.04).translate(0, RACK_Y + 0.05, -4.07));
    add(mergeGeos(steelBits), steelMat, { cast: true, parent: ret });
    // Two house balls waiting on the rack.
    houseMats.forEach((material, k) => {
      const b = makeBall(material, ballGeoMid);
      b.visible = true;
      b.position.set(0, RACK_Y + 0.107, RACK_REST[k]);
      b.quaternion.setFromAxisAngle(X_AXIS, k * 2.1 + 0.4);
      ret.add(b);
    });

    // The monitor's frame and the rods it hangs from.
    const mon = new THREE.Group();
    mon.position.set(0, 3.0, 3.4);
    mon.rotation.x = 0.16;
    template.add(mon);
    add(new THREE.BoxGeometry(1.7, 0.98, 0.1), std({ color: 0x0c0d12, roughness: 0.4, metalness: 0.5 }), { parent: mon });
    const rodGeo = new THREE.CylinderGeometry(0.015, 0.015, CEIL - 3.2, 8);
    for (const sx of [-0.6, 0.6]) add(rodGeo, steelMat, { parent: mon }).position.set(sx, (CEIL - 3.2) / 2 + 0.49, 0.02);
  }

  // The template in every slot, as instances.
  const statics = [];
  {
    template.updateMatrixWorld(true);
    const groups = new Map();
    template.traverse((o) => {
      if (!o.isMesh) return;
      const key = `${o.geometry.uuid}|${o.material.uuid}|${o.castShadow}|${o.receiveShadow}|${o.userData.floor}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    });
    for (const list of groups.values()) {
      const first = list[0];
      const im = new THREE.InstancedMesh(first.geometry, first.material, list.length * SLOTS);
      let i = 0;
      for (let slot = 0; slot < SLOTS; slot++) {
        _m5.makeTranslation(-laneX(slot), 0, 0);
        for (const o of list) im.setMatrixAt(i++, _m4.multiplyMatrices(_m5, o.matrixWorld));
      }
      im.castShadow = first.castShadow;
      im.receiveShadow = first.receiveShadow;
      im.userData.floor = first.userData.floor;
      im.frustumCulled = false;
      scene.add(im);
      statics.push(im);
    }
  }

  // The lanes nobody is bowling on stand with their racks and a monitor
  // showing the idle screen.
  const decor = new THREE.InstancedMesh(pinGeos.mid.geo, pinMat, SLOTS * 10);
  decor.frustumCulled = false;
  scene.add(decor);
  const idleFaces = (() => {
    const mon = new THREE.Group();
    mon.position.set(0, 3.0, 3.4);
    mon.rotation.x = 0.16;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.9), idleMat);
    face.rotation.y = Math.PI;
    face.position.z = -0.052;
    mon.add(face);
    mon.updateMatrixWorld(true);
    const im = new THREE.InstancedMesh(face.geometry, idleMat, SLOTS);
    im.userData.base = face.matrixWorld.clone();
    im.frustumCulled = false;
    scene.add(im);
    return im;
  })();
  // Which slots are bowled on: the match's lanes, from `liveFrom`.
  let liveFrom = -1;
  let liveCount = -1;
  function layoutSlots(from, count) {
    if (from === liveFrom && count === liveCount) return;
    liveFrom = from;
    liveCount = count;
    let i = 0;
    let f = 0;
    for (let slot = 0; slot < SLOTS; slot++) {
      if (slot >= from && slot < from + count) continue;
      for (const s of SPOTS) decor.setMatrixAt(i++, _m4.makeTranslation(-(laneX(slot) + s.x), 0, s.z));
      idleFaces.setMatrixAt(f++, _m4.multiplyMatrices(_m5.makeTranslation(-laneX(slot), 0, 0), idleFaces.userData.base));
    }
    decor.count = i;
    idleFaces.count = f;
    decor.instanceMatrix.needsUpdate = true;
    idleFaces.instanceMatrix.needsUpdate = true;
  }

  /* ---- the mirror's picture ---- */

  // The lanes that are bowled on, each with its moving parts (made when first
  // needed; see makeSet below).
  const sets = [];

  // Draws the mirror's picture, as the scene starts to be drawn.
  const _v3 = new THREE.Vector3();
  const _size = new THREE.Vector2();
  function renderMirror(rend, scn, cam) {
    if (mirror.busy || cam !== camera || !isHigh()) return;
    mirror.busy = true;
    rend.getDrawingBufferSize(_size);
    const w = Math.max(16, Math.round(_size.x / 2));
    const h = Math.max(16, Math.round(_size.y / 2));
    if (!mirror.rt || mirror.rt.width !== w || mirror.rt.height !== h) {
      mirror.rt?.dispose();
      mirror.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
      mirror.u.tMirror.value = mirror.rt.texture;
      mirror.u.uMirrorPx.value.set(1 / w, 1 / h);
    }
    // The camera as it would be under the lane, looking up.
    const vc = mirror.cam;
    cam.updateMatrixWorld();
    _v.setFromMatrixPosition(cam.matrixWorld);
    _v2.set(0, 0, -1).transformDirection(cam.matrixWorld);
    _v3.set(0, 1, 0).transformDirection(cam.matrixWorld);
    vc.position.set(_v.x, -_v.y, _v.z);
    vc.up.set(_v3.x, -_v3.y, _v3.z);
    vc.lookAt(_v.x + _v2.x, -(_v.y + _v2.y), _v.z + _v2.z);
    vc.near = cam.near;
    vc.far = cam.far;
    vc.updateMatrixWorld();
    vc.matrixWorldInverse.copy(vc.matrixWorld).invert();
    vc.projectionMatrix.copy(cam.projectionMatrix);
    vc.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
    mirror.u.uMirrorMat.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(vc.projectionMatrix)
      .multiply(vc.matrixWorldInverse);
    // Without the floor, the hall or the shades: only what stands on it.
    const hidden = mirror.hidden;
    hidden.length = 0;
    hidden.push(hall, ...mirror.floors);
    for (const s of sets) hidden.push(s.blob, s.ballBlob);
    for (const o of hidden) o.visible = false;
    const before = rend.getRenderTarget();
    const auto = rend.shadowMap.autoUpdate;
    const clear = rend.autoClear;
    rend.shadowMap.autoUpdate = false;
    rend.autoClear = true;
    rend.setRenderTarget(mirror.rt);
    rend.render(scn, vc);
    rend.setRenderTarget(before);
    rend.shadowMap.autoUpdate = auto;
    rend.autoClear = clear;
    for (const o of hidden) o.visible = true;
    mirror.busy = false;
  }
  scene.onBeforeRender = renderMirror;
  for (const o of statics) if (o.userData.floor) mirror.floors.push(o);

  /* ---- the pinsetter's parts, the same on every lane ---- */

  const sweepW = KICKBACK_X * 2 + 0.16;
  const sweepBarGeo = new THREE.BoxGeometry(sweepW, 0.2, 0.05);
  const sweepTrimGeo = mergeGeos(
    [new THREE.BoxGeometry(sweepW, 0.025, 0.055).translate(0, -0.092, 0), new THREE.BoxGeometry(sweepW, 0.02, 0.06).translate(0, 0.09, 0)],
    [0xd8452c, 0xe8b32e]
  );
  const trimMat = std({ vertexColors: true, roughness: 0.5 });
  // Both arms as one piece, turned and stretched together.
  const armsGeo = mergeGeos(
    [-1, 1].map((s) => new THREE.BoxGeometry(0.045, 1, 0.045).translate(s * (KICKBACK_X + 0.06), 0, 0))
  );
  const tableGeo = mergeGeos([
    new THREE.BoxGeometry(1.16, 0.06, 1.0).translate(0, 0, HEAD_Z + 0.395),
    new THREE.BoxGeometry(0.06, 2.4, 0.06).translate(-0.5, 1.2, HEAD_Z + 0.395),
    new THREE.BoxGeometry(0.06, 2.4, 0.06).translate(0.5, 1.2, HEAD_Z + 0.395),
  ]);
  const cupsGeo = mergeGeos(
    SPOTS.map((s) => new THREE.CylinderGeometry(0.046, 0.052, 0.2, 16).translate(-s.x, -0.14, s.z))
  );
  const cupMat = std({ color: 0x1d2027, roughness: 0.5, metalness: 0.5 });

  /* ---- the guide: bumper rails ---- */

  const { geo: railGeo, w: railW } = railGeometry();
  const railMat = new THREE.MeshPhysicalMaterial({ map: railTexture("#e43d4f"), roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.2, envMapIntensity: 0.9 });
  moody(railMat, 0x000000, 0x1b2a6a, "emissive");

  /* ---- the ball in hand ---- */

  const held = PLAYER.map((c, p) => {
    const g = makeBall(playerMats[p]);
    overlay.scene.add(g);
    return g;
  });
  overlay.scene.add(new THREE.HemisphereLight(0xffffff, 0x6a6a78, 1.5));
  const handKey = new THREE.DirectionalLight(0xfff0dc, 2.4);
  handKey.position.set(-1.2, 2.2, -1.4);
  overlay.scene.add(handKey);

  /* ---- mode ---- */

  function setMode(next) {
    dusk = next;
    for (const { m, light, dark, prop } of mood) m[prop].set(dusk ? dark : light);
    for (const { m, light, dark } of neons) m.color.setRGB(...(dusk ? dark : light));
    setPanel();
    setStrip();
    scene.environment = envs[dusk ? 1 : 0];
    overlay.scene.environment = scene.environment;
    scene.environmentIntensity = dusk ? 0.5 : 0.6;
    overlay.scene.environmentIntensity = dusk ? 0.6 : 0.8;
    hemi.color.set(dusk ? 0x7a62ff : 0xfff4e2);
    hemi.groundColor.set(dusk ? 0x1a1030 : 0x8c8272);
    hemi.intensity = dusk ? 0.3 : 0.45;
    follow.intensity = dusk ? 0.15 : 0.55;
    follow.color.set(dusk ? 0x9a88ff : 0xfff2de);
    deck.intensity = dusk ? 2.6 : 4.2;
    deck.color.set(dusk ? 0xb8b0ff : 0xfff0d8);
    for (const p of pools) p.intensity = dusk ? 3 : 14;
    blacklight.intensity = dusk ? 22 : 0;
    blacklight2.intensity = dusk ? 14 : 0;
    lightsFor(lastHigh ?? isHigh());
    scene.background.set(dusk ? 0x030208 : 0x07070c);
    paintMat.emissive.set(dusk ? 0x18d6ff : 0x000000);
    paintMat.emissiveIntensity = dusk ? 0.9 : 0;
    maskMat.emissiveIntensity = dusk ? 0.6 : 0.3;
    for (const L of sets) L.screenMat.color.setRGB(...(dusk ? [1.5, 1.5, 1.5] : [1.15, 1.15, 1.15]));
    for (const m of [mapleMat, pineMat, deckMat, approachMat]) m.color.set(dusk ? 0x8a7aa8 : 0xffffff);
  }

  /* ---- the camera, worked out for a throw ---- */

  // Poses: position, look-at point (game coordinates), the vertical field of
  // view wanted at the least, and the horizontal one that must be kept.
  const BOWLER = [0, 1.55, -3.4, 0, 0.25, HEAD_Z - 2, 40, 34];
  const OVERVIEW = [2.4, 2.9, -6.9, 0, 0.5, 9, 52, 44];
  const PIN_CAM = [0, 0.85, HEAD_Z - 2.7, 0, 0.2, HEAD_Z + 0.42, 32, 32];
  const tracks = new WeakMap();
  const tgt = new Float64Array(8);

  function chaseTarget(res, tau, out) {
    const bp = pathAt(res.ballPath, tau);
    const bz = Math.min(bp.z, PIT_Z);
    const bx = bp.x;
    const w = smooth((bz - (HEAD_Z - 10.5)) / 5.5);
    const py = lerp(1.5, 0.7, smooth(bz / (HEAD_Z - 6)));
    const push = 0.45 * smooth((tau - Math.max(0, res.hitAt)) / 3500);
    const chase = [bx * 0.5, py, bz - 0.9, bx * 0.35, 0.15, bz + 6, 46, 40];
    const pin = [0.05, PIN_CAM[1], PIN_CAM[2] + push, 0, PIN_CAM[4], PIN_CAM[5], PIN_CAM[6], PIN_CAM[7]];
    for (let j = 0; j < 8; j++) out[j] = lerp(chase[j], pin[j], w);
  }

  // The recorded throw's two things that need working along its path: how
  // the ball has turned, and where the camera has got to.
  function trackOf(turn) {
    const res = turn.result;
    let tr = tracks.get(res);
    if (tr) return tr;
    const p = res.ballPath;
    const n = p.length / 3;
    const q = new Float32Array(n * 4);
    const cur = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.6);
    cur.multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, 0.3));
    const dq = new THREE.Quaternion();
    const dq2 = new THREE.Quaternion();
    const ax = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const hook = res.thrown?.hook ?? 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        const dx = p[i * 3] - p[i * 3 - 3];
        const dz = p[i * 3 + 2] - p[i * 3 - 1];
        const ds = Math.hypot(dx, dz);
        if (ds > 1e-6) {
          // In three's axes the travel is (-dx, 0, dz).
          dir.set(-dx / ds, 0, dz / ds);
          ax.set(dir.z, 0, -dir.x);
          const z = p[i * 3 + 2];
          // It skids in the oil, turning slower than it moves, and grips
          // as it dries, the spin axis tilted by its hook.
          const slip = z < OIL_Z ? lerp(0.5, 0.95, smooth(z / OIL_Z)) : 1;
          const ang = (ds / BALL_R) * slip;
          dq.setFromAxisAngle(ax, ang);
          const side = (ds / BALL_R) * hook * 0.5 * (z < OIL_Z ? 1 : 0.6);
          dq2.setFromAxisAngle(dir, -side);
          cur.premultiply(dq).premultiply(dq2);
        }
      }
      q[i * 4] = cur.x;
      q[i * 4 + 1] = cur.y;
      q[i * 4 + 2] = cur.z;
      q[i * 4 + 3] = cur.w;
    }
    // The camera: a critically damped spring after the target's pose,
    // stepped from the bowler's view at the release.
    const steps = Math.ceil((turn.end - turn.release) / CAM_STEP) + 2;
    const cam = new Float32Array(steps * 8);
    const s = Float64Array.from(BOWLER);
    const v = new Float64Array(8);
    const dt = CAM_STEP / 1000;
    const omega = [3.0, 3.0, 3.2, 4.4, 4.4, 4.4, 2.4, 2.4];
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < 8; j++) cam[i * 8 + j] = s[j];
      chaseTarget(res, i * CAM_STEP, tgt);
      for (let j = 0; j < 8; j++) {
        const w = omega[j];
        v[j] += (w * w * (tgt[j] - s[j]) - 2 * w * v[j]) * dt;
        s[j] += v[j] * dt;
      }
    }
    tr = { q, n, cam, steps };
    tracks.set(res, tr);
    return tr;
  }

  function sampleCam(tr, tau, out) {
    const f = clamp(tau / CAM_STEP, 0, tr.steps - 1);
    const i = Math.min(tr.steps - 2, Math.floor(f));
    const u = f - i;
    for (let j = 0; j < 8; j++) out[j] = lerp(tr.cam[i * 8 + j], tr.cam[(i + 1) * 8 + j], u);
  }

  const poseA = new Float64Array(8);
  const pose = new Float64Array(8);

  function cameraPose(info, out) {
    const { state, t, turn } = info;
    if (!state || !turn) {
      // The menu: a slow drift about the bowler's spot.
      out.set(BOWLER);
      out[0] = Math.sin(t * 0.00021) * 0.55;
      out[1] = 1.62 + Math.sin(t * 0.00017) * 0.09;
      out[2] = -3.9 + Math.sin(t * 0.00013) * 0.35;
      out[3] = Math.sin(t * 0.0002 + 1) * 0.18;
      return;
    }
    if (turn.result && t >= turn.release) {
      sampleCam(trackOf(turn), t - turn.release, out);
      return;
    }
    out.set(BOWLER);
    const intro = Math.max(300, Math.min(1100, (turn.aimStart ?? turn.start + 1100) - turn.start));
    const u = (t - turn.start) / intro;
    if (u >= 1) return;
    const k = smooth(u);
    const prev = state.turns[turn.i - 1];
    if (turn.i === 0 || !prev || !prev.result) poseA.set(OVERVIEW);
    else {
      const tr = trackOf(prev);
      sampleCam(tr, prev.end - prev.release, poseA);
    }
    for (let j = 0; j < 8; j++) out[j] = lerp(poseA[j], out[j], k);
  }

  function placeCamera(info) {
    cameraPose(info, pose);
    // Over the lane on show: the poses are all in a lane's own coordinates.
    pose[0] += camX;
    pose[3] += camX;
    v3(pose[0], pose[1], pose[2], _v);
    camera.position.copy(_v);
    v3(pose[3], pose[4], pose[5], _v2);
    camera.lookAt(_v2);
    const hFit = (2 * Math.atan(Math.tan((pose[7] * Math.PI) / 360) / aspect) * 180) / Math.PI;
    const fov = Math.max(pose[6], hFit);
    if (Math.abs(fov - camera.fov) > 1e-4) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  }

  /* ---- one lane's moving parts ---- */

  // Every lane being bowled on has its own: the pins and their shades, the
  // sweep and the table, the rails of the gutter guide, the balls, and the
  // monitor. They hang off a group at the lane's place in the hall, so all
  // of what follows works in the lane's own coordinates, whichever lane it
  // is. Made the first time a match needs that many lanes.
  const SET_BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 0.8, HEAD_Z + 0.5), 2.2);
  const RAILS_BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 0.1, HEAD_Z / 2), HEAD_Z / 2 + 0.5);

  function makeSet() {
    const root = new THREE.Group();
    root.visible = false;
    scene.add(root);
    const pins = new THREE.InstancedMesh(pinGeos.mid.geo, pinMat, 10);
    pins.boundingSphere = SET_BOUNDS;
    pins.castShadow = true;
    pins.receiveShadow = true;
    const blob = new THREE.InstancedMesh(blobGeo, blobFar, 10);
    blob.boundingSphere = SET_BOUNDS;
    blob.renderOrder = 1;
    const ballBlob = new THREE.Mesh(blobGeo, blobFar);
    ballBlob.renderOrder = 1;
    ballBlob.visible = false;
    const sweep = new THREE.Group();
    const bar = new THREE.Mesh(sweepBarGeo, steelMat);
    bar.castShadow = true;
    sweep.add(bar, new THREE.Mesh(sweepTrimGeo, trimMat));
    const arms = new THREE.Mesh(armsGeo, steelMat);
    arms.castShadow = true;
    const table = new THREE.Group();
    const plate = new THREE.Mesh(tableGeo, steelMat);
    plate.castShadow = true;
    const cups = new THREE.Mesh(cupsGeo, cupMat);
    cups.castShadow = true;
    table.add(plate, cups);
    table.position.y = TABLE_UP;
    const rails = new THREE.InstancedMesh(railGeo, railMat, 2);
    rails.boundingSphere = RAILS_BOUNDS;
    rails.castShadow = true;
    rails.receiveShadow = true;
    rails.visible = false;
    // The monitor's screen, a texture of its own.
    const screenCanvas = document.createElement("canvas");
    screenCanvas.width = 1024;
    screenCanvas.height = 576;
    const screenTex = new THREE.CanvasTexture(screenCanvas);
    screenTex.colorSpace = THREE.SRGBColorSpace;
    screenTex.anisotropy = 8;
    const screenMat = new THREE.MeshBasicMaterial({ map: screenTex });
    const mon = new THREE.Group();
    mon.position.set(0, 3.0, 3.4);
    mon.rotation.x = 0.16;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.9), screenMat);
    face.rotation.y = Math.PI;
    face.position.z = -0.052;
    mon.add(face);
    root.add(pins, blob, ballBlob, sweep, arms, table, rails, mon);
    const L = {
      root, pins, blob, ballBlob, sweep, arms, table, rails,
      screenCanvas, screenTex, screenMat, g: screenCanvas.getContext("2d"),
      laneBalls: [], rackBalls: [],
      ballNow: { x: 0, y: BALL_R, z: RELEASE_Z, vis: false },
      slot: -1, gx: 0, lane: 0, view: null, hi: null, turn: null, t: 0,
      boardAt: -2, boardPlayer: -2, boardFrame: -2, boardCount: -2, boardLane: -2, boardNames: null,
    };
    screenMat.color.setRGB(...(dusk ? [1.5, 1.5, 1.5] : [1.15, 1.15, 1.15]));
    sets.push(L);
    return L;
  }

  // The detail a lane is drawn in: the full lathe for the pins and the ball
  // on the lane on show, less for the others, and less again on Low.
  const pinGeoFor = (hi, view) => (hi && view ? pinGeos.hi.geo : hi || view ? pinGeos.mid.geo : pinGeos.low.geo);
  const ballGeoFor = (hi, view) => (hi && view ? ballGeoHi : hi || view ? ballGeoMid : ballGeoLow);
  function setDetail(L, hi, view) {
    L.hi = hi;
    L.view = view;
    L.pins.geometry = pinGeoFor(hi, view);
    L.blob.material = view ? blobMat : blobFar;
    L.ballBlob.material = L.blob.material;
    for (const list of [L.laneBalls, L.rackBalls]) for (const b of list) if (b) b.userData.sphere.geometry = ballGeoFor(hi, view);
  }
  // The ball for a place on the lane, made when first wanted.
  function ballOf(L, list, k) {
    let b = list[k];
    if (!b) {
      b = makeBall(playerMats[k % playerMats.length]);
      b.userData.sphere.geometry = ballGeoFor(L.hi, L.view);
      L.root.add(b);
      list[k] = b;
    }
    return b;
  }

  /* ---- the deck ---- */

  // Puts pin slot i where it is: base (x, z) on the deck, tipped towards
  // (ux, uz) by reach, lifted by `up`. vis=false hides it.
  function putPin(L, i, x, z, ux, uz, reach, up, yFloor) {
    const th = Math.asin(clamp(reach / PIN_REACH));
    const s = Math.sin(th);
    const c = Math.cos(th);
    const f = (th / (Math.PI / 2)) * LIFT_N;
    const j = Math.min(LIFT_N - 1, Math.floor(f));
    const lift = lerp(LIFT[j], LIFT[j + 1], f - j);
    const y = PIN_BASE_R * s + lift + up + yFloor * s;
    _v.set(-(x - ux * 0.026 * s), y, z - uz * 0.026 * s);
    _v2.set(-ux * s, c, uz * s);
    _q.setFromUnitVectors(Y_AXIS, _v2);
    L.pins.setMatrixAt(i, _m4.compose(_v, _q, _one));
    // Its shade on the deck, stretched along the way it has fallen.
    const len = 0.17 + reach * 0.95;
    const mid = reach * 0.5;
    const fade = clamp(1 - up * 1.8);
    if (fade <= 0.01 || yFloor < -0.01) L.blob.setMatrixAt(i, _zero);
    else {
      _v.set(-(x + ux * mid), 0.004, z + uz * mid);
      _q.setFromAxisAngle(Y_AXIS, Math.atan2(-uz, -ux));
      _v2.set(len * fade, 1, (0.17 + 0.04 * s) * fade);
      L.blob.setMatrixAt(i, _m4.compose(_v, _q, _v2));
    }
  }
  function hidePin(L, i) {
    L.pins.setMatrixAt(i, _zero);
    L.blob.setMatrixAt(i, _zero);
  }

  const pitStarts = new WeakMap();
  // When a pin dropped into the pit, ms after the release, or -1.
  function pitStart(rp) {
    let v = pitStarts.get(rp);
    if (v !== undefined) return v;
    const n = rp.path.length / 6;
    v = n > 0 && rp.path[(n - 1) * 6 + 5] === 1 ? rp.fromMs + (n - 1) * PIN_SAMPLE_MS : -1;
    pitStarts.set(rp, v);
    return v;
  }

  // One of the ball's pins at ms after the release, as the sim has it, and
  // the pinsetter's doing at u ms after the ball landed (u < 0: none).
  function drawPin(L, rp, ms, cyc) {
    const P = pinAt(rp, ms);
    const i = rp.n - 1;
    if (P.pit) {
      const dt = (ms - pitStart(rp)) / 1000;
      if (dt > 0.45 || cyc) return hidePin(L, i);
      // Over the edge: it falls into the pit.
      const reach = Math.max(P.reach, PIN_REACH * 0.7);
      return putPin(L, i, P.x, P.z + 0.55 * dt, P.ux, P.uz, reach, -4.9 * dt * dt, 0);
    }
    const standing = P.reach < 0.002;
    if (!cyc) {
      const xm = P.x + P.ux * P.reach * 0.5;
      return putPin(L, i, P.x, P.z, P.ux, P.uz, P.reach, 0, surfaceY(Math.abs(xm)));
    }
    // The settle: kept pins ride the table, the rest are swept away.
    if (cyc.respot && rp.up) return putPin(L, i, P.x, P.z, 0, 1, 0, cyc.lift, 0);
    let ux = P.ux;
    let uz = P.uz;
    let reach = P.reach;
    let z = P.z;
    let zmin = Math.min(P.z, P.z + P.uz * P.reach) - 0.05;
    if (standing) {
      ux = 0;
      uz = 1;
      zmin = P.z - PIN_R;
    }
    const push = Math.max(0, cyc.maxZ + 0.03 - zmin);
    if (standing) reach = PIN_REACH * smooth(push / 0.12);
    z += push;
    const xm = P.x + ux * reach * 0.5;
    const zc = z + uz * reach * 0.5;
    // Pushed over the edge of the deck, it drops.
    const over = zc - (PIT_Z - 0.01);
    let drop = 0;
    if (over > 0) drop = -over * 4.2;
    if (drop < -0.5 || zc > PIT_Z + 0.34) return hidePin(L, i);
    return putPin(L, i, P.x, z, ux, uz, reach, drop, surfaceY(Math.abs(xm)));
  }

  // The pinsetter at u ms after the ball landed.
  const cyc = { respot: false, sweepY: SWEEP_UP, sweepZ: SWEEP_Z0, maxZ: SWEEP_Z0, tableY: TABLE_UP, lift: 0, fresh: false };
  function cycleAt(u, respot) {
    cyc.respot = respot;
    cyc.sweepY = u < 450 ? lerp(SWEEP_UP, SWEEP_Y, smooth(u / 450)) : u < 3000 ? SWEEP_Y : lerp(SWEEP_Y, SWEEP_UP, smooth((u - 3000) / 400));
    cyc.sweepZ = SWEEP_Z0;
    cyc.maxZ = SWEEP_Z0;
    if (u >= 1300 && u < 2300) {
      const a = u < 1800 ? smooth((u - 1300) / 500) : 1 - smooth((u - 1800) / 500);
      cyc.sweepZ = lerp(SWEEP_Z0, SWEEP_Z1, a);
      cyc.maxZ = u < 1800 ? cyc.sweepZ : SWEEP_Z1;
    } else if (u >= 2300) cyc.maxZ = SWEEP_Z1;
    let py = TABLE_UP;
    let lift = 0;
    if (respot) {
      if (u < 450) py = TABLE_UP;
      else if (u < 850) py = lerp(TABLE_UP, GRIP_Y, smooth((u - 450) / 400));
      else if (u < 1300) {
        lift = HOLD * smooth((u - 850) / 450);
        py = GRIP_Y + lift;
      } else if (u < 2300) {
        lift = HOLD;
        py = GRIP_Y + HOLD;
      } else if (u < 2700) {
        lift = HOLD * (1 - smooth((u - 2300) / 400));
        py = GRIP_Y + lift;
      } else if (u < 2800) py = GRIP_Y;
      else if (u < 3000) py = lerp(GRIP_Y, TABLE_UP, smooth((u - 2800) / 200));
    } else {
      if (u >= 2300 && u < 2700) {
        py = lerp(TABLE_UP, GRIP_Y, smooth((u - 2300) / 400));
        lift = py - GRIP_Y;
      } else if (u >= 2700 && u < 2800) py = GRIP_Y;
      else if (u >= 2800 && u < 3000) py = lerp(GRIP_Y, TABLE_UP, smooth((u - 2800) / 200));
    }
    cyc.tableY = py;
    cyc.lift = lift;
    cyc.fresh = !respot && u >= 2300;
    return cyc;
  }

  function placeSetter(L, c) {
    L.sweep.position.set(0, c.sweepY, c.sweepZ);
    L.table.position.y = c.tableY;
    // The arms from the bar's ends up to their pivots over the deck.
    const dy = 2.9 - c.sweepY;
    const dz = HEAD_Z + 0.25 - c.sweepZ;
    L.arms.scale.y = Math.hypot(dy, dz);
    L.arms.position.set(0, c.sweepY + dy / 2, c.sweepZ + dz / 2);
    L.arms.rotation.set(Math.atan2(dz, dy), 0, 0);
  }

  // The rack standing, by its pins as [{n, x, z}].
  function standRack(L, list) {
    for (let i = 0; i < 10; i++) hidePin(L, i);
    for (const p of list) putPin(L, p.n - 1, p.x, p.z, 0, 1, 0, 0, 0);
  }
  function freshRack(L, lift) {
    SPOTS.forEach((s, k) => putPin(L, k, s.x, s.z, 0, 1, 0, lift, 0));
  }

  function deckAt(L, state, turn, t) {
    if (!state || !turn) {
      standRack(L, SPOTS.map((s, k) => ({ n: k + 1, x: s.x, z: s.z })));
      placeSetter(L, cycleAt(-1, false));
    } else {
      const res = turn.result;
      if (!res || t < turn.release) {
        standRack(L, turn.pins);
        placeSetter(L, cycleAt(-1, false));
      } else if (t < turn.impact) {
        for (let i = 0; i < 10; i++) hidePin(L, i);
        for (const rp of res.pins) drawPin(L, rp, t - turn.release, null);
        placeSetter(L, cycleAt(-1, false));
      } else {
        const u = Math.min(t - turn.impact, SETTLE_MS);
        const nxt = state.turns[turn.i + 1] ?? state.next;
        const respot = Boolean(nxt && nxt.pins.length < 10 && nxt.player === turn.player);
        const c = cycleAt(u, respot);
        for (let i = 0; i < 10; i++) hidePin(L, i);
        const ms = t - turn.release;
        for (const rp of res.pins) drawPin(L, rp, ms, c);
        // A fresh rack comes down on the table.
        if (c.fresh) freshRack(L, c.lift);
        placeSetter(L, c);
      }
    }
    L.pins.instanceMatrix.needsUpdate = true;
    L.blob.instanceMatrix.needsUpdate = true;
  }

  /* ---- the ball ---- */

  function rollBall(L, state, turn, t) {
    const now = L.ballNow;
    for (const b of L.laneBalls) if (b) b.visible = false;
    L.ballBlob.visible = false;
    now.vis = false;
    if (!state || !turn || !turn.result || t < turn.release) return;
    const res = turn.result;
    const tau = t - turn.release;
    const bp = pathAt(res.ballPath, tau);
    if (bp.y < -0.1 || bp.z > PIT_Z + 0.34) return;
    const b = ballOf(L, L.laneBalls, turn.player);
    b.visible = true;
    b.position.copy(v3(bp.x, bp.y, bp.z));
    const tr = trackOf(turn);
    const f = clamp(tau / PIN_SAMPLE_MS, 0, tr.n - 1);
    const i = Math.min(tr.n - 2, Math.floor(f));
    _q.set(tr.q[i * 4], tr.q[i * 4 + 1], tr.q[i * 4 + 2], tr.q[i * 4 + 3]);
    _q2.set(tr.q[i * 4 + 4], tr.q[i * 4 + 5], tr.q[i * 4 + 6], tr.q[i * 4 + 7]);
    b.quaternion.copy(_q.slerp(_q2, f - i));
    now.x = bp.x;
    now.y = bp.y;
    now.z = bp.z;
    now.vis = true;
    // Its shade on the lane, while it is on it.
    if (bp.y > 0.02) {
      L.ballBlob.visible = true;
      L.ballBlob.position.copy(v3(bp.x, 0.004, bp.z));
      L.ballBlob.scale.set(0.34, 1, 0.3);
    }
  }

  // The last ball thrown, rolling out of the hood and onto the rack when it
  // comes back (the house balls waiting there are part of the lane's fixed
  // furniture).
  function returnBalls(L, state, turn, t) {
    for (const b of L.rackBalls) if (b) b.visible = false;
    if (!state || !turn) return;
    let player = -1;
    let u = 1e9;
    if (turn.result && t >= turn.impact + RETURN_BACK) {
      player = turn.player;
      u = t - turn.impact - RETURN_BACK;
    } else if (turn.i > 0) {
      const prev = state.turns[turn.i - 1];
      if (prev && !(prev.player === turn.player && t >= turn.start + 400)) player = prev.player;
    }
    if (player < 0) return;
    const rest = RACK_REST[2];
    const exit = -2.25;
    const s = clamp(u / (RETURN_DONE - RETURN_BACK));
    const z = lerp(exit, rest, 1 - (1 - s) * (1 - s));
    // A small bounce as it settles against the others.
    const hop = u < 1e8 ? Math.max(0, Math.sin(clamp((u - 330) / 160) * Math.PI)) * 0.012 * (1 - clamp((u - 330) / 160)) : 0;
    const b = ballOf(L, L.rackBalls, player);
    b.visible = true;
    b.position.copy(v3(RETURN_X, RACK_Y + 0.107 + hop, z));
    b.quaternion.setFromAxisAngle(X_AXIS, (exit - z) / BALL_R + 0.8);
  }

  /* ---- the rails ---- */

  // The rails are up for a ball if that ball's bowler has the gutter guide
  // (turn.cond.bumpers: each player's own). When it differs from the ball
  // before, they rise or sink while the camera glides back for the intro.
  function bumperRails(L, state, turn, t) {
    let lift = 0;
    if (turn) {
      const on = Boolean(turn.cond?.bumpers);
      lift = on ? 1 : 0;
      const prev = turn.i > 0 ? state.turns[turn.i - 1] : null;
      const was = prev ? Boolean(prev.cond?.bumpers) : false;
      if (on !== was) {
        const u = (t - turn.start - (on ? 150 : 100)) / (on ? 900 : 700);
        lift = on ? back(u) : 1 - smooth(u);
      }
    }
    const y = lerp(-0.2, 0.04, lift);
    const hits = turn?.result?.events;
    for (let k = 0; k < 2; k++) {
      const s = k ? 1 : -1;
      let nudge = 0;
      if (hits && turn.release !== undefined) {
        const ms = t - turn.release;
        for (const e of hits) {
          if (e.kind !== "bumper" || e.side !== s) continue;
          const d = ms - e.ms;
          if (d >= 0 && d < 400) nudge += Math.min(0.022, 0.003 + e.speed * 0.004) * Math.exp(-d / 70) * Math.cos(d * 0.045);
        }
      }
      // Game +x is three's -x: the right rail is at three -x.
      L.rails.setMatrixAt(k, _m4.makeTranslation(-s * (BUMPER_X + railW / 2 + nudge), y, 0));
    }
    L.rails.instanceMatrix.needsUpdate = true;
    L.rails.visible = y > -0.19;
  }

  /* ---- the monitor ---- */

  function scoreboard(L, src, t) {
    const { state, turn } = src;
    const g = L.g;
    if (!state) {
      if (L.boardAt !== -9) {
        L.boardAt = -9;
        drawBoard(g, 1024, 576, { scores: [0, 0], frames: [[], []], totals: [[], []] }, 10, null);
        L.screenTex.needsUpdate = true;
      }
      return;
    }
    let board = null;
    let at = -1;
    for (let k = state.turns.length - 1; k >= 0; k--) {
      if (state.turns[k].impact <= t) {
        board = state.turns[k].board;
        at = k;
        break;
      }
    }
    const count = { short: 3, standard: 5, long: 10 }[state.settings.length] ?? 10;
    const live = state.over && !turn ? null : turn;
    const player = live ? live.player : -1;
    const frame = live ? live.frame : -1;
    const lane = src.lane ?? -1;
    const names = src.names ?? null;
    if (at === L.boardAt && player === L.boardPlayer && frame === L.boardFrame && count === L.boardCount && lane === L.boardLane && names === L.boardNames) return;
    L.boardAt = at;
    L.boardPlayer = player;
    L.boardFrame = frame;
    L.boardCount = count;
    L.boardLane = lane;
    L.boardNames = names;
    if (!board) {
      const n = state.settings.players?.length ?? 2;
      board = { scores: Array(n).fill(0), frames: Array.from({ length: n }, () => []), totals: Array.from({ length: n }, () => []), count };
    }
    drawBoard(g, 1024, 576, board, board.count ?? count, live, lane >= 0 ? `LANE ${lane + 1}` : "", names);
    L.screenTex.needsUpdate = true;
  }

  // One lane at game time t.
  function stepSet(L, src, t) {
    const { state, turn } = src;
    L.turn = turn;
    L.t = t;
    deckAt(L, state, turn, t);
    rollBall(L, state, turn, t);
    returnBalls(L, state, turn, t);
    bumperRails(L, state, turn, t);
    scoreboard(L, src, t);
  }

  /* ---- the hand ---- */

  function handBall(info) {
    const { state, t, turn } = info;
    for (const g of held) g.visible = false;
    if (!state || !turn || (info.phase !== "intro" && info.phase !== "aim")) return;
    if (turn.release !== undefined && t >= turn.release) return;
    const g = held[turn.player % held.length];
    const a = info.aim && !info.aim.none ? info.aim : null;
    const ax = a ? a.x : turn.result?.thrown?.x ?? 0;
    const ang = a ? a.angle : turn.result?.thrown?.angle ?? 0;
    const pw = a?.pulling ? a.power / 1000 : 0;
    const hook = a ? a.hook : turn.result?.thrown?.hook ?? 0;
    const depth = 1.7;
    const tanV = Math.tan((overlay.camera.fov * Math.PI) / 360);
    const halfH = depth * tanV;
    const halfW = halfH * aspect;
    // Rises into view in the intro, sways a little while held.
    const rise = 1 - smooth((t - turn.start) / 750);
    const sway = Math.sin(t * 0.0021) * 0.004;
    const sx = (ax / MAX_X) * halfW * 0.6 + ang * halfW * 0.5;
    const sy = -halfH * (0.6 + 0.04 * pw + rise * 0.7) + sway;
    // Screen right is three's -x.
    g.position.set(-sx, sy, depth + pw * 0.14);
    _v.set(0, 0.55, -0.83).normalize();
    g.quaternion.setFromUnitVectors(Y_AXIS, _v);
    _q.setFromAxisAngle(_v, hook * 0.7 + t * 0.00004);
    g.quaternion.premultiply(_q);
    _q.setFromAxisAngle(Z_AXIS, ang * 1.6);
    g.quaternion.premultiply(_q);
    g.visible = true;
  }

  /* ---- the lights that move ---- */

  // The pools of light down the lane, and the blacklights, stand over the
  // lane that is looked at, wherever the camera is on its way to it.
  function focusLights(gx) {
    pools.forEach((p) => {
      p.position.x = -gx;
      p.target.position.x = -gx;
    });
    blacklight.position.x = -gx;
    blacklight2.position.x = -gx;
  }

  // The light that follows the ball and the one over the deck, over the lane
  // on show.
  function movingLights(L) {
    const now = L.ballNow;
    const bz = now.vis ? clamp(now.z, 0.2, HEAD_Z + 1) : 0.5;
    const bx = now.vis ? now.x : 0;
    follow.target.position.copy(v3(L.gx + bx, 0, bz));
    follow.position.set(-(L.gx + bx) + 0.9, 4.2, bz - 1.3);
    follow.target.updateMatrixWorld();
    deck.position.set(-L.gx + 0.1, 1.5, HEAD_Z - 0.55);
    deck.target.position.set(-L.gx, 0, HEAD_Z + 0.4);
    deck.target.updateMatrixWorld();
  }

  /* ---- the frame ---- */

  // Low graphics draws the alley far more cheaply: no clearcoat on the
  // lane and the fittings (the lacquer's second layer of light is most of a
  // frame's cost on a slow device), one pool of light down the lane instead
  // of three, and the blacklights only when they are on. A light switched
  // off still costs every pixel, so it is taken out of the scene instead.
  let lastHigh = null;
  function lightsFor(hi) {
    pools.forEach((p, k) => (p.visible = hi || k === 1));
    pools[1].intensity = (dusk ? 3 : 14) * (hi ? 1 : 1.6);
    blacklight.visible = dusk;
    blacklight2.visible = dusk && hi;
  }
  function qualityFor(hi) {
    lastHigh = hi;
    scene.traverse((o) => {
      const list = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of list) {
        if (!m.isMeshPhysicalMaterial) continue;
        m.userData.clearcoat ??= m.clearcoat;
        m.clearcoat = hi ? m.userData.clearcoat : 0;
        m.needsUpdate = true;
      }
    });
    lightsFor(hi);
    decor.geometry = hi ? pinGeos.mid.geo : pinGeos.low.geo;
  }

  // The camera's lane: it eases from one to the next over VIEW_MS.
  let camX = 0;
  let camFrom = 0;
  let camTo = 0;
  let camAt = 0;
  let camSet = false;
  function easeView(gx) {
    const now = performance.now();
    if (!camSet) {
      camSet = true;
      camX = camFrom = camTo = gx;
      return;
    }
    if (gx !== camTo) {
      camFrom = camX;
      camTo = gx;
      camAt = now;
    }
    const u = (now - camAt) / VIEW_MS;
    camX = u >= 1 ? camTo : lerp(camFrom, camTo, smooth(u));
  }

  // The match's lanes in the hall: `liveFrom` and `liveCount` (see
  // layoutSlots), the lane on show.
  let viewSet = null;
  function update(info) {
    const hi = isHigh();
    if (hi !== lastHigh) qualityFor(hi);
    // Without the real shadows, the soft shade under the pins is darker.
    blobMat.opacity = shadowsOn() ? 0.55 : 0.85;
    // A party's lanes fill the middle of the hall; any other match is on the
    // middle lane.
    const lanes = info.lanes?.length ? info.lanes : null;
    const n = lanes ? Math.min(lanes.length, MAX_LIVE) : 1;
    const from = lanes ? (SLOTS - n) >> 1 : MID;
    layoutSlots(from, n);
    let view = 0;
    if (lanes) for (let j = 0; j < n; j++) if (lanes[j].lane === info.view) view = j;
    for (let j = 0; j < n; j++) {
      const L = sets[j] ?? makeSet();
      if (L.slot !== from + j) {
        L.slot = from + j;
        L.gx = laneX(L.slot);
        L.root.position.x = -L.gx;
      }
      L.lane = lanes ? lanes[j].lane : 0;
      L.root.visible = true;
      if (L.view !== (j === view) || L.hi !== hi) setDetail(L, hi, j === view);
      stepSet(L, lanes ? lanes[j] : info, info.t);
    }
    for (let j = n; j < sets.length; j++) sets[j].root.visible = false;
    viewSet = sets[view];
    easeView(viewSet.gx);
    focusLights(camX);
    placeCamera(info);
    handBall(info);
    movingLights(viewSet);
    mirror.u.uMirrorK.value = hi ? (dusk ? 0.5 : 0.3) : 0;
  }

  function resize(w, h) {
    aspect = w / h;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    overlay.camera.aspect = aspect;
    overlay.camera.fov = clamp(40 + (aspect < 1 ? (1 - aspect) * 30 : 0), 40, 62);
    // On a tall screen the view is tipped down, the ceiling is not the point.
    BOWLER[4] = 0.25 - Math.max(0, 1 - aspect) * 5.5;
    overlay.camera.updateProjectionMatrix();
  }

  /* ---- the other lanes, live in their tiles ---- */

  // Each frame, before the main picture, scene.js asks the world to
  // beforeRender(info). Here that draws one or two of info.minis (the 2D
  // canvases the game made for the other lanes) from a camera set up behind
  // the foul line of their lane, looking down it at the pins, the way a
  // broadcast would. It is drawn straight into the corner of the WebGL
  // canvas, copied into the tile's canvas in the same moment (the canvas's
  // picture is gone once the frame is shown), and then the corner is the
  // main picture's again, which draws over all of it. No post-processing, no
  // mirror, no real shadows. The tiles take turns, each at about 10 times a
  // second, and fewer when the frames are already slow.
  const mini = {
    cam: new THREE.PerspectiveCamera(20, 1, 0.5, 60),
    cursor: 0,
    last: new WeakMap(),
    ema: 16,
    tick: 0,
    view: new THREE.Vector4(),
    scissor: new THREE.Vector4(),
  };
  // A light over the pin deck for the tiles: the one over the main lane draws
  // shadows, whose maps are for the lane on show, so it is put out for them.
  const miniDeck = new THREE.SpotLight(0xfff0d8, 4.2, 0, 0.8, 0.9, 2);
  miniDeck.visible = false;
  scene.add(miniDeck, miniDeck.target);

  function drawMini(entry, hi) {
    const cv = entry.canvas;
    const cw = cv.width | 0;
    const ch = cv.height | 0;
    if (cw < 4 || ch < 4 || cv.getClientRects().length === 0) return false;
    let L = null;
    for (const s of sets) if (s.root.visible && s.lane === entry.lane) L = s;
    const g2 = cv.getContext("2d");
    if (!L || !g2) return false;
    renderer.getDrawingBufferSize(_size);
    // Drawn a little larger than its tile on High, and shrunk by the copy.
    let rw = cw * (hi ? MINI_SCALE.high : MINI_SCALE.low);
    let rh = ch * (hi ? MINI_SCALE.high : MINI_SCALE.low);
    const fit = Math.min(1, _size.x / rw, _size.y / rh);
    rw = Math.max(8, Math.round(rw * fit));
    rh = Math.max(8, Math.round(rh * fit));
    // Its camera: back by the foul line and high, a long lens that is panned
    // and zoomed the way a broadcast camera is: on the pin deck while the
    // bowler aims, onto the ball from the moment it is let go, following it
    // down the lane, and back to the pins as it nears them. A function of the
    // ball and the clock alone, so a replay can scrub.
    const cam = mini.cam;
    const aspect = rw / rh;
    const now = L.ballNow;
    let w = 0;
    if (now.vis && L.turn?.release !== undefined) w = smooth((L.t - L.turn.release) / 250) * (1 - smooth((now.z - 8) / 9));
    const tx = lerp(0, now.x, w);
    const tz = lerp(HEAD_Z - 0.3, now.z, w);
    const ty = lerp(0.25, 0.12, w);
    const dist = Math.hypot(tz + 4.5, 2.7 - ty);
    // About two metres of height in the picture, and never less than three
    // across: the ball and the lane stay in view, the pins are big.
    const fov = Math.max(3, (2 * Math.atan(Math.max(MINI_HALF_H / dist, MINI_HALF_W / dist / aspect)) * 180) / Math.PI);
    if (cam.aspect !== aspect || Math.abs(cam.fov - fov) > 1e-3) {
      cam.aspect = aspect;
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    cam.position.set(-L.gx, 2.7, -4.5);
    cam.lookAt(-(L.gx + tx), ty, tz);
    cam.updateMatrixWorld();
    const pr = renderer.getPixelRatio();
    const vw = rw / pr;
    const vh = rh / pr;
    renderer.getViewport(mini.view);
    renderer.getScissor(mini.scissor);
    const test = renderer.getScissorTest();
    const clear = renderer.autoClear;
    const auto = renderer.shadowMap.autoUpdate;
    const before = renderer.getRenderTarget();
    const k = mirror.u.uMirrorK.value;
    follow.visible = false;
    deck.visible = false;
    miniDeck.visible = true;
    miniDeck.intensity = dusk ? 2.6 : 4.2;
    miniDeck.color.set(dusk ? 0xb8b0ff : 0xfff0d8);
    miniDeck.position.set(-L.gx + 0.1, 1.5, HEAD_Z - 0.55);
    miniDeck.target.position.set(-L.gx, 0, HEAD_Z + 0.4);
    focusLights(L.gx);
    mirror.u.uMirrorK.value = 0;
    let ok = true;
    try {
      renderer.setRenderTarget(null);
      renderer.setViewport(0, 0, vw, vh);
      renderer.setScissor(0, 0, vw, vh);
      renderer.setScissorTest(true);
      renderer.autoClear = true;
      renderer.shadowMap.autoUpdate = false;
      renderer.render(scene, cam);
      // WebGL's rows count up from the bottom, the canvas's down from the top.
      g2.imageSmoothingQuality = "high";
      g2.drawImage(renderer.domElement, 0, _size.y - rh, rw, rh, 0, 0, cw, ch);
    } catch (err) {
      console.error(err);
      ok = false;
    } finally {
      renderer.setViewport(mini.view);
      renderer.setScissor(mini.scissor);
      renderer.setScissorTest(test);
      renderer.autoClear = clear;
      renderer.shadowMap.autoUpdate = auto;
      renderer.setRenderTarget(before);
      follow.visible = true;
      deck.visible = true;
      miniDeck.visible = false;
      focusLights(camX);
      mirror.u.uMirrorK.value = k;
    }
    return ok;
  }

  function beforeRender(info) {
    const list = info.minis;
    if (!renderer || !list?.length || !viewSet) return;
    const hi = isHigh();
    // Slow frames shed the tiles first: one at a time, then every other frame.
    mini.ema += ((info.dt || 16) - mini.ema) * 0.1;
    if (mini.ema > 90 && mini.tick++ % 2) return;
    const per = hi && mini.ema < 45 ? MINI_PER_FRAME.high : MINI_PER_FRAME.low;
    const every = (hi ? MINI_EVERY.high : MINI_EVERY.low) * (mini.ema < 45 ? 1 : 1.6);
    const now = performance.now();
    const start = mini.cursor;
    let done = 0;
    for (let k = 0; k < list.length && done < per; k++) {
      const entry = list[(start + k) % list.length];
      if (!entry?.canvas || now - (mini.last.get(entry.canvas) ?? -1e9) < every) continue;
      if (drawMini(entry, hi)) {
        mini.last.set(entry.canvas, now);
        mini.cursor = (start + k + 1) % list.length;
        done++;
      }
    }
  }

  /* ---- the aim, drawn over the lane ---- */

  const text = (g, str, x, y, size) => {
    g.font = `bold ${size}px ${FONT}`;
    g.lineWidth = 4;
    g.strokeStyle = "rgba(20,26,22,0.8)";
    g.fillStyle = "#ffffff";
    g.strokeText(str, x, y);
    g.fillText(str, x, y);
  };

  function ink(g, info) {
    if (info.phase !== "aim" || !info.aim || info.aim.none) return false;
    const a = info.aim;
    const sn = Math.sin(a.angle);
    const cs = Math.cos(a.angle);
    // Not while the camera is still gliding to the lane.
    const gx = viewSet?.gx ?? 0;
    if (Math.abs(camX - gx) > 0.02) return false;
    const start = project(gx + a.x, 0.01, RELEASE_Z);
    if (!start) return false;
    // The dotted line along the angle.
    let drew = false;
    g.lineCap = "round";
    for (let d = 0.2; d < 6.5; d += 0.28) {
      const p = project(gx + a.x + sn * d, 0.01, RELEASE_Z + cs * d);
      if (!p) break;
      const fade = 1 - d / 7.2;
      const r = 4.2 * (0.55 + 0.45 * fade);
      g.fillStyle = `rgba(20,26,22,${0.75 * fade})`;
      g.beginPath();
      g.arc(p.x, p.y, r + 2, 0, TAU);
      g.fill();
      g.fillStyle = `rgba(255,255,255,${0.9 * fade})`;
      g.beginPath();
      g.arc(p.x, p.y, r, 0, TAU);
      g.fill();
      drew = true;
    }
    // Where the ball will be let go.
    const glow = g.createRadialGradient(start.x, start.y, 0, start.x, start.y, 26);
    glow.addColorStop(0, "rgba(255,255,255,0.75)");
    glow.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = glow;
    g.beginPath();
    g.arc(start.x, start.y, 26, 0, TAU);
    g.fill();
    g.fillStyle = PLAYER_CSS[(info.turn?.player ?? 0) % PLAYER_CSS.length];
    g.strokeStyle = "#ffffff";
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(start.x, start.y, 7, 0, TAU);
    g.fill();
    g.stroke();
    if (a.pulling) {
      const { width, height } = stageSize();
      const bw = Math.min(260, width * 0.5);
      const bx = width / 2 - bw / 2;
      const by = height - 28;
      g.fillStyle = "rgba(20,26,22,0.6)";
      g.fillRect(bx - 3, by - 3, bw + 6, 16);
      const fill = clamp(a.power / 1000);
      const grad = g.createLinearGradient(bx, 0, bx + bw, 0);
      grad.addColorStop(0, "#58d68d");
      grad.addColorStop(0.6, "#f4d03f");
      grad.addColorStop(1, "#e74c3c");
      g.fillStyle = grad;
      g.fillRect(bx, by, bw * fill, 10);
      g.strokeStyle = "#ffffff";
      g.lineWidth = 1.5;
      g.strokeRect(bx - 1, by - 1, bw + 2, 12);
      // The hook: a curved arrow bending towards the way it will curl.
      const hook = clamp(a.hook, -1, 1);
      const cx = width / 2;
      const cy = by - 26;
      g.lineWidth = 5;
      g.strokeStyle = "rgba(20,26,22,0.8)";
      g.beginPath();
      g.moveTo(cx - 34, cy);
      g.lineTo(cx + 34, cy);
      g.stroke();
      g.lineWidth = 2.5;
      g.strokeStyle = "rgba(255,255,255,0.5)";
      g.stroke();
      if (Math.abs(hook) > 0.04) {
        const dirn = Math.sign(hook);
        const len = 34 * Math.abs(hook);
        g.strokeStyle = "rgba(20,26,22,0.85)";
        g.lineWidth = 6;
        g.beginPath();
        g.moveTo(cx, cy);
        g.quadraticCurveTo(cx + dirn * len * 0.6, cy + 0, cx + dirn * len, cy - 14 * Math.abs(hook));
        g.stroke();
        g.strokeStyle = "#ffffff";
        g.lineWidth = 3;
        g.stroke();
        g.fillStyle = "#ffffff";
        g.beginPath();
        const tx = cx + dirn * len;
        const ty = cy - 14 * Math.abs(hook);
        g.moveTo(tx + dirn * 9, ty);
        g.lineTo(tx - dirn * 2, ty - 8);
        g.lineTo(tx - dirn * 2, ty + 8);
        g.closePath();
        g.fill();
      }
      g.textAlign = "center";
      g.textBaseline = "middle";
      text(g, `${Math.round(a.power / 10)}%`, cx, by - 46, 14);
    }
    return drew;
  }

  setMode(false);
  resize(1, 1);
  return { scene, camera, overlay, update, beforeRender, resize, setMode, ink, module: bowling };
}

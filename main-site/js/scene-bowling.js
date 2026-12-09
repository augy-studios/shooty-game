// The bowling alley: a regulation ten-pin lane, lit from the ceiling the
// way a real house is, with six more lanes beside it, a masking unit over
// the pin deck, and a pinsetter that sweeps the deadwood into the pit and
// puts the pins back after every ball. Everything is indoors: no sun, no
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

const PLAYER = [0xe2464f, 0x1f8fd6];
const PLAYER_CSS = ["#e2464f", "#1f8fd6"];
const HOUSE = [0x2f9a72, 0xe58a2b];
const FONT = 'Jua, "Segoe UI", Arial, sans-serif';

const TAU = Math.PI * 2;
const IN = 0.0254;
// Lane centre to lane centre, and the lanes drawn either side of ours.
const PITCH = 2.224;
const LANES = [-3, -2, -1, 0, 1, 2, 3];
// Where the approach starts, the wall behind the seats, the ceiling, and
// the side walls of the hall.
const FLOOR_Z = -4.6;
const BACK_Z = -9.8;
const CEIL = 3.9;
const WALL_X = 3.5 * PITCH + 0.9;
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
function ballTexture(hex, seed) {
  const base = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl);
  return tex(1024, 512, (g, w, h) => {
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

function drawBoard(g, w, h, board, count, cur) {
  const grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, "#0b1233");
  grd.addColorStop(1, "#1d0f40");
  g.fillStyle = grd;
  g.fillRect(0, 0, w, h);
  g.textBaseline = "middle";
  g.textAlign = "left";
  g.fillStyle = "#ffffff";
  g.font = `bold 40px ${FONT}`;
  g.fillText("uwuShooty LANES", 30, 40);
  g.textAlign = "right";
  g.fillStyle = "#ffe14d";
  g.font = `bold 34px ${FONT}`;
  g.fillText(cur ? `FRAME ${cur.frame + 1}` : "READY", w - 30, 40);
  const x0 = 24;
  const y0 = 82;
  const nameW = 120;
  const cell = (w - x0 * 2 - nameW) / (count + 0.6);
  const rowH = (h - y0 - 22) / 2;
  for (let p = 0; p < 2; p++) {
    const y = y0 + p * rowH;
    const active = cur && cur.player === p;
    g.fillStyle = PLAYER_CSS[p];
    g.globalAlpha = active ? 1 : 0.7;
    g.fillRect(x0, y + 4, nameW - 8, rowH - 12);
    g.globalAlpha = 1;
    g.fillStyle = "#ffffff";
    g.textAlign = "center";
    g.font = `bold 40px ${FONT}`;
    g.fillText(`P${p + 1}`, x0 + (nameW - 8) / 2, y + rowH * 0.32);
    g.font = `bold 54px ${FONT}`;
    g.fillText(String(board.scores[p]), x0 + (nameW - 8) / 2, y + rowH * 0.7);
    for (let k = 0; k < count; k++) {
      const last = k === count - 1;
      const cw = last ? cell * 1.6 : cell;
      const cx = x0 + nameW + k * cell;
      const hot = active && cur.frame === k;
      g.fillStyle = hot ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.06)";
      g.fillRect(cx + 2, y + 4, cw - 4, rowH - 12);
      g.strokeStyle = hot ? PLAYER_CSS[p] : "#3c4585";
      g.lineWidth = hot ? 5 : 2;
      g.strokeRect(cx + 2, y + 4, cw - 4, rowH - 12);
      const f = board.frames[p][k] ?? [];
      const mk = marks(f, last);
      const nb = last ? 3 : 2;
      const bw = Math.min(46, cw / (nb + 0.6));
      g.font = `bold ${Math.round(bw * 0.78)}px ${FONT}`;
      for (let j = 0; j < nb; j++) {
        const bx = cx + cw - 6 - (nb - j) * bw;
        g.strokeStyle = "#5a63b0";
        g.lineWidth = 2;
        g.strokeRect(bx, y + 10, bw, bw);
        if (mk[j]) {
          g.fillStyle = mk[j] === "X" || mk[j] === "/" ? "#ffe14d" : "#ffffff";
          g.fillText(mk[j], bx + bw / 2, y + 10 + bw * 0.54);
        }
      }
      const total = board.totals[p][k];
      if (total !== undefined) {
        g.fillStyle = "#ffffff";
        g.font = `bold ${Math.round(Math.min(cw * 0.46, 58))}px ${FONT}`;
        g.fillText(String(total), cx + cw / 2, y + rowH * 0.74);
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

// A merged lump of flat shapes lying on the lane: arrows, dots, spots.
function mergeGeos(list) {
  const pos = [];
  const nor = [];
  for (const g of list) {
    const n = g.index ? g.toNonIndexed() : g;
    pos.push(...n.attributes.position.array);
    nor.push(...n.attributes.normal.array);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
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
function pinGeometry(radial) {
  const raw = [
    [0, 2.031], [0.75, 2.828], [2.25, 3.906], [3.375, 4.51], [4.5, 4.766], [5.875, 4.52], [7.25, 3.705],
    [8.625, 2.67], [9.375, 2.261], [10, 1.797], [10.875, 1.9], [11.75, 2.2], [12.5, 2.473], [13.5, 2.547],
  ];
  const curve = new THREE.CatmullRomCurve3(raw.map(([h, d]) => new THREE.Vector3((d / 2) * IN, h * IN, 0)), false, "centripetal");
  const pts = [new THREE.Vector2(0, 0), new THREE.Vector2(PIN_BASE_R * 0.9, 0)];
  for (const p of curve.getPoints(90)) pts.push(new THREE.Vector2(p.x, p.y));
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
      const m = new THREE.Mesh(boxGeo(WALL_X - 3.5 * PITCH + 0.02, 0.12, END_Z, s * (3.5 * PITCH + (WALL_X - 3.5 * PITCH) / 2), -0.06, END_Z / 2), cappingMat);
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
    for (const x of [-5.4, -2.7, 0, 2.7, 5.4]) sofa(x, BACK_Z + 0.55, Math.abs(x) % 5.4 < 0.1 ? seat2Mat : seatMat);
    for (const x of [-3.6, 0, 3.6]) {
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
        .replace("#include <project_vertex>", "#include <project_vertex>\nvMirror = uMirrorMat * modelMatrix * vec4( transformed, 1.0 );");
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

  /* ---- one lane ---- */

  const laneGeos = {
    a: flat(LANE_HALF * 2, 0, 4.88, 0, 4),
    b: flat(LANE_HALF * 2, 4.88, OIL_Z, 0, 4),
    c: flat(LANE_HALF * 2, OIL_Z, PIT_Z, 0, 4),
  };
  const gutterGeo = gutterGeometry();
  const markGeo = laneMarks();

  function buildLane() {
    const g = new THREE.Group();
    const add = (geo, mat, { cast = false, receive = true, floor = false } = {}) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = cast;
      m.receiveShadow = receive;
      m.userData.floor = floor;
      g.add(m);
      return m;
    };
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
      add(boxGeo(0.07, 0.42, PIT_Z + 1.5 - (HEAD_Z - 0.75), s * (KICKBACK_X + 0.035), 0.21, (HEAD_Z - 0.75 + PIT_Z + 1.5) / 2), kickMat, { cast: false });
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
    return g;
  }
  const laneProto = buildLane();

  /* ---- pins ---- */

  const { geo: pinGeo, pts: pinPts } = pinGeometry(renderer ? 24 : 12);
  const LIFT = liftTable(pinPts);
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

  // The other lanes, each with its rack standing.
  for (const k of LANES) {
    if (k === 0) continue;
    const lane = laneProto.clone();
    lane.position.x = -k * PITCH;
    scene.add(lane);
  }
  const mainLane = laneProto.clone();
  scene.add(mainLane);
  {
    const neighbours = LANES.filter((k) => k !== 0);
    const inst = new THREE.InstancedMesh(pinGeo, pinMat, neighbours.length * 10);
    const m4 = new THREE.Matrix4();
    let i = 0;
    for (const k of neighbours) for (const s of SPOTS) inst.setMatrixAt(i++, m4.makeTranslation(-(k * PITCH + s.x), 0, s.z));
    inst.receiveShadow = false;
    inst.castShadow = false;
    scene.add(inst);
  }

  const pinMesh = new THREE.InstancedMesh(pinGeo, pinMat, 10);
  pinMesh.frustumCulled = false;
  pinMesh.castShadow = true;
  pinMesh.receiveShadow = true;
  scene.add(pinMesh);
  const blobTex = blobTexture();
  const blobMat = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.8, polygonOffset: true, polygonOffsetFactor: -2 });
  const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const pinBlob = new THREE.InstancedMesh(blobGeo, blobMat, 10);
  pinBlob.frustumCulled = false;
  pinBlob.renderOrder = 1;
  scene.add(pinBlob);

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
    const hide = [hall, pinBlob, ballBlob, ...mirror.floors];
    for (const o of hide) o.visible = false;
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
    for (const o of hide) o.visible = true;
    mirror.busy = false;
  }
  scene.onBeforeRender = renderMirror;
  scene.traverse((o) => o.userData.floor && mirror.floors.push(o));

  /* ---- the ball ---- */

  const ballGeo = new THREE.SphereGeometry(BALL_R, 56, 36);
  const holeGeo = new THREE.CircleGeometry(1, 20);
  const holeMat = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.55, side: THREE.DoubleSide });
  const ballMats = [];
  function ballMaterial(hex, seed) {
    const m = new THREE.MeshPhysicalMaterial({
      map: ballTexture(hex, seed),
      roughness: 0.2,
      clearcoat: 1,
      clearcoatRoughness: 0.025,
      envMapIntensity: 1.3,
    });
    moody(m, 0x000000, new THREE.Color(hex).multiplyScalar(0.22).getHex(), "emissive");
    ballMats.push(m);
    return m;
  }
  const mats = [...PLAYER, ...HOUSE].map((c, i) => ballMaterial(c, 90 + i * 17));
  // A ball: the sphere with its holes, the three of them discs on its skin.
  // Its holes face +y, so the group turns them where they should go.
  function makeBall(material) {
    const grp = new THREE.Group();
    const inner = new THREE.Group();
    inner.rotation.z = Math.PI / 2;
    const sphere = new THREE.Mesh(ballGeo, material);
    sphere.castShadow = true;
    inner.add(sphere);
    for (const h of HOLES) {
      const u = h.u / 1024;
      const v = h.v / 512;
      const dir = new THREE.Vector3(-Math.cos(u * TAU) * Math.sin(v * Math.PI), Math.cos(v * Math.PI), Math.sin(u * TAU) * Math.sin(v * Math.PI));
      const disc = new THREE.Mesh(holeGeo, holeMat);
      const r = h.r * 0.00066;
      disc.scale.setScalar(r * 0.92);
      disc.position.copy(dir).multiplyScalar(BALL_R * Math.cos(Math.asin(r / BALL_R)) + 0.00005);
      disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      inner.add(disc);
    }
    grp.add(inner);
    grp.visible = false;
    return grp;
  }
  const laneBalls = [0, 1].map((p) => makeBall(mats[p]));
  const rackBalls = [0, 1].map((p) => makeBall(mats[p]));
  const houseBalls = [0, 1].map((p) => makeBall(mats[2 + p]));
  scene.add(...laneBalls, ...rackBalls, ...houseBalls);
  const ballBlob = new THREE.Mesh(blobGeo, blobMat);
  ballBlob.renderOrder = 1;
  ballBlob.visible = false;
  scene.add(ballBlob);

  /* ---- the pinsetter ---- */

  const sweep = new THREE.Group();
  const sweepBar = new THREE.Mesh(new THREE.BoxGeometry(KICKBACK_X * 2 + 0.16, 0.2, 0.05), steelMat);
  sweepBar.castShadow = true;
  const sweepEdge = new THREE.Mesh(new THREE.BoxGeometry(KICKBACK_X * 2 + 0.16, 0.025, 0.055), std({ color: 0xd8452c, roughness: 0.5 }));
  sweepEdge.position.y = -0.092;
  const sweepTop = new THREE.Mesh(new THREE.BoxGeometry(KICKBACK_X * 2 + 0.16, 0.02, 0.06), std({ color: 0xe8b32e, roughness: 0.5 }));
  sweepTop.position.y = 0.09;
  sweep.add(sweepBar, sweepEdge, sweepTop);
  scene.add(sweep);
  const armGeo = new THREE.BoxGeometry(0.045, 1, 0.045);
  const arms = [-1, 1].map((s) => {
    const a = new THREE.Mesh(armGeo, steelMat);
    a.castShadow = true;
    a.userData.side = s;
    scene.add(a);
    return a;
  });
  const table = new THREE.Group();
  {
    const plate = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.06, 1.0), steelMat);
    plate.position.set(0, 0, HEAD_Z + 0.395);
    plate.castShadow = true;
    table.add(plate);
    const cupGeo = new THREE.CylinderGeometry(0.046, 0.052, 0.2, 16);
    const cupMat = std({ color: 0x1d2027, roughness: 0.5, metalness: 0.5 });
    for (const s of SPOTS) {
      const cup = new THREE.Mesh(cupGeo, cupMat);
      cup.position.set(-s.x, -0.14, s.z);
      cup.castShadow = true;
      table.add(cup);
    }
    for (const sx of [-0.5, 0.5]) {
      const rod = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.4, 0.06), steelMat);
      rod.position.set(sx, 1.2, HEAD_Z + 0.395);
      table.add(rod);
    }
  }
  table.position.y = TABLE_UP;
  scene.add(table);

  /* ---- the guide: bumper rails ---- */

  const { geo: railGeo, w: railW } = railGeometry();
  const railTexture0 = railTexture("#e43d4f");
  const railMat = new THREE.MeshPhysicalMaterial({ map: railTexture0, roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.2, envMapIntensity: 0.9 });
  moody(railMat, 0x000000, 0x1b2a6a, "emissive");
  const rails = [-1, 1].map((s) => {
    const m = new THREE.Mesh(railGeo, railMat);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData.side = s;
    m.visible = false;
    scene.add(m);
    return m;
  });

  /* ---- the ball return ---- */

  const returnGroup = new THREE.Group();
  {
    const hoodMatBlue = new THREE.MeshPhysicalMaterial({ color: 0x2457c5, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05, side: THREE.DoubleSide });
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.72, 2.45), std({ color: 0xcfd3da, roughness: 0.4, metalness: 0.1 }));
    base.position.set(0, 0.36, -2.925);
    base.castShadow = true;
    base.receiveShadow = true;
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.04, 2.5), std({ color: 0x2b2f38, roughness: 0.35, metalness: 0.5 }));
    top.position.set(0, 0.74, -2.925);
    const hood = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 14, 0, Math.PI, 0, Math.PI / 2), hoodMatBlue);
    hood.scale.set(0.3, 0.27, 0.62);
    hood.position.set(0, 0.76, -2.2);
    hood.castShadow = true;
    const dark = new THREE.Mesh(new THREE.CircleGeometry(1, 24, 0, Math.PI), std({ color: 0x050505, roughness: 0.9, side: THREE.DoubleSide }));
    dark.rotation.x = -Math.PI / 2;
    dark.scale.set(0.3, 0.62, 1);
    dark.position.set(0, 0.762, -2.2);
    returnGroup.add(base, top, hood);
    for (const sx of [-0.058, 0.058]) {
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1.7, 10), steelMat);
      rail.rotation.x = Math.PI / 2;
      rail.position.set(sx, RACK_Y, -3.2);
      rail.castShadow = true;
      returnGroup.add(rail);
    }
    const stop = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.04), steelMat);
    stop.position.set(0, RACK_Y + 0.05, -4.07);
    returnGroup.add(stop);
  }
  returnGroup.position.copy(v3(RETURN_X, 0, 0));
  scene.add(returnGroup);

  /* ---- the monitor ---- */

  const screenCanvas = document.createElement("canvas");
  screenCanvas.width = 1024;
  screenCanvas.height = 576;
  const screenTex = new THREE.CanvasTexture(screenCanvas);
  screenTex.colorSpace = THREE.SRGBColorSpace;
  screenTex.anisotropy = 8;
  const screenMat = new THREE.MeshBasicMaterial({ map: screenTex });
  screenMat.color.setRGB(1.15, 1.15, 1.15);
  const idleTex = idleScreen();
  const idleMat = new THREE.MeshBasicMaterial({ map: idleTex });
  idleMat.color.setRGB(1.2, 1.2, 1.2);
  const monitors = [];
  for (const k of LANES) {
    const grp = new THREE.Group();
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.98, 0.1), std({ color: 0x0c0d12, roughness: 0.4, metalness: 0.5 }));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.9), k === 0 ? screenMat : idleMat);
    face.rotation.y = Math.PI;
    face.position.z = -0.052;
    grp.add(bezel, face);
    for (const sx of [-0.6, 0.6]) {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, CEIL - 3.2, 8), steelMat);
      rod.position.set(sx, (CEIL - 3.2) / 2 + 0.49, 0.02);
      grp.add(rod);
    }
    grp.position.copy(v3(k * PITCH, 3.0, 3.4));
    grp.rotation.x = 0.16;
    scene.add(grp);
    monitors.push(grp);
  }

  /* ---- the ball in hand ---- */

  const held = PLAYER.map((c, p) => {
    const g = makeBall(ballMaterial(c, 90 + p * 17));
    g.visible = false;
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
    screenMat.color.setRGB(...(dusk ? [1.5, 1.5, 1.5] : [1.15, 1.15, 1.15]));
    for (const m of [mapleMat, pineMat, deckMat, approachMat]) m.color.set(dusk ? 0x8a7aa8 : 0xffffff);
  }

  /* ---- scratch ---- */

  const _m4 = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _q2 = new THREE.Quaternion();
  const _v = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const _one = new THREE.Vector3(1, 1, 1);
  const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const X_AXIS = new THREE.Vector3(1, 0, 0);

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

  /* ---- the deck ---- */

  // Puts pin slot i where it is: base (x, z) on the deck, tipped towards
  // (ux, uz) by reach, lifted by `up`. vis=false hides it.
  function putPin(i, x, z, ux, uz, reach, up, yFloor) {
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
    pinMesh.setMatrixAt(i, _m4.compose(_v, _q, _one));
    // Its shade on the deck, stretched along the way it has fallen.
    const len = 0.17 + reach * 0.95;
    const mid = reach * 0.5;
    const fade = clamp(1 - up * 1.8);
    if (fade <= 0.01 || yFloor < -0.01) pinBlob.setMatrixAt(i, _zero);
    else {
      _v.set(-(x + ux * mid), 0.004, z + uz * mid);
      _q.setFromAxisAngle(Y_AXIS, Math.atan2(-uz, -ux));
      _v2.set(len * fade, 1, (0.17 + 0.04 * s) * fade);
      pinBlob.setMatrixAt(i, _m4.compose(_v, _q, _v2));
    }
  }
  function hidePin(i) {
    pinMesh.setMatrixAt(i, _zero);
    pinBlob.setMatrixAt(i, _zero);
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
  function drawPin(rp, ms, cyc) {
    const P = pinAt(rp, ms);
    const i = rp.n - 1;
    if (P.pit) {
      const dt = (ms - pitStart(rp)) / 1000;
      if (dt > 0.45 || cyc) return hidePin(i);
      // Over the edge: it falls into the pit.
      const reach = Math.max(P.reach, PIN_REACH * 0.7);
      return putPin(i, P.x, P.z + 0.55 * dt, P.ux, P.uz, reach, -4.9 * dt * dt, 0);
    }
    const standing = P.reach < 0.002;
    if (!cyc) {
      const xm = P.x + P.ux * P.reach * 0.5;
      return putPin(i, P.x, P.z, P.ux, P.uz, P.reach, 0, surfaceY(Math.abs(xm)));
    }
    // The settle: kept pins ride the table, the rest are swept away.
    if (cyc.respot && rp.up) return putPin(i, P.x, P.z, 0, 1, 0, cyc.lift, 0);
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
    if (drop < -0.5 || zc > PIT_Z + 0.34) return hidePin(i);
    return putPin(i, P.x, z, ux, uz, reach, drop, surfaceY(Math.abs(xm)));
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

  function placeSetter(c) {
    sweep.position.copy(v3(0, c.sweepY, c.sweepZ));
    table.position.y = c.tableY;
    // The arms from the bar's ends up to their pivots over the deck.
    for (const a of arms) {
      const sx = a.userData.side * (KICKBACK_X + 0.06);
      const dy = 2.9 - c.sweepY;
      const dz = HEAD_Z + 0.25 - c.sweepZ;
      const len = Math.hypot(dy, dz);
      a.scale.y = len;
      a.position.set(sx, c.sweepY + dy / 2, c.sweepZ + dz / 2);
      a.rotation.set(Math.atan2(dz, dy), 0, 0);
    }
  }

  // The rack standing, by its pins as [{n, x, z}].
  function standRack(list) {
    for (let i = 0; i < 10; i++) hidePin(i);
    for (const p of list) putPin(p.n - 1, p.x, p.z, 0, 1, 0, 0, 0);
  }
  function freshRack(lift) {
    SPOTS.forEach((s, k) => putPin(k, s.x, s.z, 0, 1, 0, lift, 0));
  }

  function deckAt(info) {
    const { state, t, turn } = info;
    if (!state || !turn) {
      standRack(SPOTS.map((s, k) => ({ n: k + 1, x: s.x, z: s.z })));
      placeSetter(cycleAt(-1, false));
      return;
    }
    const res = turn.result;
    if (!res || t < turn.release) {
      standRack(turn.pins);
      placeSetter(cycleAt(-1, false));
    } else if (t < turn.impact) {
      for (let i = 0; i < 10; i++) hidePin(i);
      for (const rp of res.pins) drawPin(rp, t - turn.release, null);
      placeSetter(cycleAt(-1, false));
    } else {
      const u = Math.min(t - turn.impact, SETTLE_MS);
      const nxt = state.turns[turn.i + 1] ?? state.next;
      const respot = Boolean(nxt && nxt.pins.length < 10 && nxt.player === turn.player);
      const c = cycleAt(u, respot);
      for (let i = 0; i < 10; i++) hidePin(i);
      const ms = t - turn.release;
      for (const rp of res.pins) drawPin(rp, ms, c);
      // A fresh rack comes down on the table.
      if (c.fresh) freshRack(c.lift);
      placeSetter(c);
    }
    pinMesh.instanceMatrix.needsUpdate = true;
    pinBlob.instanceMatrix.needsUpdate = true;
  }

  /* ---- the ball ---- */

  const ballNow = { x: 0, y: BALL_R, z: RELEASE_Z, vis: false, qi: 0 };
  function laneBall(info) {
    const { state, t, turn } = info;
    for (const b of laneBalls) b.visible = false;
    ballBlob.visible = false;
    ballNow.vis = false;
    if (!state || !turn || !turn.result || t < turn.release) return;
    const res = turn.result;
    const tau = t - turn.release;
    const bp = pathAt(res.ballPath, tau);
    if (bp.y < -0.1 || bp.z > PIT_Z + 0.34) return;
    const b = laneBalls[turn.player];
    b.visible = true;
    b.position.copy(v3(bp.x, bp.y, bp.z));
    const tr = trackOf(turn);
    const f = clamp(tau / PIN_SAMPLE_MS, 0, tr.n - 1);
    const i = Math.min(tr.n - 2, Math.floor(f));
    _q.set(tr.q[i * 4], tr.q[i * 4 + 1], tr.q[i * 4 + 2], tr.q[i * 4 + 3]);
    _q2.set(tr.q[i * 4 + 4], tr.q[i * 4 + 5], tr.q[i * 4 + 6], tr.q[i * 4 + 7]);
    b.quaternion.copy(_q.slerp(_q2, f - i));
    ballNow.x = bp.x;
    ballNow.y = bp.y;
    ballNow.z = bp.z;
    ballNow.vis = true;
    // Its shade on the lane, while it is on it.
    if (bp.y > 0.02) {
      ballBlob.visible = true;
      ballBlob.position.copy(v3(bp.x, 0.004, bp.z));
      ballBlob.scale.set(0.34, 1, 0.3);
    }
  }

  // The balls waiting on the return: two house balls, and the last one
  // thrown, rolling out of the hood and onto the rack when it comes back.
  function returnBalls(info) {
    const { state, t, turn } = info;
    for (const b of rackBalls) b.visible = false;
    const place = (b, z, y, qx) => {
      b.visible = true;
      b.position.copy(v3(RETURN_X, y, z));
      b.quaternion.setFromAxisAngle(X_AXIS, qx);
    };
    for (let k = 0; k < 2; k++) {
      houseBalls[k].visible = true;
      houseBalls[k].position.copy(v3(RETURN_X, RACK_Y + 0.107, RACK_REST[k]));
      houseBalls[k].quaternion.setFromAxisAngle(X_AXIS, k * 2.1 + 0.4);
    }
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
    place(rackBalls[player], z, RACK_Y + 0.107 + hop, (exit - z) / BALL_R + 0.8);
  }

  /* ---- the rails ---- */

  function bumperRails(info) {
    const { state, t, turn } = info;
    const on = Boolean(turn?.cond?.bumpers ?? state?.settings?.bumpers);
    let lift = on ? 1 : 0;
    if (on && (!turn || turn.i === 0)) lift = turn ? back((t - 150) / 900) : 0;
    const y = lerp(-0.2, 0.04, lift);
    const hits = turn?.result?.events;
    for (const r of rails) {
      const s = r.userData.side;
      let nudge = 0;
      if (hits && turn.release !== undefined) {
        const ms = t - turn.release;
        for (const e of hits) {
          if (e.kind !== "bumper" || e.side !== s) continue;
          const d = ms - e.ms;
          if (d >= 0 && d < 400) nudge += Math.min(0.022, 0.003 + e.speed * 0.004) * Math.exp(-d / 70) * Math.cos(d * 0.045);
        }
      }
      r.visible = y > -0.19;
      // Game +x is three's -x: the right rail is at three -x.
      r.position.set(-s * (BUMPER_X + railW / 2 + nudge), y, 0);
    }
  }

  /* ---- the monitor ---- */

  let boardKey = "";
  function scoreboard(info) {
    const { state, t, turn } = info;
    if (!state) {
      if (boardKey !== "idle") {
        boardKey = "idle";
        const g = screenCanvas.getContext("2d");
        drawBoard(g, 1024, 576, { scores: [0, 0], frames: [[], []], totals: [[], []] }, 10, null);
        screenTex.needsUpdate = true;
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
    const key = `${at}|${live ? `${live.player}.${live.frame}` : "-"}|${count}`;
    if (key === boardKey) return;
    boardKey = key;
    if (!board) board = { scores: [0, 0], frames: [[], []], totals: [[], []], count };
    drawBoard(screenCanvas.getContext("2d"), 1024, 576, board, board.count ?? count, live);
    screenTex.needsUpdate = true;
  }

  /* ---- the hand ---- */

  function handBall(info) {
    const { state, t, turn } = info;
    held[0].visible = false;
    held[1].visible = false;
    if (!state || !turn || (info.phase !== "intro" && info.phase !== "aim")) return;
    if (turn.release !== undefined && t >= turn.release) return;
    const g = held[turn.player];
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
    _q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), ang * 1.6);
    g.quaternion.premultiply(_q);
    g.visible = true;
  }

  /* ---- the lights that move ---- */

  function movingLights() {
    const bz = ballNow.vis ? clamp(ballNow.z, 0.2, HEAD_Z + 1) : 0.5;
    const bx = ballNow.vis ? ballNow.x : 0;
    follow.target.position.copy(v3(bx, 0, bz));
    follow.position.set(-bx + 0.9, 4.2, bz - 1.3);
    follow.target.updateMatrixWorld();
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
  }

  function update(info) {
    if (isHigh() !== lastHigh) qualityFor(isHigh());
    // Without the real shadows, the soft shade under the pins is darker.
    blobMat.opacity = shadowsOn() ? 0.55 : 0.85;
    placeCamera(info);
    deckAt(info);
    laneBall(info);
    returnBalls(info);
    bumperRails(info);
    scoreboard(info);
    handBall(info);
    movingLights();
    mirror.u.uMirrorK.value = isHigh() ? (dusk ? 0.5 : 0.3) : 0;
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
    const start = project(a.x, 0.01, RELEASE_Z);
    if (!start) return false;
    // The dotted line along the angle.
    let drew = false;
    g.lineCap = "round";
    for (let d = 0.2; d < 6.5; d += 0.28) {
      const p = project(a.x + sn * d, 0.01, RELEASE_Z + cs * d);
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
    g.fillStyle = PLAYER_CSS[info.turn?.player ?? 0];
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
  return { scene, camera, overlay, update, resize, setMode, ink, module: bowling };
}

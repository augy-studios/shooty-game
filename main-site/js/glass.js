// Liquid glass: what is glass here. js/liquid-glass.js draws it over the
// game's canvas; chat, toasts and the update bar lie over other DOM, so
// js/glass-page.js bends the real page for them. Off on Low graphics.

import { createLiquidGlass } from "./liquid-glass.js";
import { startGlass } from "./glass-page.js";
import { getSettings, onSettings } from "./settings.js";

const MODALS = ["boardModal", "settingsModal", "themeModal"];

export function initGlass(stage) {
  startGlass({
    lens: [".chat-btn", ".chat-panel", ".toast", ".update-notice"],
    shapes: false,
    chosen: { get: () => getSettings().quality, on: onSettings },
  });
  const glass = createLiquidGlass({
    source: () => stage,
    layers: [
      {
        host: "body",
        z: 1,
        select: ".brand, .scoreboard, .lane-board, .turn-banner, .hud-chips .chip, #backLaneChip, .callout, "
          + ".play-controls .round-btn, .tray-tab, .tray .glass-btn, .sheet",
      },
      // Inside each backdrop, over its dimming and under its panel.
      ...MODALS.map((id) => ({ host: `#${id}`, z: -1, select: ".modal", blocks: true })),
    ],
    merge: [".tray"],
    maxDpr: 1.5,
    governor: true,
  });
  const follow = (s) => glass.setEnabled(s.quality !== "low");
  onSettings(follow);
  follow(getSettings());
  return glass;
}

// Size and position of the panel. Windows cannot resize or maximize transparent
// windows by itself, so the app does it.

export const PANEL = { width: 1240, height: 760 };
export const PANEL_MIN = { width: 720, height: 520 };
// How much of the title bar must stay reachable.
const REACH = { x: 200, y: 60 };

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const size = (value, min, max) => Math.min(max, Math.max(min, value));

export function centerPanel(area) {
  const width = Math.min(PANEL.width, area.width);
  const height = Math.min(PANEL.height, area.height);
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  };
}

/** Keeps the panel usable after a drag, or when a monitor was removed. */
export function fitPanel(bounds, area) {
  const width = Math.round(size(bounds.width, PANEL_MIN.width, area.width));
  const height = Math.round(size(bounds.height, PANEL_MIN.height, area.height));
  return {
    x: Math.round(clamp(bounds.x, area.x + REACH.x - width, area.x + area.width - REACH.x)),
    y: Math.round(clamp(bounds.y, area.y, area.y + area.height - REACH.y)),
    width,
    height,
  };
}

/** `edge` has the sides being pulled, such as "e" or "nw". The others stay still. */
export function resizePanel(bounds, edge, dx, dy) {
  let { x, y, width, height } = bounds;
  if (edge.includes("e")) width = Math.max(PANEL_MIN.width, width + dx);
  if (edge.includes("s")) height = Math.max(PANEL_MIN.height, height + dy);
  if (edge.includes("w")) {
    width = Math.max(PANEL_MIN.width, width - dx);
    x = bounds.x + bounds.width - width;
  }
  if (edge.includes("n")) {
    height = Math.max(PANEL_MIN.height, height - dy);
    y = bounds.y + bounds.height - height;
  }
  return { x, y, width, height };
}

/** Panel that leaves the maximized state with the cursor still on its title bar. */
export function restoreUnder(cursor, area, { width, height }) {
  const ratio = (cursor.x - area.x) / area.width;
  return { x: Math.round(cursor.x - width * ratio), y: area.y, width, height };
}

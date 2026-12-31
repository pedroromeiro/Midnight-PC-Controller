// Where the collapsed window goes. The person drags the orb, so its box is what
// is stored; the window also holds the caption, on the side with more room.

export const ORB_WINDOW = { width: 460, height: 240 };
const BOX = { width: 206, height: 200 };
const TOP = (ORB_WINDOW.height - BOX.height) / 2;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Box of the orb inside the window, given the side of the screen it is on. */
export function orbBox(bounds, side) {
  return { x: side === "left" ? bounds.x : bounds.x + ORB_WINDOW.width - BOX.width, y: bounds.y + TOP };
}

export function cornerBox(area, corner) {
  return {
    x: corner === "left" ? area.x : area.x + area.width - BOX.width,
    y: area.y + area.height - BOX.height - TOP,
  };
}

/** Keeps the whole orb inside the area and picks the side for the caption. */
export function placeOrb(box, area) {
  const x = Math.round(clamp(box.x, area.x, area.x + area.width - BOX.width));
  const y = Math.round(clamp(box.y, area.y, area.y + area.height - BOX.height));
  const side = x + BOX.width / 2 < area.x + area.width / 2 ? "left" : "right";
  return {
    box: { x, y },
    side,
    bounds: { ...ORB_WINDOW, x: side === "left" ? x : x + BOX.width - ORB_WINDOW.width, y: y - TOP },
  };
}

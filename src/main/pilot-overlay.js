// Click-through always-on-top Pilot visual overlay (Floating AI Cursor + Target-Lock Brackets
// + Top-Center Pilot Status Pill) ported from OpenUltron (pilot_cursor.py + pilot_pill.py).
// Implemented natively as a single transparent Electron BrowserWindow for crisp 60fps HiDPI rendering!

import path from "node:path";
import { BrowserWindow, screen } from "electron";

const HIDE_AFTER_DONE_MS = 2400;

export class PilotOverlay {
  #window = null;
  #origin;
  #preload;
  #hideTimer = null;
  #ready = false;
  #queue = [];
  enabled = true;
  accent = "#ff3b3b";

  constructor({ origin, preload }) {
    this.#origin = origin;
    this.#preload = preload;
  }

  #ensureWindow() {
    if (this.#window && !this.#window.isDestroyed()) return this.#window;
    const display = screen.getPrimaryDisplay();
    const { x, y, width, height } = display.bounds;
    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      alwaysOnTop: true,
      webPreferences: {
        preload: this.#preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true, { forward: false });
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.once("did-finish-load", () => {
      this.#ready = true;
      for (const msg of this.#queue.splice(0)) win.webContents.send("ui", msg);
    });
    win.on("closed", () => {
      this.#window = null;
      this.#ready = false;
    });
    void win.loadURL(`${this.#origin}/pilot-overlay.html`);
    this.#window = win;
    return win;
  }

  #send(payload) {
    const win = this.#ensureWindow();
    if (!win.isVisible()) {
      const display = screen.getPrimaryDisplay();
      win.setBounds(display.bounds);
      win.setAlwaysOnTop(true, "screen-saver");
      win.showInactive();
    }
    if (this.#ready) win.webContents.send("ui", payload);
    else this.#queue.push(payload);
  }

  push(event) {
    if (!this.enabled) return;
    clearTimeout(this.#hideTimer);
    const display = screen.getPrimaryDisplay();
    this.#send({
      type: "pilot",
      ...event,
      accent: this.accent,
      originX: display.bounds.x,
      originY: display.bounds.y,
    });
    if (event.phase === "done" || event.phase === "halted") {
      this.#hideTimer = setTimeout(() => this.hide(), HIDE_AFTER_DONE_MS);
    }
  }

  hide() {
    clearTimeout(this.#hideTimer);
    if (!this.#window || this.#window.isDestroyed()) return;
    if (this.#ready) this.#window.webContents.send("ui", { type: "pilot", phase: "idle" });
    this.#window.hide();
  }

  close() {
    clearTimeout(this.#hideTimer);
    if (this.#window && !this.#window.isDestroyed()) this.#window.destroy();
    this.#window = null;
  }
}

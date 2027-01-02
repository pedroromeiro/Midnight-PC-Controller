// Privacy-first foreground application usage tracker ported from OpenUltron (app_tracker.py).
// Samples foreground executable name every 5s via Hands.cs (NEVER stores window titles!).
// Pauses automatically after 120s of user inactivity.

import { createStore } from "./store.js";

const SAMPLE_MS = 5000;
const IDLE_CUTOFF_MS = 120_000;
const KEEP_DAYS = 14;

const FRIENDLY = {
  msedge: "Edge",
  chrome: "Chrome",
  brave: "Brave",
  firefox: "Firefox",
  opera: "Opera",
  vivaldi: "Vivaldi",
  code: "VS Code",
  cursor: "Cursor",
  windowsterminal: "Terminal",
  powershell: "PowerShell",
  pwsh: "PowerShell",
  cmd: "Prompt de Comando",
  explorer: "Explorador de Arquivos",
  spotify: "Spotify",
  discord: "Discord",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  slack: "Slack",
  teams: "Teams",
  notion: "Notion",
  obsidian: "Obsidian",
  notepad: "Bloco de Notas",
  winword: "Word",
  excel: "Excel",
  powerpnt: "PowerPoint",
  steam: "Steam",
  obs64: "OBS Studio",
  vlc: "VLC",
  figma: "Figma",
};

const IGNORED = new Set(["", "lockapp", "searchhost", "startmenuexperiencehost", "shellexperiencehost", "idle", "system"]);

const todayKey = (date = new Date()) => date.toISOString().slice(0, 10);

export function formatMinutes(seconds) {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return `${Math.round(seconds)} s`;
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}min` : `${h}h`;
}

export class AppTracker {
  #store;
  #hands;
  #timer = null;
  #sampling = false;

  constructor(file, { hands }) {
    this.#store = createStore(file);
    this.#hands = hands;
  }

  start() {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.#sample(), SAMPLE_MS);
    this.#timer.unref?.();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  async #sample() {
    if (this.#sampling) return;
    this.#sampling = true;
    try {
      const info = await this.#hands.ask("foreground").catch(() => null);
      if (!info || info.idleMs > IDLE_CUTOFF_MS) return;
      const raw = String(info.process ?? "").toLowerCase();
      if (IGNORED.has(raw)) return;
      const label = FRIENDLY[raw] ?? info.process;
      const day = todayKey();
      const days = this.#store.get("days", {});
      const bucket = days[day] ?? {};
      bucket[label] = (bucket[label] ?? 0) + SAMPLE_MS / 1000;
      days[day] = bucket;
      // Prune old days
      const keys = Object.keys(days).sort();
      while (keys.length > KEEP_DAYS) delete days[keys.shift()];
      this.#store.set("days", days);
    } finally {
      this.#sampling = false;
    }
  }

  report(numDays = 1) {
    const count = Math.max(1, Math.min(KEEP_DAYS, Number(numDays) || 1));
    const days = this.#store.get("days", {});
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - (count - 1));
    const minKey = todayKey(cutoff);

    const totals = new Map();
    for (const [day, apps] of Object.entries(days)) {
      if (day < minKey) continue;
      for (const [name, secs] of Object.entries(apps ?? {})) {
        totals.set(name, (totals.get(name) ?? 0) + secs);
      }
    }
    const ranked = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([name, seconds]) => ({ name, seconds, formatted: formatMinutes(seconds) }));

    if (!ranked.length) return { apps: [], summary: "Ainda não há tempo de uso registrado." };
    const period = count === 1 ? "hoje" : `nos últimos ${count} dias`;
    const summary = `Apps mais usados ${period}: ${ranked.slice(0, 5).map((a) => `${a.name} (${a.formatted})`).join(", ")}.`;
    return { apps: ranked, summary };
  }
}

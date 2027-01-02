// Talks to midnight-hands.exe, which reads and controls Windows programs.
// Emits "event" for out-of-band Pilot/target notifications without interrupting request/reply pairing.

import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// A frozen program can hold a reading forever. Then this process is replaced.
const LIMIT_MS = { do: 120000 };
const DEFAULT_LIMIT_MS = 30000;
const CANCEL_MS = 2500;

export class Hands extends EventEmitter {
  #child = null;
  #pending = new Map();
  #nextId = 1;

  constructor(file) {
    super();
    this.file = file;
  }

  #start() {
    if (this.#child) return this.#child;
    const child = spawn(this.file, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const ended = (message) => {
      if (this.#child !== child) return;
      this.#child = null;
      for (const settle of this.#pending.values()) settle({ ok: false, error: message });
      this.#pending.clear();
    };
    child.on("error", (err) => ended(`O controle do Windows não abriu: ${err.message}`));
    child.on("exit", () => ended("O programa não respondeu ao controle do Windows. Pode haver um aviso aberto nele."));
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.event) {
        this.emit("event", msg);
        return;
      }
      const { id, ...reply } = msg;
      this.#pending.get(id)?.(reply);
      this.#pending.delete(id);
    });
    return (this.#child = child);
  }

  /** Resolves to { ok, value } or { ok: false, error }. */
  send(command, args = {}) {
    return new Promise((resolve) => {
      const id = this.#nextId++;
      const timer = setTimeout(() => this.#restart(), LIMIT_MS[command] ?? DEFAULT_LIMIT_MS);
      this.#pending.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.#start().stdin.write(JSON.stringify({ ...args, command, id }) + "\n");
    });
  }

  async ask(command, args) {
    const { ok, value, error } = await this.send(command, args);
    if (!ok) throw new Error(error);
    return value;
  }

  #restart() {
    this.#child?.kill();
  }

  /** Stops the sequence that is running before its next step. */
  cancel() {
    const waiting = [...this.#pending.keys()];
    if (!waiting.length) return;
    this.#child?.stdin.write('{"command":"cancel"}\n');
    setTimeout(() => {
      if (waiting.some((id) => this.#pending.has(id))) this.#restart();
    }, CANCEL_MS).unref();
  }

  close() {
    this.#child?.stdin.end();
    this.#child = null;
  }
}

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { Updater } from "../src/main/updater.js";

class Engine extends EventEmitter {
  active = true;
  calls = [];
  found = { isUpdateAvailable: true, updateInfo: { version: "2.0.0" } };
  isUpdaterActive() {
    return this.active;
  }
  async checkForUpdates() {
    this.calls.push("check");
    if (this.found instanceof Error) throw this.found;
    return this.found;
  }
  async downloadUpdate() {
    this.calls.push("download");
    this.emit("download-progress", { percent: 41.7 });
  }
  quitAndInstall(...options) {
    this.calls.push(["install", ...options]);
  }
}

function create(changes = {}) {
  const engine = Object.assign(new Engine(), changes);
  const updater = new Updater(engine);
  const steps = [];
  updater.on("change", ({ step, percent }) => steps.push(percent ? `${step} ${percent}` : step));
  return { engine, updater, steps };
}

test("baixa a versão nova uma vez só e instala em silêncio, reabrindo o programa", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, updater, steps } = create();
  assert.deepEqual(await Promise.all([updater.prepare(), updater.prepare()]), [true, true]);
  assert.equal(await updater.prepare(), true);
  updater.install();
  assert.equal(engine.calls.length, 2);
  t.mock.timers.tick(3000);
  assert.deepEqual(engine.calls, ["check", "download", ["install", true, true]]);
  assert.deepEqual(steps, ["checking", "downloading", "downloading 41", "ready", "installing"]);
  assert.equal(updater.status.version, "2.0.0");
});

test("não baixa nada quando já está na versão mais recente ou fora do instalador", async () => {
  const current = create({ found: { isUpdateAvailable: false } });
  assert.equal(await current.updater.prepare(), false);
  assert.equal(current.updater.status.step, "current");
  assert.deepEqual(current.engine.calls, ["check"]);

  const source = create({ active: false });
  assert.equal(await source.updater.prepare(), false);
  assert.equal(source.updater.status.step, "unavailable");
  assert.deepEqual(source.engine.calls, []);
});

test("explica a falha e aceita tentar de novo", async () => {
  const { engine, updater } = create({ found: new Error("net::ERR_INTERNET_DISCONNECTED") });
  assert.equal(await updater.prepare(), false);
  assert.match(updater.status.problem, /internet/);
  engine.emit("error", new Error("repetido"));
  engine.found = Object.assign(new Error("Cannot find latest.yml"), { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
  await updater.prepare();
  assert.match(updater.status.problem, /não tem os arquivos/);
  engine.found = { isUpdateAvailable: true, updateInfo: { version: "2.0.0" } };
  assert.equal(await updater.prepare(), true);
});

test("procura sozinho e só instala com tudo parado e a opção ligada", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { engine, updater } = create();
  let [enabled, quiet, installs] = [false, false, 0];
  updater.watch({ isEnabled: () => enabled, isQuiet: () => quiet, onQuiet: () => installs++ });
  t.mock.timers.tick(30_000);
  assert.deepEqual(engine.calls, []);
  enabled = true;
  t.mock.timers.tick(4 * 60 * 60_000);
  await updater.prepare();
  assert.deepEqual(engine.calls, ["check", "download"]);
  t.mock.timers.tick(60_000);
  assert.equal(installs, 0);
  quiet = true;
  t.mock.timers.tick(60_000);
  assert.equal(installs, 1);
  updater.close();
});

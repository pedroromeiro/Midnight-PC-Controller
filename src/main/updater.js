// Finds new releases on GitHub and installs them.

import { EventEmitter } from "node:events";

const FIRST_CHECK_MS = 20_000;
const CHECK_MS = 4 * 60 * 60_000;
const QUIET_CHECK_MS = 60_000;
// Time to read that the window is about to disappear.
const NOTICE_MS = 2500;

function explain(err) {
  const text = `${err.code ?? ""} ${err.message}`;
  if (/net::|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN/.test(text)) return "Não consegui falar com o GitHub. Confira a internet e tente de novo.";
  if (/CHANNEL_FILE_NOT_FOUND|LATEST_VERSION_NOT_FOUND|NO_PUBLISHED_VERSIONS/.test(text)) {
    return "A versão que está no GitHub não tem os arquivos de atualização automática.";
  }
  if (/checksum mismatch/.test(text)) return "O arquivo baixado chegou com defeito e foi descartado. Tente de novo.";
  return `A atualização falhou: ${err.message.split("\n")[0].slice(0, 200)}`;
}

/** Emits "change" with the status: { step, version, percent, problem }. */
export class Updater extends EventEmitter {
  #engine;
  #preparing = null;
  #timers = [];

  constructor(engine) {
    super();
    this.#engine = engine;
    this.status = { step: engine.isUpdaterActive() ? "idle" : "unavailable" };
    engine.logger = null;
    engine.autoDownload = false;
    engine.on("download-progress", ({ percent }) => this.#set({ ...this.status, percent: Math.floor(percent) }));
    // Without a listener, Node would treat it as a crash.
    engine.on("error", (err) => {
      if (this.status.step === "installing") this.#set({ step: "failed", problem: explain(err) });
    });
  }

  set installOnQuit(active) {
    this.#engine.autoInstallOnAppQuit = active;
  }

  #set(status) {
    this.status = status;
    this.emit("change", status);
  }

  /** Resolves true when a newer version is ready to be installed. */
  prepare() {
    this.#preparing ??= this.#prepare().finally(() => (this.#preparing = null));
    return this.#preparing;
  }

  async #prepare() {
    if (["ready", "installing"].includes(this.status.step)) return true;
    if (this.status.step === "unavailable") return false;
    try {
      this.#set({ step: "checking" });
      const found = await this.#engine.checkForUpdates();
      if (!found?.isUpdateAvailable) {
        this.#set({ step: "current" });
        return false;
      }
      const { version } = found.updateInfo;
      this.#set({ step: "downloading", version, percent: 0 });
      await this.#engine.downloadUpdate();
      this.#set({ step: "ready", version });
      return true;
    } catch (err) {
      this.#set({ step: "failed", problem: explain(err) });
      return false;
    }
  }

  /** Closes the app, installs without asking anything and opens it again. */
  install() {
    this.#set({ step: "installing", version: this.status.version });
    setTimeout(() => this.#engine.quitAndInstall(true, true), NOTICE_MS);
  }

  /** Looks for releases by itself, and calls `onQuiet` when one could be installed. */
  watch({ isEnabled, isQuiet, onQuiet }) {
    const look = () => isEnabled() && void this.prepare();
    this.#timers = [
      setTimeout(look, FIRST_CHECK_MS),
      setInterval(look, CHECK_MS),
      setInterval(() => {
        if (isEnabled() && this.status.step === "ready" && isQuiet()) onQuiet();
      }, QUIET_CHECK_MS),
    ];
  }

  close() {
    this.#timers.forEach(clearInterval);
  }
}

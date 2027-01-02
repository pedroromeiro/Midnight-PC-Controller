// The OpenCode that ships with the app. It has its own folders and password, so
// it never mixes with an OpenCode the person may already use.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { openCodeConfig } from "./ai.js";
import { instructionAttachments } from "./attachments.js";

const START_TIMEOUT_MS = 40000;

const MEMORY = {
  "perfil.md": "# Perfil do usuário\n\n- Fala português do Brasil.\n",
  "notas.md": "# Notas\n",
};

const ADHD_PROMPT = `# Modo Foco (TDAH)

- Comece sempre pela resposta principal ou próxima ação imediata.
- Use no máximo 3 frases curtas e diretas.
- Se a tarefa for grande, proponha apenas o primeiro passo de cada vez.
- Evite blocos longos de texto; se o assunto mudar, dê um lembrete gentil do foco anterior se relevante.`;

export function personalInstructions(settings, folders = {}, memorySection = "", attachments = []) {
  const name = settings.get("user.name").trim();
  const city = settings.get("user.city")?.trim?.() ?? "";
  const extra = settings.get("ai.instructions").trim();
  const adhd = Boolean(settings.get("ai.adhd"));
  const parts = [];
  if (name) {
    parts.push(
      `# Como chamar o usuário\n\nChame o usuário de "${name}", mesmo que o perfil traga outro nome. Use com naturalidade, de vez em quando, e não em toda frase.`,
    );
  }
  if (city) {
    parts.push(`# Cidade padrão\n\nA cidade do usuário é "${city}". Use-a quando ele perguntar sobre o tempo sem citar outra cidade.`);
  }
  // Knowing them saves the model a trip to the terminal just to ask.
  const places = Object.entries(folders).map(([label, folder]) => `- ${label}: ${folder}`);
  if (places.length) parts.push(`# Pastas do usuário\n\n${places.join("\n")}`);
  if (memorySection) parts.push(memorySection);
  if (adhd) parts.push(ADHD_PROMPT);
  if (extra) parts.push(`# Preferências do usuário para o seu comportamento\n\n${extra}`);
  if (attachments.length) {
    const files = attachments.map((item) =>
      item.kind === "text"
        ? `## ${item.name}\n\n${item.text}`
        : `## ${item.name}\n\nArquivo anexado pelo usuário, guardado em \`${item.path}\`. Quando precisar do conteúdo dele, abra esse arquivo com as suas ferramentas.`,
    );
    parts.push(`# Arquivos anexados às instruções\n\n${files.join("\n\n")}`);
  }
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

export class Backend {
  #child = null;
  #starting = null;

  constructor({ settings, resources, dataDir, node, pairingFile, folders, apiUrl = "", apiToken = "", memorySection = () => "" }) {
    Object.assign(this, { settings, resources, dataDir, node, pairingFile, folders, apiUrl, apiToken, memorySection });
    this.agentDir = path.join(dataDir, "agent");
    this.folder = path.join(dataDir, "engine");
    this.configDir = path.join(this.folder, "config");
  }

  /** Changes to this file are picked up without a restart, except for the key. */
  writeConfig() {
    const { settings, resources, node, agentDir, pairingFile, apiUrl, apiToken } = this;
    fs.mkdirSync(path.join(agentDir, "memory"), { recursive: true });
    for (const [name, content] of Object.entries(MEMORY)) {
      const file = path.join(agentDir, "memory", name);
      if (!fs.existsSync(file)) fs.writeFileSync(file, content);
    }
    const mem = typeof this.memorySection === "function" ? this.memorySection() : "";
    fs.writeFileSync(path.join(agentDir, "instructions.md"), personalInstructions(settings, this.folders, mem, instructionAttachments(agentDir)));
    const copy = (from, to) => {
      const target = path.join(this.configDir, to);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, fs.readFileSync(path.join(resources, "agent", from)));
    };
    copy("midnight.md", "agents/midnight.md");
    copy("plugins/utf8.js", "plugins/utf8.js");
    const config = openCodeConfig({ settings, node, resources, agentDir, pairingFile, apiUrl, apiToken });
    fs.writeFileSync(path.join(this.configDir, "opencode.json"), JSON.stringify(config, null, 2));
  }

  /** Starts the server if needed and returns { baseUrl, password }. */
  start() {
    this.#starting ??= this.#launch().catch((err) => {
      this.#starting = null;
      throw err;
    });
    return this.#starting;
  }

  async #launch() {
    this.writeConfig();
    const password = randomBytes(32).toString("hex");
    const folder = (name) => path.join(this.folder, name);
    const child = spawn(
      path.join(this.resources, "vendor", "midnight-engine.exe"),
      ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"],
      {
        cwd: this.agentDir,
        windowsHide: true,
        // With --stdio the server ends when this pipe closes, even if the app crashes.
        stdio: ["pipe", "pipe", "ignore"],
        env: {
          ...process.env,
          MIDNIGHT_PROVIDER_KEY: this.settings.key(this.settings.get("ai.provider")) ?? "sem-chave",
          OPENCODE_PASSWORD: password,
          OPENCODE_CONFIG_DIR: this.configDir,
          XDG_CONFIG_HOME: folder("config"),
          XDG_DATA_HOME: folder("data"),
          XDG_STATE_HOME: folder("state"),
          XDG_CACHE_HOME: folder("cache"),
          OPENCODE_DISABLE_AUTOUPDATE: "1",
          OPENCODE_DISABLE_PROJECT_CONFIG: "1",
          OPENCODE_DISABLE_CLAUDE_CODE: "1",
        },
      },
    );
    this.#child = child;
    child.on("exit", () => {
      if (this.#child !== child) return;
      this.#child = null;
      this.#starting = null;
    });
    child.stdin.on("error", () => {});
    return { baseUrl: await readAddress(child), password };
  }

  stop() {
    const child = this.#child;
    this.#child = null;
    this.#starting = null;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => child.kill(), 4000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
    });
  }
}

function readAddress(child) {
  return new Promise((resolve, reject) => {
    const fail = (reason) => {
      clearTimeout(timer);
      reject(new Error(`A inteligência não iniciou (${reason}).`));
    };
    const timer = setTimeout(() => {
      child.kill();
      fail("tempo esgotado");
    }, START_TIMEOUT_MS);
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
      const address = output.match(/^\{.*"url":"([^"]+)".*\}\s*$/m)?.[1];
      if (!address) return;
      clearTimeout(timer);
      resolve(address);
    });
    child.once("error", (err) => fail(err.message));
    child.once("exit", (code) => fail(`código ${code}`));
  });
}

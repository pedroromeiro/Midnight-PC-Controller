import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

async function sh(script, timeout = 30000) {
  const { stdout } = await run("wsl.exe", ["-e", "sh", "-c", script], {
    encoding: "utf8",
    timeout,
    windowsHide: true,
  });
  return stdout;
}

export function parseEnv(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
    if (match) values[match[1]] = match[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return values;
}

export async function readServiceCredentials() {
  const { port, password } = JSON.parse(await sh("cat ~/.config/opencode/service.json"));
  return { baseUrl: `http://127.0.0.1:${port}`, password };
}

// Same keys the opencode-voice plugin uses.
export async function readVoiceKeys() {
  const file = parseEnv(await sh("cat ~/.config/opencode/voice.env 2>/dev/null || true"));
  return {
    gemini: process.env.GEMINI_API_KEY || file.GEMINI_API_KEY || null,
    fish: process.env.FISHAUDIO_API_KEY || file.FISHAUDIO_API_KEY || null,
  };
}

export function startService() {
  return sh('PATH="$HOME/.opencode/bin:$HOME/.local/bin:$PATH" opencode service start', 60000);
}

// WSL shuts down when no Windows process is attached to it, which would take
// the OpenCode service with it.
export function keepAlive() {
  const child = spawn("wsl.exe", ["-e", "sleep", "infinity"], {
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  return () => child.kill();
}

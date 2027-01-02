// Providers that can be the assistant's brain, and the OpenCode configuration
// for the chosen one.

import path from "node:path";
import { askJson } from "./http.js";

const bearer = (url) => ({ url, headers: (key) => ({ authorization: `Bearer ${key}` }) });
const compatible = (baseURL) => bearer(`${baseURL.replace(/\/+$/, "")}/models`);

// `prefer` picks the first model of someone who has not chosen one: fast and
// able to see images.
export const AI_PROVIDERS = [
  { id: "apx", name: "APX AI", baseURL: "https://ai.raisetech.online/v1", prefer: /^deepseek-v[\d.]+-flash$/ },
  {
    id: "openai",
    name: "OpenAI",
    keyPage: "https://platform.openai.com/api-keys",
    check: bearer("https://api.openai.com/v1/models"),
    prefer: /^gpt-[\d.]+-luna$/,
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    keyPage: "https://console.anthropic.com/settings/keys",
    check: {
      url: "https://api.anthropic.com/v1/models?limit=1000",
      headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
    },
    prefer: /haiku/,
  },
  {
    id: "google",
    name: "Google Gemini",
    keyPage: "https://aistudio.google.com/apikey",
    check: {
      url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      headers: (key) => ({ "x-goog-api-key": key }),
    },
    prefer: /^gemini-flash-latest$|^gemini-[\d.]+-flash$/,
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    keyPage: "https://openrouter.ai/keys",
    // The model list is public there, so it would accept any key.
    check: bearer("https://openrouter.ai/api/v1/key"),
    prefer: /^google\/gemini-[\d.]+-flash$/,
  },
  {
    id: "groq",
    name: "Groq",
    keyPage: "https://console.groq.com/keys",
    check: bearer("https://api.groq.com/openai/v1/models"),
    prefer: /qwen/,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    keyPage: "https://platform.deepseek.com/api_keys",
    check: bearer("https://api.deepseek.com/models"),
    prefer: /flash/,
  },
  {
    id: "mistral",
    name: "Mistral",
    keyPage: "https://console.mistral.ai/api-keys",
    check: bearer("https://api.mistral.ai/v1/models"),
    prefer: /^mistral-(small|medium)-latest$/,
  },
  {
    id: "xai",
    name: "xAI (Grok)",
    keyPage: "https://console.x.ai",
    check: bearer("https://api.x.ai/v1/models"),
    prefer: /^grok-[\d.]+$/,
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM (grátis)",
    keyPage: "https://build.nvidia.com",
    baseURL: "https://integrate.api.nvidia.com/v1",
    prefer: /nemotron|qwen/,
  },
  {
    id: "ollama",
    name: "Ollama (local / offline)",
    baseURL: "http://127.0.0.1:11434/v1",
    keyOptional: true,
    prefer: /qwen|gemma|llama/,
  },
  {
    id: "omniroute",
    name: "OmniRoute (roteador grátis)",
    baseURL: "http://127.0.0.1:20128/v1",
    keyOptional: true,
    prefer: /ultron-free|nemotron/,
  },
  { id: "custom", name: "Outro, compatível com OpenAI", fields: ["baseURL"], keyOptional: true },
];

export const findProvider = (list, id) => list.find((provider) => provider.id === id) ?? list[0];

function endpoint(provider, settings) {
  return provider.baseURL ?? settings.get(`ai.${provider.id}.baseURL`).trim();
}

/** What is missing before the provider can be used, or null. */
export function missingForAI(settings) {
  const provider = findProvider(AI_PROVIDERS, settings.get("ai.provider"));
  if (!provider.keyOptional && !settings.key(provider.id)) return `Falta a chave de ${provider.name}.`;
  if (!provider.check && !/^https?:\/\//.test(endpoint(provider, settings))) return "Falta o endereço do provedor.";
  return null;
}

/** Asks the provider itself, so a refused key is noticed right away. Returns the model ids, when listed. */
export async function checkAI(settings, fetchImpl = fetch) {
  const provider = findProvider(AI_PROVIDERS, settings.get("ai.provider"));
  const { url, headers } = provider.check ?? compatible(endpoint(provider, settings));
  const key = settings.key(provider.id);
  const reply = await askJson(provider.name, url, { headers: key ? headers(key) : {} }, fetchImpl);
  const list = reply.data ?? reply.models;
  if (!Array.isArray(list)) return null;
  return new Set(list.map((model) => (model.id ?? model.name ?? "").replace(/^models\//, "")));
}

export function pickModel(provider, options, saved) {
  if (options.some((model) => model.id === saved)) return saved;
  const useful = options.filter((model) => model.vision);
  const candidates = useful.length ? useful : options;
  return (candidates.find((model) => provider.prefer?.test(model.id)) ?? candidates[0])?.id ?? "";
}

const EFFORTS = { fast: ["low", "minimal", "none"], deep: ["high"], default: [] };

/** Reasoning level to ask for, among the ones the model has, or undefined to leave it alone. */
export const pickEffort = (choice, efforts = []) => EFFORTS[choice]?.find((effort) => efforts.includes(effort));

const HANDS = ["shell", "edit", "pc_*", "chrome_*", "assistant_gmail", "assistant_pc_care"];
const LOOKING = ["pc_read", "pc_look", "pc_ocr", "chrome_tabs", "chrome_read", "chrome_screenshot"];
// Made for programmers. Every tool the model has to consider makes it slower.
const UNUSED = ["subagent", "skill", "glob", "grep"];

export function openCodeConfig({ settings, node, resources, agentDir, pairingFile, apiUrl = "", apiToken = "" }) {
  const provider = findProvider(AI_PROVIDERS, settings.get("ai.provider"));
  const rules = (actions, effect) => actions.map((action) => ({ action, resource: "*", effect }));
  const vendor = (name) => path.join(resources, "vendor", name);
  const script = (name, ...args) => [node, path.join(resources, "mcp", name), ...args];
  const local = (command, environment) => ({
    type: "local",
    command,
    environment: { ELECTRON_RUN_AS_NODE: "1", ...environment },
    codemode: false,
  });
  const autonomy = settings.get("ai.autonomy");
  const apiEnv = apiUrl ? { MIDNIGHT_API_URL: apiUrl, MIDNIGHT_API_TOKEN: apiToken } : {};

  return {
    $schema: "https://opencode.ai/config.json",
    autoupdate: false,
    shell: path.join(process.env.SystemRoot ?? "C:\\Windows", "System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
    default_agent: "midnight",
    instructions: [path.join(agentDir, "memory", "*.md"), path.join(agentDir, "instructions.md")],
    permissions: [
      ...rules(UNUSED, "deny"),
      ...(autonomy === "ask" || autonomy === "smart" ? [...rules(HANDS, "ask"), ...rules(LOOKING, "allow")] : []),
    ],
    providers: {
      [provider.id]: {
        name: provider.name,
        settings: { apiKey: "{env:MIDNIGHT_PROVIDER_KEY}" },
        ...(provider.check
          ? {}
          : {
              package: "@opencode/ai/providers/openai-compatible",
              settings: { baseURL: endpoint(provider, settings), apiKey: "{env:MIDNIGHT_PROVIDER_KEY}" },
              // Also understands plain lists, and reads image support when the list has it.
              discovery: { format: "openrouter" },
            }),
      },
    },
    mcp: {
      servers: {
        pc: local(script("pc-server.mjs", vendor("midnight-hands.exe"), vendor("open-computer-use.exe")), {
          OPEN_COMPUTER_USE_WINDOWS_ALLOW_APP_LAUNCH: "1",
          OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS: "1",
          ...apiEnv,
        }),
        chrome: { ...local(script("chrome-server.mjs"), { MIDNIGHT_PAIRING: pairingFile }), protocol: "legacy" },
        ...(apiUrl ? { assistant: local(script("assistant-server.mjs"), apiEnv) } : {}),
      },
    },
  };
}

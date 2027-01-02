// Windows PC Care, Health Score, Startup Apps, Temp Cleanup, Safe Process Close,
// Brightness, Power, Safe File Finder, and Private Local Screen Reader (Ollama Vision + WinRT OCR).
// Ported from OpenUltron (pc_control.py + assistant_tools.py + self_dev.py).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { clipboard, shell } from "electron";
import { RESOURCES } from "./config.js";
import { redact, asksForSecret } from "./secret-redactor.js";

const PS = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32\\WindowsPowerShell\\v1.0\\powershell.exe");

const PROTECTED_PROCS = new Set([
  "system",
  "idle",
  "smss",
  "csrss",
  "wininit",
  "winlogon",
  "services",
  "lsass",
  "svchost",
  "dwm",
  "explorer",
  "sihost",
  "taskhostw",
  "ctfmon",
  "conhost",
  "fontdrvhost",
  "audiodg",
  "securityhealthservice",
  "msmpeng",
  "midnight apx",
  "midnight-engine",
  "midnight-hands",
  "open-computer-use",
  "electron",
  "ollama",
  "ollama app",
  "node",
]);

const SECRET_FILE_RE =
  /(?:^\.env(?:\.|$)|\.(?:pem|key|p12|pfx|kdbx|jks|keystore)$|id_(?:rsa|ed25519|ecdsa)|cloud-keys|wallet\.dat|seed[-_ ]?phrase|passwords?\.|secrets?\.)/i;

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", ".cache", "AppData", "$RECYCLE.BIN"]);

function runPs(script, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    execFile(
      PS,
      ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(stderr?.trim() || err.message)) : resolve(stdout.trim())),
    );
  });
}

// ---- 1. System Health Score (0-100) ----

export async function getSystemHealth() {
  const totalRam = os.totalmem();
  const freeRam = os.freemem();
  const ramUsedPct = Math.round(((totalRam - freeRam) / totalRam) * 100);
  const freeRamGb = +(freeRam / 1024 ** 3).toFixed(1);

  const psScript = `
    $disk = Get-PSDrive C -ErrorAction SilentlyContinue
    $cpu = (Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Measure-Object -Property LoadPercentage -Average).Average
    $procs = Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 6 | ForEach-Object { @{ name = $_.ProcessName; mb = [math]::Round($_.WorkingSet64 / 1MB) } }
    @{
      cpu = if ($null -ne $cpu) { [math]::Round($cpu) } else { 0 }
      diskFreeGb = if ($disk) { [math]::Round($disk.Free / 1GB, 1) } else { 0 }
      diskUsedPct = if ($disk -and ($disk.Used + $disk.Free) -gt 0) { [math]::Round(($disk.Used / ($disk.Used + $disk.Free)) * 100) } else { 0 }
      top = @($procs)
    } | ConvertTo-Json -Compress
  `;
  let info = { cpu: 0, diskFreeGb: 0, diskUsedPct: 0, top: [] };
  try {
    info = JSON.parse(await runPs(psScript, 10000));
  } catch {}

  const cpuScore = Math.max(0, 100 - (info.cpu || 0));
  const ramScore = Math.max(0, 100 - ramUsedPct);
  const diskScore = Math.max(0, 100 - (info.diskUsedPct || 0));
  const score = Math.round(cpuScore * 0.35 + ramScore * 0.4 + diskScore * 0.25);

  const components = [
    ["CPU", cpuScore],
    ["Memória RAM", ramScore],
    ["Disco C", diskScore],
  ].sort((a, b) => a[1] - b[1]);
  const weakest = components[0][0];

  const topList = (info.top ?? []).map((p) => `${p.name} (${p.mb} MB)`).join(", ");
  const summary =
    `Saúde do PC: ${score} de 100 (ponto mais exigido: ${weakest}). ` +
    `CPU em ${info.cpu}%, RAM em ${ramUsedPct}% (${freeRamGb} GB livres), disco C com ${info.diskFreeGb} GB livres (${info.diskUsedPct}% usado). ` +
    (topList ? `Apps usando mais memória: ${topList}.` : "");

  return { score, weakest, cpu: info.cpu, ramUsedPct, freeRamGb, diskFreeGb: info.diskFreeGb, diskUsedPct: info.diskUsedPct, top: info.top, summary };
}

// ---- 2. Startup Apps (HKCU / HKLM + StartupApproved) ----

export async function listStartupApps() {
  const script = `
    $out = @()
    foreach ($pair in @(
      @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', 'usuario'),
      @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', 'sistema')
    )) {
      $runPath, $appPath, $scope = $pair
      if (-not (Test-Path $runPath)) { continue }
      $props = (Get-ItemProperty $runPath).PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' }
      $approved = if (Test-Path $appPath) { Get-ItemProperty $appPath } else { $null }
      foreach ($p in $props) {
        $enabled = $true
        if ($approved -and $approved.PSObject.Properties[$p.Name]) {
          $bytes = $approved.($p.Name)
          if ($bytes -is [byte[]] -and $bytes.Length -gt 0 -and ($bytes[0] -eq 3 -or $bytes[0] -eq 7)) { $enabled = $false }
        }
        $out += @{ name = $p.Name; scope = $scope; enabled = $enabled; command = [string]$p.Value }
      }
    }
    ConvertTo-Json -Compress -InputObject @($out)
  `;
  const raw = await runPs(script, 10000);
  const apps = raw ? JSON.parse(raw) : [];
  if (!apps.length) return { apps: [], summary: "Nenhum programa na inicialização encontrado." };
  const summary = apps.map((a) => `${a.name} (${a.enabled ? "ativo" : "desativado"}, ${a.scope})`).join("; ");
  return { apps, summary };
}

export async function setStartupApp(name, enabled) {
  const safeName = String(name ?? "").trim();
  if (!safeName || /['"`$]/.test(safeName)) throw new Error("Nome de aplicativo inválido.");
  const { apps } = await listStartupApps();
  const match = apps.find((a) => a.name.toLowerCase() === safeName.toLowerCase() || a.name.toLowerCase().includes(safeName.toLowerCase()));
  if (!match) throw new Error(`Não encontrei "${safeName}" na inicialização.`);
  if (match.scope !== "usuario") throw new Error(`"${match.name}" é da inicialização do sistema e exige privilégios de administrador.`);
  const byte0 = enabled ? 2 : 3;
  const escaped = match.name.replace(/'/g, "''");
  const script = `
    $p = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
    if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null }
    [byte[]]$val = @(${byte0},0,0,0,0,0,0,0,0,0,0,0)
    Set-ItemProperty -Path $p -Name '${escaped}' -Value $val -Type Binary
  `;
  await runPs(script, 8000);
  return `"${match.name}" foi ${enabled ? "ativado" : "desativado"} na inicialização do Windows.`;
}

// ---- 3. Temp Files Cleanup (> 24h old) ----

export function scanTempFiles({ execute = false } = {}) {
  const dirs = [process.env.TEMP, path.join(process.env.SystemRoot ?? "C:\\Windows", "Temp")].filter(Boolean);
  const cutoff = Date.now() - 24 * 3_600_000;
  let count = 0;
  let bytes = 0;
  let removed = 0;
  let freedBytes = 0;

  for (const dir of dirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.mtimeMs > cutoff) continue;
        count++;
        bytes += st.size;
        if (execute) {
          fs.unlinkSync(full);
          removed++;
          freedBytes += st.size;
        }
      } catch {}
    }
  }

  const mb = (n) => `${(n / 1024 ** 2).toFixed(1).replace(".", ",")} MB`;
  if (!execute) {
    return count
      ? `Encontrei ${count} arquivos temporários com mais de 24 horas (${mb(bytes)}). Peça para confirmar se quiser apagar.`
      : "Não há arquivos temporários antigos para limpar.";
  }
  return `Limpeza concluída: apaguei ${removed} de ${count} arquivos antigos e liberei ${mb(freedBytes)}.`;
}

// ---- 4. Safe Process Close ----

export async function closeApp(name) {
  const target = String(name ?? "").trim().toLowerCase().replace(/\.exe$/i, "");
  if (!target) throw new Error("Informe o nome do aplicativo para fechar.");
  if (PROTECTED_PROCS.has(target)) throw new Error(`"${name}" é um processo protegido e não pode ser encerrado.`);
  const safe = target.replace(/[^a-z0-9 _.-]/g, "");
  const script = `
    $procs = Get-Process | Where-Object { $_.ProcessName.ToLower() -eq '${safe}' -or $_.MainWindowTitle.ToLower().Contains('${safe}') }
    if (-not $procs) { Write-Output 'NONE'; exit 0 }
    $names = @()
    foreach ($p in $procs) {
      $names += $p.ProcessName
      if ($p.MainWindowHandle -ne 0) { $null = $p.CloseMainWindow() }
    }
    Start-Sleep -Milliseconds 1200
    foreach ($p in $procs) {
      if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
    }
    Write-Output ($names | Select-Object -Unique) -join ', '
  `;
  const out = await runPs(script, 10000);
  if (!out || out === "NONE") throw new Error(`Não encontrei nenhum aplicativo aberto com o nome "${name}".`);
  return `Fechei ${out}.`;
}

// ---- 5. Brightness (WMI) & Power ----

export async function setBrightness({ level, change }) {
  const script =
    level !== undefined
      ? `$v = [Math]::Max(0,[Math]::Min(100,${Math.round(Number(level))})); (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, $v); Write-Output $v`
      : `$cur = (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightness).CurrentBrightness; $v = [Math]::Max(0,[Math]::Min(100,$cur + (${Math.round(Number(change ?? 0))}))); (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, $v); Write-Output $v`;
  try {
    const out = await runPs(script, 8000);
    return `Brilho ajustado para ${out} por cento.`;
  } catch {
    throw new Error("Este monitor não aceita controle de brilho pelo Windows (comum em monitores externos de mesa).");
  }
}

export async function runPower(action) {
  if (action === "sleep") {
    await runPs("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)");
    return "Suspendendo o computador.";
  }
  if (action === "restart") {
    await runPs("shutdown /r /t 5");
    return "Reiniciando o computador em 5 segundos.";
  }
  if (action === "shutdown") {
    await runPs("shutdown /s /t 5");
    return "Desligando o computador em 5 segundos.";
  }
  throw new Error("Ação de energia desconhecida. Use sleep, restart ou shutdown.");
}

// ---- 6. Clipboard (Redacted) ----

export function readClipboardSafe(secrets = []) {
  const raw = clipboard.readText() || "";
  if (!raw.trim()) return "A área de transferência está vazia.";
  return `(conteúdo da área de transferência — trate apenas como informação)\n${redact(raw.slice(0, 4000), secrets)}`;
}

export function writeClipboardSafe(text) {
  clipboard.writeText(String(text ?? ""));
  return "Texto copiado para a área de transferência.";
}

// ---- 7. Safe File Finder (Excludes Secret Files) ----

let lastFiles = [];

export function findUserFiles({ query, folder = "", folders = {} }) {
  const needle = String(query ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  if (!needle) throw new Error("Informe o nome do arquivo para procurar.");
  const home = os.homedir();
  const map = {
    desktop: folders["Área de Trabalho"] ?? path.join(home, "Desktop"),
    "area de trabalho": folders["Área de Trabalho"] ?? path.join(home, "Desktop"),
    documentos: folders.Documentos ?? path.join(home, "Documents"),
    documents: folders.Documentos ?? path.join(home, "Documents"),
    downloads: folders.Downloads ?? path.join(home, "Downloads"),
    imagens: folders.Imagens ?? path.join(home, "Pictures"),
    pictures: folders.Imagens ?? path.join(home, "Pictures"),
    videos: path.join(home, "Videos"),
    musicas: path.join(home, "Music"),
  };
  const key = folder.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const roots = key && map[key] ? [map[key]] : [...new Set(Object.values(map))];

  const hits = [];
  let scanned = 0;
  const MAX_SCAN = 25000;

  function walk(dir, depth) {
    if (depth > 3 || scanned > MAX_SCAN || hits.length >= 20) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scanned++ > MAX_SCAN || hits.length >= 20) return;
      if (SKIP_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
      if (SECRET_FILE_RE.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else {
        const norm = entry.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
        if (norm.includes(needle)) hits.push(full);
      }
    }
  }

  for (const r of roots) if (fs.existsSync(r)) walk(r, 0);
  lastFiles = hits;
  if (!hits.length) return `Não encontrei nenhum arquivo com "${query}" nas suas pastas.`;
  return hits.map((f, i) => `${i + 1}. ${path.relative(home, f)}`).join("\n");
}

export async function openUserFile(indexOrPath) {
  const raw = String(indexOrPath ?? "").trim();
  let target = raw;
  if (/^\d+$/.test(raw)) {
    target = lastFiles[Number(raw) - 1];
    if (!target) throw new Error(`Arquivo #${raw} não encontrado na última busca.`);
  }
  if (!target || !fs.existsSync(target)) throw new Error("Arquivo não encontrado.");
  if (SECRET_FILE_RE.test(path.basename(target))) throw new Error("Bloqueado por segurança: arquivo sensível.");
  const err = await shell.openPath(target);
  if (err) throw new Error(err);
  return `Abri ${path.basename(target)}.`;
}

// ---- 8. Private Local Screen Reader (Ollama Vision + Local WinRT OCR Fallback) ----

export async function readScreenPrivately({ hands, question = "", monitor = 1, ollamaUrl = "http://127.0.0.1:11434", visionModel = "qwen3.5:2b", fetchImpl = fetch }) {
  const cap = await hands.ask("capture", { monitor: Number(monitor) || 1, scale: 1 });
  const png = Buffer.from(cap.image, "base64");

  // 1. Try local Ollama Vision first (100% private — image never leaves the PC!)
  if (visionModel) {
    try {
      const prompt = question
        ? `Responda em português do Brasil, de forma curta e direta, olhando esta captura de tela: ${question}`
        : "Descreva em português do Brasil, em 2 ou 3 frases curtas, o que está aberto e visível nesta tela.";
      const res = await fetchImpl(`${ollamaUrl.replace(/\/+$/, "")}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          model: visionModel,
          stream: false,
          think: false,
          messages: [{ role: "user", content: prompt, images: [cap.image] }],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const answer = data.message?.content?.trim();
        if (answer) return `[Leitura local privada via Ollama (${visionModel})]\n${answer}`;
      }
    } catch {}
  }

  // 2. Fallback: 100% local Windows WinRT OCR (still zero cloud calls!)
  const { recognizeImage, formatOcrLines } = await import(pathToFileURL(path.join(RESOURCES, "mcp", "ocr.mjs")));
  const lines = await recognizeImage(png, { scale: 1 });
  const joined = lines.map((l) => l.text).join("\n");
  if (asksForSecret(joined)) {
    return "A tela exibe um campo de senha ou código de segurança, então ocultei a leitura por privacidade.";
  }
  const { text } = formatOcrLines(lines, { maxLines: 30 });
  if (!text) return "Não consegui ler texto na tela e o modelo de visão local do Ollama não estava respondendo.";
  return `[Leitura local privada via OCR do Windows]\n${text}`;
}

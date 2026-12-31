import os from "node:os";
import { execFile } from "node:child_process";

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { idle, total };
}

function readGpu() {
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      ["--query-gpu=utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"],
      { windowsHide: true, timeout: 3000 },
      (err, stdout) => {
        const [load, temperature] = err ? [] : stdout.trim().split(",").map(Number);
        resolve(Number.isFinite(load) ? { load: Math.round(load), temperature: Math.round(temperature) } : null);
      },
    );
  });
}

/** Calls onSample every interval while isVisible() is true. Returns a stop function. */
export function startTelemetry({ intervalMs = 2000, isVisible, onSample }) {
  let previous = cpuTimes();
  const timer = setInterval(async () => {
    const current = cpuTimes();
    const total = current.total - previous.total;
    const cpu = total ? Math.round(100 * (1 - (current.idle - previous.idle) / total)) : 0;
    previous = current;
    if (!isVisible()) return;
    onSample({
      cpu,
      memory: Math.round(100 * (1 - os.freemem() / os.totalmem())),
      gpu: await readGpu(),
    });
  }, intervalMs);
  return () => clearInterval(timer);
}

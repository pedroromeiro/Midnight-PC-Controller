// Privacy-first Webcam Vision Mode ported from OpenUltron (VisionMode.tsx).
// - Live mirrored selfie viewfinder; LED turns completely off when closed.
// - Unmirrored single JPEG snapshot (<= 960px, q 0.8) only when user asks a question.
// - Quick visual prompt chips ("O que é isso?", "Traduzir", "Ler texto", "Descrever").
// - Lightweight offline Open-Palm Stop Gesture detector (zero CDN / CSP-safe):
//   while Midnight is speaking/thinking, holding an open hand close to the camera for 650ms stops it!

export class VisionController {
  #container;
  #video;
  #status;
  #ring;
  #stream = null;
  #open = false;
  #onAsk;
  #onStop;
  #isBusy;
  #gestureTimer = null;
  #palmHoldMs = 0;
  #lastCooldownAt = 0;
  #probeCanvas = document.createElement("canvas");
  #probeCtx;

  constructor({ container, onAsk, onStop, isBusy }) {
    this.#container = container;
    this.#onAsk = onAsk;
    this.#onStop = onStop;
    this.#isBusy = isBusy;
    this.#probeCanvas.width = 64;
    this.#probeCanvas.height = 48;
    this.#probeCtx = this.#probeCanvas.getContext("2d", { willReadFrequently: true });

    this.#video = container.querySelector("#vision-video");
    this.#status = container.querySelector("#vision-status");
    this.#ring = container.querySelector("#vision-palm-ring");

    container.querySelector("#vision-close").addEventListener("click", () => this.close());
    for (const chip of container.querySelectorAll("[data-vision-prompt]")) {
      chip.addEventListener("click", () => {
        const frame = this.grabFrame();
        if (frame) this.#onAsk(chip.dataset.visionPrompt, frame);
      });
    }
  }

  get isOpen() {
    return this.#open;
  }

  async open() {
    if (this.#open) return true;
    try {
      this.#stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      this.#video.srcObject = this.#stream;
      await this.#video.play();
      this.#open = true;
      this.#container.hidden = false;
      this.#status.textContent = "Câmera ativa — pergunte algo ou mostre a palma da mão para parar";
      this.#startPalmWatch();
      return true;
    } catch (err) {
      this.#status.textContent = `Não consegui abrir a câmera: ${err.message}`;
      return false;
    }
  }

  close() {
    clearInterval(this.#gestureTimer);
    this.#gestureTimer = null;
    this.#palmHoldMs = 0;
    if (this.#stream) {
      for (const track of this.#stream.getTracks()) track.stop();
      this.#stream = null;
    }
    this.#video.srcObject = null;
    this.#open = false;
    this.#container.hidden = true;
  }

  toggle() {
    return this.#open ? (this.close(), false) : this.open();
  }

  /** Captures a single unmirrored JPEG frame (max 960px wide) — never saved to disk. */
  grabFrame() {
    if (!this.#open || !this.#video.videoWidth) return null;
    const scale = Math.min(1, 960 / this.#video.videoWidth);
    const w = Math.round(this.#video.videoWidth * scale);
    const h = Math.round(this.#video.videoHeight * scale);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d").drawImage(this.#video, 0, 0, w, h);
    return c.toDataURL("image/jpeg", 0.8);
  }

  // Offline YCbCr skin-ratio proximity heuristic: holding an open palm close to the
  // webcam center fills >34% of the central region with skin tone steadily for 650ms.
  #startPalmWatch() {
    clearInterval(this.#gestureTimer);
    this.#gestureTimer = setInterval(() => {
      if (!this.#open || !this.#video.videoWidth) return;
      const busy = this.#isBusy();
      if (!busy || Date.now() - this.#lastCooldownAt < 2500) {
        this.#palmHoldMs = 0;
        this.#ring.hidden = true;
        return;
      }
      this.#probeCtx.drawImage(this.#video, 0, 0, 64, 48);
      const { data } = this.#probeCtx.getImageData(12, 8, 40, 32);
      let skin = 0;
      const total = 40 * 32;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        if (r > 70 && g > 35 && b > 20 && r > g && r > b && cr >= 133 && cr <= 173 && cb >= 77 && cb <= 127) {
          skin++;
        }
      }
      const ratio = skin / total;
      if (ratio >= 0.38) {
        this.#palmHoldMs += 100;
        this.#ring.hidden = false;
        const pct = Math.min(100, Math.round((this.#palmHoldMs / 650) * 100));
        this.#ring.textContent = `✋ Segure para parar (${pct}%)`;
        if (this.#palmHoldMs >= 650) {
          this.#palmHoldMs = 0;
          this.#lastCooldownAt = Date.now();
          this.#ring.textContent = "✓ Parado";
          this.#onStop();
          setTimeout(() => (this.#ring.hidden = true), 900);
        }
      } else {
        this.#palmHoldMs = Math.max(0, this.#palmHoldMs - 150);
        if (this.#palmHoldMs === 0) this.#ring.hidden = true;
      }
    }, 100);
  }
}

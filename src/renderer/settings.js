// The settings window. Every change is saved as soon as it is made.
// Upgraded with OpenUltron tabs: Aparência (Neural/Sentinel/OKLCH), Segurança & Voz ID,
// Rotinas & Memória, and Integrações (Calendar, Gmail, Telegram, Ollama).

import { ACCENT_PRESETS, readableAccent, resolveAccent } from "./accent.js";

const { midnight } = window;

const TABS = {
  ai: "Inteligência",
  stt: "Transcrição",
  tts: "Voz",
  wake: "Ativação",
  listen: "Microfone",
  appearance: "Aparência",
  safety: "Segurança & Voz ID",
  routines: "Rotinas & Memória",
  integrations: "Integrações",
  window: "Geral",
  chrome: "Navegadores",
  update: "Update",
};
const LANGUAGES = [
  ["pt-BR", "Português (Brasil)"],
  ["pt-PT", "Português (Portugal)"],
  ["en-US", "Inglês"],
  ["es-ES", "Espanhol"],
  ["fr-FR", "Francês"],
  ["it-IT", "Italiano"],
  ["de-DE", "Alemão"],
];
const FIELDS = {
  baseURL: ["Endereço", "http://localhost:1234/v1"],
  region: ["Região", "brazilsouth"],
};
const OTHER = "\0other";
const UPDATE_STEPS = {
  unavailable: () => "A atualização só funciona no Midnight instalado.",
  idle: () => "",
  checking: () => "Procurando",
  current: () => "Você já tem a versão mais recente.",
  downloading: ({ version, percent }) => `Baixando a versão ${version}: ${percent}%`,
  ready: ({ version }) => `A versão ${version} está pronta para instalar.`,
  installing: ({ version }) => `Instalando a versão ${version}. O Midnight fecha e abre de novo sozinho.`,
  failed: ({ problem }) => problem,
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

const failure = (err) => err.message.replace(/^.*?Error: /, "");
const fileSize = (bytes) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
let nextId = 0;

function row(label, control, hint) {
  const id = `field-${nextId++}`;
  const field = control.matches("input, select, textarea") ? control : control.querySelector("input, select, textarea, button");
  if (field) field.id = id;
  return el("div", { className: "row" }, el("label", { htmlFor: id }, label), control, hint ? el("p", {}, hint) : null);
}

export class Preferences {
  #dialog = document.getElementById("settings");
  #page = document.getElementById("settings-page");
  #tab = "ai";
  #data = null;
  #models = null;
  #timers = [];
  #heard = 0;
  #drawUpdate = null;
  #voiceStatusEl = null;

  constructor({ readLevel, recordClip }) {
    this.readLevel = readLevel;
    this.recordClip = recordClip;
    document.getElementById("settings-close").addEventListener("click", () => this.#dialog.close());
    this.#dialog.addEventListener("close", () => this.#leave());
    document.getElementById("settings-tabs").append(
      ...Object.entries(TABS).map(([id, name]) =>
        el("button", { type: "button", "data-tab": id, onclick: () => this.#show(id) }, name),
      ),
    );
  }

  get isOpen() {
    return this.#dialog.open;
  }

  load(data) {
    this.#data = data;
    this.#models = data.models;
  }

  open(tab = this.#tab) {
    if (!this.#dialog.open) this.#dialog.showModal();
    this.#show(tab);
  }

  update({ values, keys }) {
    const before = this.#shape();
    Object.assign(this.#data, { values, keys });
    if (this.isOpen && this.#shape() !== before) this.#show(this.#tab);
  }

  updateExtras(patch) {
    if (!this.#data) return;
    Object.assign(this.#data, patch);
    if (this.isOpen && ["routines", "safety"].includes(this.#tab)) this.#show(this.#tab);
  }

  voiceProgress(message) {
    if (this.#voiceStatusEl?.isConnected) this.#voiceStatusEl.textContent = message;
  }

  #shape() {
    const { values, keys } = this.#data;
    return JSON.stringify([values[`${this.#tab}.provider`], this.#tab === "wake" ? values["wake.word"] : keys]);
  }

  #leave() {
    this.#timers.splice(0).forEach(clearInterval);
    this.#drawUpdate = null;
    this.#voiceStatusEl = null;
    void midnight.request("test-wake", false);
  }

  #show(tab, message = "") {
    this.#leave();
    this.#tab = tab;
    for (const button of document.querySelectorAll("#settings-tabs button")) {
      if (button.dataset.tab === tab) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    this.#page.replaceChildren(...this[`_${tab}`]());
    this.#page.scrollTop = 0;
    if (message) {
      const s = this.#page.querySelector(".status");
      if (s) s.textContent = message;
    }
  }

  #value(name) {
    return this.#data.values[name] ?? "";
  }

  async #save(name, value, status) {
    try {
      await midnight.request("set", { name, value });
      if (status) status.textContent = "";
      return true;
    } catch (err) {
      if (status) status.textContent = failure(err);
      return false;
    }
  }

  // ---- Controls ----

  #toggle(name, label, hint) {
    const input = el("input", { type: "checkbox", checked: Boolean(this.#value(name)), onchange: () => this.#save(name, input.checked) });
    return row(label, input, hint);
  }

  #choice(name, label, options, hint) {
    const select = el(
      "select",
      { onchange: () => this.#save(name, select.value) },
      ...options.map(([value, text]) => new Option(text, value, false, value === this.#value(name))),
    );
    return row(label, select, hint);
  }

  #range(name, label, { min, max, step, format }, hint) {
    const output = el("output", {}, format(this.#value(name)));
    const input = el("input", {
      type: "range",
      min,
      max,
      step,
      oninput: () => (output.textContent = format(input.valueAsNumber)),
      onchange: () => this.#save(name, input.valueAsNumber),
    });
    input.value = this.#value(name);
    return row(label, el("div", { className: "pair" }, input, output), hint);
  }

  #pick(name, label, options, { current, other, hint }) {
    const known = options.some(([value]) => value === current);
    const input = el("input", {
      type: "text",
      value: known ? "" : current,
      placeholder: other,
      hidden: known || !current,
      spellcheck: false,
      onchange: () => this.#save(name, input.value.trim()),
    });
    const select = el(
      "select",
      {
        onchange: () => {
          input.hidden = select.value !== OTHER;
          if (input.hidden) void this.#save(name, select.value);
          else input.focus();
        },
      },
      ...options.map(([value, text]) => new Option(text, value, false, value === current)),
      new Option(`${other}…`, OTHER, false, !known && Boolean(current)),
    );
    return row(label, el("div", { className: "stack" }, select, input), hint);
  }

  #button(label, status, action, busy = "Testando") {
    const button = el(
      "button",
      {
        type: "button",
        onclick: async () => {
          button.disabled = true;
          if (status) status.textContent = busy;
          try {
            const msg = (await action()) ?? "";
            if (status) status.textContent = msg;
          } catch (err) {
            if (status) status.textContent = failure(err);
          }
          button.disabled = false;
        },
      },
      label,
    );
    return button;
  }

  #status() {
    return el("p", { className: "status", role: "status" });
  }

  #secretRow(keyId, label, placeholder, hint, status) {
    const saved = this.#data.keys.includes(keyId);
    const input = el("input", {
      type: "password",
      autocomplete: "off",
      spellcheck: false,
      placeholder: saved ? "Salvo criptografado. Cole outro para trocar" : placeholder,
      onchange: async () => {
        const value = input.value;
        if (!value.trim()) return;
        input.value = "";
        try {
          await midnight.request("set-key", { id: keyId, value });
          if (status) status.textContent = "Salvo com segurança.";
        } catch (err) {
          if (status) status.textContent = failure(err);
        }
      },
    });
    const clear = saved
      ? el("button", { type: "button", onclick: () => midnight.request("set-key", { id: keyId, value: "" }) }, "Apagar")
      : null;
    return row(label, el("div", { className: "pair" }, input, clear), hint);
  }

  #extensionNotice(...children) {
    if (this.#data.installed) return [];
    return [
      el(
        "div",
        { className: "notice" },
        el(
          "p",
          {},
          el("b", {}, "Importante: instale a extensão em todos os navegadores que você usa. "),
          "Sem ela, o Midnight controla os programas do Windows, mas não lê nem usa os sites direito.",
        ),
        ...children,
      ),
    ];
  }

  #service(kind, { status, onKey }) {
    const list = this.#data.catalog[kind];
    const provider = list.find(({ id }) => id === this.#value(`${kind}.provider`)) ?? list[0];
    const rows = [this.#choice(`${kind}.provider`, "Provedor", list.map(({ id, name }) => [id, name]))];

    for (const field of provider.fields) {
      const [label, placeholder] = FIELDS[field];
      const name = `${kind}.${provider.id}.${field}`;
      const input = el("input", {
        type: "text",
        value: this.#value(name),
        placeholder,
        spellcheck: false,
        onchange: async () => (await this.#save(name, input.value.trim(), status)) && onKey(),
      });
      rows.push(row(label, input));
    }

    if (provider.key) {
      const saved = this.#data.keys.includes(provider.key);
      const input = el("input", {
        type: "password",
        autocomplete: "off",
        spellcheck: false,
        placeholder: saved ? "Chave salva. Cole outra para trocar" : provider.keyOptional ? "Opcional" : "Cole a chave aqui",
        onchange: async () => {
          const value = input.value;
          if (!value.trim()) return;
          input.value = "";
          try {
            await midnight.request("set-key", { id: provider.key, value });
            onKey();
          } catch (err) {
            status.textContent = failure(err);
          }
        },
      });
      const extra = saved
        ? el("button", { type: "button", onclick: () => midnight.request("set-key", { id: provider.key, value: "" }) }, "Apagar")
        : provider.keyPage
          ? el("button", { type: "button", onclick: () => midnight.request("key-page", provider.id) }, "Obter chave")
          : null;
      rows.push(row("Chave", el("div", { className: "pair" }, input, extra)));
    }
    return { provider, rows, ready: provider.keyOptional || this.#data.keys.includes(provider.key) };
  }

  // ---- Pages ----

  _ai() {
    const status = this.#status();
    const { provider, rows } = this.#service("ai", { status, onKey: () => {} });
    const select = el("select", {
      onchange: () => this.#save(`ai.${provider.id}.model`, select.value),
    });
    this.modelList = { select, status };
    queueMicrotask(() => this.showModels(this.#models));
    const name = el("input", {
      type: "text",
      maxLength: 60,
      spellcheck: false,
      value: this.#value("user.name"),
      placeholder: "Exemplo: Ana, chefe, senhor",
      onchange: () => this.#save("user.name", name.value.trim()),
    });
    const city = el("input", {
      type: "text",
      maxLength: 80,
      spellcheck: false,
      value: this.#value("user.city"),
      placeholder: "Exemplo: São Paulo, Curitiba",
      onchange: () => this.#save("user.city", city.value.trim()),
    });
    const instructions = el("textarea", {
      rows: 8,
      value: this.#value("ai.instructions"),
      placeholder: "Exemplo: seja bem direto e evite piadas. Pode colar um texto enorme aqui e anexar arquivos.",
      onchange: () => this.#save("ai.instructions", instructions.value),
    });
    const files = el("div", { className: "files" });
    const attachStatus = el("span", { className: "status" });
    const renderFiles = (list) => {
      files.replaceChildren();
      if (!list.length) {
        files.append(el("p", { className: "empty-files" }, "Nenhum arquivo anexado."));
        return;
      }
      for (const file of list) {
        const remove = el(
          "button",
          {
            type: "button",
            onclick: async () => {
              remove.disabled = true;
              try {
                await this.#save("ai.instructions", instructions.value);
                renderFiles(await midnight.request("remove-instructions-file", { id: file.id }));
              } catch (err) {
                attachStatus.textContent = failure(err);
                remove.disabled = false;
              }
            },
          },
          "Remover",
        );
        files.append(
          el(
            "div",
            { className: "file" },
            el("span", { className: "file-name" }, file.name),
            el("small", {}, `${file.kind === "text" ? "texto incluído" : "guardado para abrir"} · ${fileSize(file.size)}`),
            remove,
          ),
        );
      }
    };
    files.append(el("p", { className: "empty-files" }, "Carregando…"));
    queueMicrotask(async () => {
      try {
        renderFiles(await midnight.request("instructions-files"));
      } catch {
        renderFiles([]);
      }
    });
    const attach = el(
      "button",
      {
        type: "button",
        onclick: async () => {
          attach.disabled = true;
          attachStatus.textContent = "Abrindo…";
          try {
            await this.#save("ai.instructions", instructions.value);
            const updated = await midnight.request("attach-instructions");
            if (updated) {
              renderFiles(updated);
              attachStatus.textContent = updated.length ? `${updated.length} ${updated.length === 1 ? "arquivo anexado" : "arquivos anexados"}.` : "";
            } else {
              attachStatus.textContent = "";
            }
          } catch (err) {
            attachStatus.textContent = failure(err);
          }
          attach.disabled = false;
        },
      },
      "Anexar arquivos",
    );
    const instructionsBox = el(
      "div",
      { className: "instructions-box" },
      instructions,
      el("div", { className: "actions" }, attach, attachStatus),
      files,
    );
    return [
      ...rows,
      row("Modelo", select),
      status,
      ...this.#extensionNotice(el("button", { type: "button", onclick: () => this.#show("chrome") }, "Ver navegadores")),
      row("Seu nome", name, "Como ele deve chamar você."),
      row("Sua cidade", city, "Usada para previsão do tempo e briefing matinal grátis (Open-Meteo)."),
      this.#choice(
        "ai.autonomy",
        "Autonomia",
        [
          ["full", "Agir sem perguntar"],
          ["smart", "Confirmar só ações arriscadas (estilo OpenUltron)"],
          ["ask", "Pedir autorização antes de toda ação"],
        ],
        "No modo inteligente, ações seguras rodam na hora e ações de risco (enviar, apagar, comprar, desligar, fechar apps) pedem seu 'sim'.",
      ),
      this.#choice(
        "ai.effort",
        "Raciocínio",
        [
          ["fast", "Rápido"],
          ["default", "Padrão do modelo"],
          ["deep", "Profundo"],
        ],
        "Quanto ele pensa antes de cada ação.",
      ),
      this.#toggle(
        "ai.quick",
        "Atalhos sem IA",
        "Hora, volume, brilho, clima, notícias, briefing, lembretes, rotinas, música e abrir programas rodam na hora sem gastar IA.",
      ),
      this.#toggle(
        "ai.adhd",
        "Modo Foco (TDAH)",
        "Respostas curtas (até 3 frases), resposta principal primeiro e um passo de cada vez em tarefas longas.",
      ),
      this.#toggle(
        "ai.fallbackOllama",
        "Fallback para Ollama local",
        "Se a nuvem falhar ou ficar sem internet, alterna automaticamente para o Ollama rodando no seu PC.",
      ),
      row(
        "Instruções",
        instructionsBox,
        "Como você quer que ele se comporte. Pode colar um texto enorme ou anexar arquivos: os de texto entram nas instruções e os demais ficam guardados para ele abrir quando precisar.",
      ),
    ];
  }

  showModels(models) {
    this.#models = models;
    if (!this.modelList?.select.isConnected) return;
    const { select, status } = this.modelList;
    const { options, current, problem, loading } = models;
    select.disabled = !options.length;
    select.replaceChildren(
      ...options.map(({ id, name, vision }) => new Option(vision ? name : `${name} (não vê a tela)`, id, false, id === current)),
    );
    status.textContent = loading
      ? "Buscando modelos"
      : (problem ?? (options.length === 1 ? "1 modelo encontrado." : `${options.length} modelos encontrados.`));
  }

  _stt() {
    const status = this.#status();
    const test = async () => `Funcionando. Entendi: “${await midnight.request("try-transcription")}”`;
    const button = this.#button("Testar", status, test);
    const { provider, rows, ready } = this.#service("stt", { status, onKey: () => queueMicrotask(() => this.#retest("stt")) });
    this.retest = () => button.click();
    button.disabled = !ready;
    if (provider.models.length) {
      const name = `stt.${provider.id}.model`;
      const options = provider.models.map((id) => [id, id]);
      rows.push(this.#pick(name, "Modelo", options, { current: this.#value(name) || provider.models[0], other: "Outro modelo" }));
    }
    return [...rows, this.#choice("stt.language", "Idioma da fala", LANGUAGES), el("div", { className: "actions" }, button, status)];
  }

  #retest(tab) {
    setTimeout(() => {
      if (this.isOpen && this.#tab === tab) this.retest?.();
    }, 150);
  }

  _tts() {
    const status = this.#status();
    const { provider, rows, ready } = this.#service("tts", { status, onKey: () => {} });
    const voices = el("div", { className: "slot" });
    const model = `tts.${provider.id}.model`;
    if (provider.models.length) {
      const options = provider.models.map((id) => [id, id]);
      rows.push(this.#pick(model, "Modelo", options, { current: this.#value(model) || provider.models[0], other: "Outro modelo" }));
    }
    const sample = this.#button("Ouvir um exemplo", status, () => midnight.request("try-voice"), "");
    sample.disabled = !ready;
    void this.#loadVoices(provider, voices, status);
    return [
      this.#toggle("tts.enabled", "Responder em voz alta"),
      ...rows,
      voices,
      this.#range("tts.speed", "Velocidade", { min: 0.5, max: 2, step: 0.05, format: (v) => `${v.toFixed(2).replace(".", ",")}×` }),
      this.#range("tts.volume", "Volume", { min: 0, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%` }),
      this.#devices("tts.output", "Saída de som", "audiooutput", provider.id === "windows" ? "A voz do Windows sempre usa a saída padrão." : ""),
      this.#toggle("tts.metallic", "Efeito metálico (DSP Ultron)", "Aplica filtro ressonante + graves + modulação em anel nas vozes PCM."),
      this.#toggle("tts.fillers", "Frases de espera", "Diz “um instante” quando a resposta demora."),
      el("div", { className: "actions" }, sample, status),
    ];
  }

  async #loadVoices(provider, slot, status) {
    const name = `tts.${provider.id}.voice`;
    let current = this.#value(name);
    let options;
    if (provider.id === "windows") {
      options = (await windowsVoices()).map((voice) => [voice.voiceURI, `${voice.name.replace(/^Microsoft /, "")}`]);
      options.unshift(["", "Automática"]);
    } else {
      status.textContent = "Buscando vozes";
      const reply = await midnight.request("voices");
      options = reply.voices.map((voice) => [voice.id, voice.name]);
      current = reply.current;
      status.textContent = reply.problem ?? "";
    }
    if (!slot.isConnected) return;
    slot.replaceChildren(this.#pick(name, "Voz", options, { current, other: "Outra voz (ID)" }));
  }

  _appearance() {
    const currentAccent = this.#value("visual.accent") || "midnight";
    const picker = el("input", {
      type: "color",
      value: resolveAccent(currentAccent),
      onchange: () => this.#save("visual.accent", readableAccent(picker.value)),
    });
    const swatches = el(
      "div",
      { className: "swatches" },
      ...ACCENT_PRESETS.map((preset) => {
        const btn = el("button", {
          type: "button",
          className: "swatch",
          title: preset.name,
          "aria-pressed": String(currentAccent === preset.id),
          onclick: async () => {
            await this.#save("visual.accent", preset.id);
            this.#show("appearance");
          },
        });
        btn.style.background = preset.hex;
        return btn;
      }),
      picker,
    );

    return [
      this.#choice(
        "visual.core",
        "Núcleo visual",
        [
          ["eclipse", "Eclipse (clássico Midnight + relógio 24h)"],
          ["neural", "Neural Orb (nuvem WebGL2 de partículas + sinapses)"],
          ["sentinel", "Sentinel (holograma humanoide 3D)"],
        ],
        "Também pode trocar por voz dizendo “modo neural”, “modo sentinel” ou “modo eclipse”.",
      ),
      row("Cor de destaque", swatches, "8 temas prontos ou cor personalizada com contraste OKLCH garantido."),
      this.#toggle("visual.glow", "Brilho ambiente no painel"),
      this.#toggle("visual.grid", "Grade tática HUD de fundo"),
      this.#toggle("visual.pulse", "Barra de pulso no topo", "Faixa luminosa de 3 px indicando pensamento e ações em tempo real."),
      this.#toggle(
        "safety.pilotOverlay",
        "Overlay visual Pilot",
        "Exibe o cursor neon com mira de alvo e a pílula de status no topo da tela durante automações (aperte Esc duas vezes ou mova o mouse para parar).",
      ),
    ];
  }

  _safety() {
    const status = this.#status();
    this.#voiceStatusEl = status;
    const vid = this.#data.voiceId ?? { enrolled: false, phrases: [] };
    const phrases = vid.phrases ?? [];
    const recorded = [];
    const phraseEls = phrases.map((p, i) => el("div", { className: "enroll-phrase" }, `${i + 1}. “${p}”`));

    const enrollBtn = el(
      "button",
      {
        type: "button",
        onclick: async () => {
          enrollBtn.disabled = true;
          recorded.length = 0;
          try {
            for (let i = 0; i < phrases.length; i++) {
              phraseEls.forEach((n, idx) => n.classList.toggle("active", idx === i));
              status.textContent = `Gravando frase ${i + 1} de ${phrases.length} (3,6 s)... Leia em voz normal agora!`;
              const clip = await this.recordClip(3600);
              recorded.push(clip);
              phraseEls[i].classList.remove("active");
              phraseEls[i].classList.add("done");
            }
            status.textContent = "Processando assinatura vocal local (WeSpeaker ResNet34)...";
            await midnight.request("voice-id-enroll", { clips: recorded });
            status.textContent = "Voice ID cadastrado! O Midnight agora reconhece sua voz localmente.";
          } catch (err) {
            status.textContent = failure(err);
          }
          enrollBtn.disabled = false;
        },
      },
      vid.enrolled ? "Regravar minha voz (3 frases)" : "Cadastrar minha voz (3 frases)",
    );

    const forgetBtn = vid.enrolled
      ? this.#button("Esquecer minha voz", status, async () => {
          await midnight.request("voice-id-forget");
          return "Assinatura vocal apagada.";
        }, "")
      : null;

    const auditList = el("ul", { className: "item-list" });
    void midnight.request("audit", { limit: 25 }).then((rows) => {
      if (!auditList.isConnected) return;
      if (!rows?.length) {
        auditList.replaceChildren(el("li", {}, el("span", {}, "Nenhuma ação registrada ainda.")));
        return;
      }
      auditList.replaceChildren(
        ...rows.map((r) =>
          el(
            "li",
            {},
            el("span", {}, `${r.label || r.tool}`),
            el("small", {}, `${r.risk} · ${new Date(r.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`),
          ),
        ),
      );
    });

    return [
      this.#toggle(
        "safety.guardPasswords",
        "Proteger senhas e telas sensíveis",
        "Impede digitação em campos de senha/PIN/OTP/cartão e bloqueia capturas de tela quando houver senha visível.",
      ),
      el("h3", {}, "Voice ID (reconhecimento local da sua voz)"),
      this.#toggle(
        "voiceId.enabled",
        "Responder apenas à minha voz",
        "Usa o modelo local WeSpeaker ONNX (nunca envia áudio). Ignora TV e outras pessoas; confirmações arriscadas exigem verificação estrita.",
      ),
      this.#range(
        "voiceId.threshold",
        "Rigidez do Voice ID",
        { min: 0.15, max: 0.7, step: 0.05, format: (v) => v.toFixed(2).replace(".", ",") },
        "Quanto maior, mais parecido com a sua voz precisa ser (padrão 0,35).",
      ),
      el("div", { className: "enroll-card" }, ...phraseEls, el("div", { className: "actions" }, enrollBtn, forgetBtn), status),
      el("h3", {}, "Auditoria de ações (segredos ocultados)"),
      auditList,
      el(
        "div",
        { className: "actions" },
        this.#button("Limpar auditoria", status, async () => {
          await midnight.request("audit", { action: "clear" });
          this.#show("safety");
          return "Registro limpo.";
        }, ""),
      ),
    ];
  }

  _routines() {
    const status = this.#status();
    const trigIn = el("input", { type: "text", placeholder: "Ex: modo cinema" });
    const stepsIn = el("input", { type: "text", placeholder: "Ex: volume 40 e abre a Netflix" });
    const addRoutine = this.#button("Salvar rotina", status, async () => {
      await midnight.request("routines", { action: "create", trigger: trigIn.value, steps: stepsIn.value });
      trigIn.value = "";
      stepsIn.value = "";
      return "Rotina salva!";
    }, "");

    const routineItems = (this.#data.routines ?? []).map((r) =>
      el(
        "li",
        {},
        el("span", {}, `“${r.trigger}” → ${r.steps.join(" + ")}`),
        el("button", { type: "button", onclick: () => midnight.request("routines", { action: "run", trigger: r.trigger }) }, "Rodar"),
        el("button", { type: "button", onclick: () => midnight.request("routines", { action: "delete", trigger: r.trigger }) }, "Apagar"),
      ),
    );

    const factIn = el("input", { type: "text", placeholder: "Ex: estaciono no andar 3" });
    const addFact = this.#button("Salvar memória", status, async () => {
      await midnight.request("memory", { action: "save", fact: factIn.value });
      factIn.value = "";
      return "Salvo na memória.";
    }, "");

    const memoryItems = (this.#data.memories ?? []).map((m) =>
      el(
        "li",
        {},
        el("span", {}, m.fact),
        el("button", { type: "button", onclick: () => midnight.request("memory", { action: "forget", query: m.id }) }, "Esquecer"),
      ),
    );

    const remText = el("input", { type: "text", placeholder: "Ex: beber água" });
    const remWhen = el("input", { type: "text", placeholder: "Ex: em 20 minutos ou às 19:30" });
    const addRem = this.#button("Criar lembrete", status, async () => {
      await midnight.request("reminders", { action: "create", text: remText.value, when: remWhen.value });
      remText.value = "";
      remWhen.value = "";
      return "Lembrete criado.";
    }, "");

    const remItems = (this.#data.reminders ?? []).map((r) =>
      el(
        "li",
        {},
        el("span", {}, `${new Date(r.dueAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · ${r.text}`),
        el("button", { type: "button", onclick: () => midnight.request("reminders", { action: "cancel", id: r.id }) }, "Cancelar"),
      ),
    );

    return [
      el("h3", {}, "Rotinas por voz (instantâneas, sem IA)"),
      row("Quando eu disser", trigIn),
      row("Executar passos", el("div", { className: "pair" }, stepsIn, addRoutine)),
      el("ul", { className: "item-list" }, ...(routineItems.length ? routineItems : [el("li", {}, el("span", {}, "Nenhuma rotina cadastrada."))])),
      el("h3", {}, "Memória explícita (bloqueia senhas e cartões)"),
      row("Novo fato", el("div", { className: "pair" }, factIn, addFact)),
      el("ul", { className: "item-list" }, ...(memoryItems.length ? memoryItems : [el("li", {}, el("span", {}, "Nenhum fato salvo."))])),
      el("h3", {}, "Lembretes e timers locais"),
      row("Lembrar de", remText),
      row("Quando", el("div", { className: "pair" }, remWhen, addRem)),
      el("ul", { className: "item-list" }, ...(remItems.length ? remItems : [el("li", {}, el("span", {}, "Nenhum lembrete ativo."))])),
      status,
    ];
  }

  _integrations() {
    const status = this.#status();
    const briefTime = el("input", {
      type: "time",
      value: this.#value("brief.time"),
      onchange: () => this.#save("brief.time", briefTime.value, status),
    });
    const gmailEmail = el("input", {
      type: "text",
      spellcheck: false,
      value: this.#value("integrations.gmailEmail"),
      placeholder: "seuemail@gmail.com",
      onchange: () => this.#save("integrations.gmailEmail", gmailEmail.value.trim(), status),
    });
    const tgChats = el("input", {
      type: "text",
      spellcheck: false,
      value: this.#value("integrations.telegramChats"),
      placeholder: "Ex: 123456789 (separados por vírgula)",
      onchange: () => this.#save("integrations.telegramChats", tgChats.value.trim(), status),
    });
    const ollamaUrl = el("input", {
      type: "text",
      spellcheck: false,
      value: this.#value("integrations.ollamaUrl"),
      placeholder: "http://127.0.0.1:11434",
      onchange: () => this.#save("integrations.ollamaUrl", ollamaUrl.value.trim(), status),
    });
    const ollamaVis = el("input", {
      type: "text",
      spellcheck: false,
      value: this.#value("integrations.ollamaVisionModel"),
      placeholder: "qwen3.5:2b",
      onchange: () => this.#save("integrations.ollamaVisionModel", ollamaVis.value.trim(), status),
    });

    return [
      el("h3", {}, "Briefing matinal automático"),
      row("Horário diário", briefTime, "Deixe vazio para desligar. Fala o resumo do dia e envia no Telegram se conectado."),
      el("h3", {}, "Google Calendar (sem OAuth)"),
      this.#secretRow(
        "calendar",
        "URL secreta iCal",
        "https://calendar.google.com/calendar/ical/.../basic.ics",
        "Em Configurações do Google Agenda → Integrar agenda → Endereço secreto no formato iCal.",
        status,
      ),
      el("h3", {}, "Gmail (leitura + rascunho com confirmação)"),
      row("E-mail do Gmail", gmailEmail),
      this.#secretRow(
        "gmail",
        "Senha de App",
        "xxxx xxxx xxxx xxxx",
        "Use uma Senha de App da sua conta Google (nunca sua senha principal).",
        status,
      ),
      el("h3", {}, "Telegram (controle remoto + avisos)"),
      this.#secretRow("telegram", "Token do Bot", "123456789:AA...", "Crie com @BotFather no Telegram.", status),
      row("Chat IDs permitidos", tgChats, "Apenas estes chats podem mandar comandos e receber lembretes."),
      el("h3", {}, "Ollama local (visão privada da tela e fallback)"),
      row("Endereço do Ollama", ollamaUrl),
      row("Modelo de visão local", ollamaVis, "Usado em “o que tem na minha tela?” sem enviar capturas para a nuvem."),
      status,
    ];
  }

  _wake() {
    const status = this.#status();
    const words = el("datalist", { id: "wake-words" }, ...this.#data.catalog.words.map((word) => el("option", { value: word })));
    const input = el("input", {
      type: "text",
      value: this.#value("wake.word"),
      maxLength: 40,
      spellcheck: false,
      onchange: async () => {
        const saved = await this.#save("wake.word", input.value.trim(), status);
        if (!saved) status.textContent = "Use de 4 a 40 letras, sem números.";
      },
    });
    input.setAttribute("list", "wake-words");
    const test = el(
      "button",
      {
        type: "button",
        onclick: () => {
          this.#heard = 0;
          status.textContent = `Diga “${this.#value("wake.word")}” algumas vezes.`;
          void midnight.request("test-wake", true);
        },
      },
      "Testar",
    );
    this.wakeStatus = status;
    return [
      this.#toggle("wake.enabled", "Ativar por voz", "A palavra é reconhecida no seu computador. Nada é enviado antes dela."),
      row(
        "Palavra de ativação",
        el("div", { className: "pair" }, input, test, words),
        `As que funcionam melhor: ${this.#data.catalog.words.join(", ")}. Você pode usar outra, mas teste antes.`,
      ),
      status,
      this.#choice(
        "wake.sensitivity",
        "Sensibilidade",
        [
          ["low", "Baixa"],
          ["normal", "Normal"],
          ["high", "Alta"],
        ],
        "Aumente se ele não ouvir você. Diminua se ele ativar sozinho.",
      ),
      this.#toggle("wake.confirm", "Conferir a palavra", "Ignora a frase se a transcrição não começar com a palavra de ativação."),
      this.#shortcut("shortcut.talk", "Atalho para falar"),
      this.#shortcut("shortcut.panel", "Atalho do painel"),
      this.#shortcut("shortcut.stop", "Atalho para parar tudo"),
    ];
  }

  wakeHeard() {
    this.#heard++;
    if (this.wakeStatus) this.wakeStatus.textContent = this.#heard === 1 ? "Ouvi 1 vez." : `Ouvi ${this.#heard} vezes.`;
  }

  #shortcut(name, label) {
    const show = (value) => value.replace("Control", "Ctrl").replaceAll("+", " + ") || "Nenhum";
    const input = el("input", {
      type: "text",
      readOnly: true,
      value: show(this.#value(name)),
      onfocus: () => {
        input.value = "Aperte as teclas";
        void midnight.request("capture-shortcut", true);
      },
      onblur: () => {
        input.value = show(this.#value(name));
        void midnight.request("capture-shortcut", false);
      },
      onkeydown: async (event) => {
        if (event.key === "Tab") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") return input.blur();
        const erase = event.key === "Backspace" || event.key === "Delete";
        const key = event.code.replace(/^(Key|Digit)/, "");
        if (!erase && !/^([A-Z0-9]|F\d{1,2}|Space)$/.test(key)) return;
        const modifiers = [
          [event.ctrlKey, "Control"],
          [event.altKey, "Alt"],
          [event.shiftKey, "Shift"],
        ].flatMap(([held, modifier]) => (held ? [modifier] : []));
        if (!erase && !modifiers.length) return;
        await this.#save(name, erase ? "" : [...modifiers, key].join("+"));
        input.blur();
      },
    });
    return row(label, input);
  }

  #devices(name, label, kind, hint) {
    const field = this.#choice(name, label, [["", "Padrão do Windows"]], hint);
    const select = field.querySelector("select");
    void navigator.mediaDevices.enumerateDevices().then((devices) => {
      const current = this.#value(name);
      for (const device of devices) {
        if (device.kind !== kind || ["default", "communications"].includes(device.deviceId)) continue;
        select.append(new Option(device.label, device.deviceId, false, device.deviceId === current));
      }
    });
    return field;
  }

  _listen() {
    const level = el("meter", { min: 0, max: 1, "aria-label": "Nível do microfone" });
    this.#timers.push(setInterval(() => (level.value = this.readLevel()), 60));
    return [
      this.#devices("listen.microphone", "Microfone", "audioinput"),
      el("div", { className: "row" }, el("span", {}, "Nível"), level, el("p", {}, "Fale: a barra deve se mexer.")),
      this.#toggle("listen.cleanup", "Reduzir ruído", "Desligue se você já usa um programa que trata o som."),
      this.#range(
        "listen.pause",
        "Pausa para enviar",
        { min: 0.5, max: 4, step: 0.1, format: (v) => `${v.toFixed(1).replace(".", ",")} s` },
        "Quanto silêncio ele espera antes de entender que você terminou.",
      ),
      this.#toggle("listen.followUp", "Ouvir a resposta", "Quando ele fizer uma pergunta, volta a ouvir sem a palavra de ativação."),
      this.#toggle("listen.chimes", "Sons ao ouvir"),
    ];
  }

  _window() {
    const startup = el("input", {
      type: "checkbox",
      checked: this.#data.startsWithWindows,
      onchange: () => {
        this.#data.startsWithWindows = startup.checked;
        void midnight.request("start-with-windows", startup.checked);
      },
    });
    const status = this.#status();
    const withKeys = el("input", { type: "checkbox" });
    const importFile = async () => {
      const message = await midnight.request("import");
      if (message) this.#show(this.#tab, message);
    };
    return [
      row("Iniciar com o Windows", startup),
      this.#choice("window.start", "Abrir como", [
        ["panel", "Painel completo"],
        ["orb", "Só o núcleo, no canto"],
      ]),
      this.#choice(
        "window.corner",
        "Canto do núcleo",
        [
          ["right", "Direito"],
          ["left", "Esquerdo"],
        ],
        "Você também pode arrastar o núcleo para qualquer lugar da tela.",
      ),
      this.#toggle("window.onTop", "Sempre na frente das outras janelas"),
      el("h3", {}, "Levar para outro computador"),
      row("Incluir as chaves", withKeys, "Elas ficam legíveis no arquivo. Não inclua se for mandar para outra pessoa."),
      el(
        "div",
        { className: "actions" },
        this.#button("Exportar", status, () => midnight.request("export", withKeys.checked), ""),
        this.#button("Importar", status, importFile, ""),
      ),
      status,
      el("p", { className: "version" }, `Midnight APX ${this.#data.version}`),
    ];
  }

  _chrome() {
    const status = this.#status();
    const install = (name) => async () => (await midnight.request("install-extension", name)) ?? "";
    const list = el("ul", { className: "browsers" });
    const all = this.#button("Instalar em todos", status, install(null), "");
    all.disabled = true;
    void midnight.request("browsers").then((browsers) => {
      const missing = browsers.filter((browser) => !browser.installed);
      all.disabled = !missing.length;
      if (!browsers.length) status.textContent = "Não encontrei nenhum navegador compatível.";
      list.replaceChildren(
        ...browsers.map(({ name, connected, installed }) =>
          el(
            "li",
            {},
            el("span", {}, name),
            el("small", {}, connected ? "conectado" : installed ? "navegador fechado ou extensão desligada" : ""),
            connected ? null : this.#button(installed ? "Reinstalar" : "Instalar", status, install(name), ""),
          ),
        ),
      );
    });
    const copy = async (request, message) => {
      await midnight.request(request);
      return message;
    };
    return [
      ...this.#extensionNotice(),
      el("p", {}, "Com a extensão, o Midnight lê e controla as páginas usando as contas em que você já entrou. Funciona no Chrome e nos navegadores baseados nele."),
      list,
      el("div", { className: "actions" }, all, status),
      el("p", { className: "version" }, "Os navegadores exigem que você mesmo confirme a instalação. O Midnight abre cada um com os passos na tela e segue para o próximo quando a extensão conectar."),
      el("h3", {}, "Outro navegador"),
      el("p", {}, "Se o seu não aparece na lista, abra a página de extensões dele, ligue o modo do desenvolvedor e carregue esta pasta."),
      el("p", { className: "path" }, this.#data.extensionDir),
      el(
        "div",
        { className: "actions" },
        this.#button("Copiar caminho", status, () => copy("copy-extension", "Copiado."), ""),
        this.#button("Abrir pasta", status, () => copy("open-extension", ""), ""),
      ),
    ];
  }

  _update() {
    const status = this.#status();
    const progress = el("meter", { min: 0, max: 100, "aria-label": "Download" });
    const button = el("button", { type: "button", onclick: () => midnight.request("update") });
    this.#drawUpdate = () => {
      const { update } = this.#data;
      status.textContent = UPDATE_STEPS[update.step](update);
      progress.hidden = update.step !== "downloading";
      progress.value = update.percent ?? 0;
      button.textContent = update.step === "ready" ? "Instalar agora" : "Procurar e atualizar";
      button.disabled = ["unavailable", "checking", "downloading", "installing"].includes(update.step);
    };
    this.#drawUpdate();
    return [
      el("p", {}, `Versão instalada: Midnight APX ${this.#data.version}`),
      el("p", {}, "O Midnight procura uma versão nova no GitHub, baixa, instala e abre de novo. As configurações, as chaves e as conversas continuam."),
      el(
        "div",
        { className: "actions" },
        button,
        el("button", { type: "button", onclick: () => midnight.request("releases") }, "Ver versões"),
      ),
      progress,
      status,
      this.#toggle(
        "update.auto",
        "Atualizar sozinho",
        "Procura quando abre e a cada 4 horas. Instala quando você fecha o Midnight ou quando ninguém usa o computador por 5 minutos.",
      ),
    ];
  }

  showUpdate(update) {
    this.#data.update = update;
    this.#drawUpdate?.();
  }

  browsersChanged(installed) {
    this.#data.installed = installed;
    if (this.isOpen && this.#tab === "chrome") this.#show("chrome");
  }
}

function windowsVoices() {
  const sorted = () =>
    speechSynthesis.getVoices().sort((a, b) => b.lang.startsWith("pt") - a.lang.startsWith("pt") || a.name.localeCompare(b.name));
  if (speechSynthesis.getVoices().length) return Promise.resolve(sorted());
  return new Promise((resolve) => {
    const done = () => resolve(sorted());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

// The settings window. Every change is saved as soon as it is made.

const { midnight } = window;

const TABS = {
  ai: "Inteligência",
  stt: "Transcrição",
  tts: "Voz",
  wake: "Ativação",
  listen: "Microfone",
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
let nextId = 0;

function row(label, control, hint) {
  const id = `field-${nextId++}`;
  const field = control.matches("input, select, textarea") ? control : control.querySelector("input, select, textarea, button");
  field.id = id;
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

  constructor({ readLevel }) {
    this.readLevel = readLevel;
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
    // Redraw only when other fields have to appear, to keep the focus.
    if (this.isOpen && this.#shape() !== before) this.#show(this.#tab);
  }

  // ---- Structure ----

  #shape() {
    const { values, keys } = this.#data;
    return JSON.stringify([values[`${this.#tab}.provider`], this.#tab === "wake" ? values["wake.word"] : keys]);
  }

  #leave() {
    this.#timers.splice(0).forEach(clearInterval);
    this.#drawUpdate = null;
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
    if (message) this.#page.querySelector(".status").textContent = message;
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
    const input = el("input", { type: "checkbox", checked: this.#value(name), onchange: () => this.#save(name, input.checked) });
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

  // A list that also accepts an id the service did not list.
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
          status.textContent = busy;
          try {
            status.textContent = (await action()) ?? "";
          } catch (err) {
            status.textContent = failure(err);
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

  // Provider, key and connection fields, the same for the three services.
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
    const instructions = el("textarea", {
      rows: 4,
      maxLength: 4000,
      value: this.#value("ai.instructions"),
      placeholder: "Exemplo: seja bem direto e evite piadas.",
      onchange: () => this.#save("ai.instructions", instructions.value),
    });
    return [
      ...rows,
      row("Modelo", select),
      status,
      ...this.#extensionNotice(el("button", { type: "button", onclick: () => this.#show("chrome") }, "Ver navegadores")),
      row("Seu nome", name, "Como ele deve chamar você."),
      this.#choice(
        "ai.autonomy",
        "Autonomia",
        [
          ["full", "Agir sem perguntar"],
          ["ask", "Pedir autorização antes de agir"],
        ],
        "No primeiro modo, ele clica, digita e executa comandos sem confirmar nada.",
      ),
      this.#choice(
        "ai.effort",
        "Raciocínio",
        [
          ["fast", "Rápido"],
          ["default", "Padrão do modelo"],
          ["deep", "Profundo"],
        ],
        "Quanto ele pensa antes de cada ação. O rápido basta para o dia a dia. Nem todo modelo permite mudar.",
      ),
      this.#toggle(
        "ai.quick",
        "Atalhos sem IA",
        "Hora, volume, música, abrir programas e sites são feitos na hora. O que ele não reconhecer vai para a IA. Só vale com a autonomia total.",
      ),
      row("Instruções", instructions, "Como você quer que ele se comporte."),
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
    return [
      ...rows,
      this.#choice("stt.language", "Idioma da fala", LANGUAGES),
      el("div", { className: "actions" }, button, status),
    ];
  }

  // Saving a key redraws the page, so the test runs on the new one.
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

// The list is empty until Windows finishes loading it.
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

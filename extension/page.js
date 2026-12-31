// Functions injected into pages with chrome.scripting. Each one must be
// self-contained: only its own source code is sent to the page.

export function snapshot({ find, maxText, maxElements, frameId }) {
  const SELECTOR =
    'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  const ROLES = {
    a: "link", button: "botão", textarea: "campo", select: "lista", summary: "expansor",
    link: "link", tab: "aba", menuitem: "item de menu", checkbox: "caixa", radio: "opção",
    switch: "chave", option: "opção", combobox: "campo", textbox: "campo", searchbox: "busca", slider: "controle",
  };
  const registry = (globalThis.__midnight ??= { next: 1, ids: new WeakMap(), nodes: new Map() });
  const squash = (value) => (value ?? "").replace(/\s+/g, " ").trim();
  const needle = find ? find.toLocaleLowerCase() : null;

  const found = [];
  const visit = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (element.matches(SELECTOR)) found.push(element);
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);

  const describe = (element) => {
    const labelledBy = element
      .getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .map((id) => element.getRootNode().getElementById?.(id)?.textContent)
      .join(" ");
    const isButtonInput = element.matches("input[type=submit],input[type=button],input[type=reset]");
    return squash(
      element.getAttribute("aria-label") ||
        labelledBy ||
        element.labels?.[0]?.innerText ||
        (isButtonInput && element.value) ||
        (!element.matches("select,input,textarea") && element.innerText) ||
        element.getAttribute("placeholder") ||
        element.getAttribute("title") ||
        element.querySelector?.("img[alt]")?.alt ||
        element.getAttribute("name"),
    ).slice(0, 110);
  };

  const rows = [];
  for (const element of found) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const name = describe(element);
    const tag = element.localName;
    const type = element.type ?? "";
    const role = element.getAttribute("role");
    const isField = element.matches("input,textarea,select,[contenteditable]") && !["submit", "button", "checkbox", "radio"].includes(type);
    if (!name && !isField) continue;

    const kind =
      ROLES[role] ??
      (tag === "input" ? (["submit", "button", "reset"].includes(type) ? "botão" : (ROLES[type] ?? `campo ${type}`)) : (ROLES[tag] ?? "elemento"));
    const notes = [];
    if (isField && type !== "password") {
      const value = squash(tag === "select" ? element.selectedOptions[0]?.text : (element.value ?? element.innerText));
      if (value) notes.push(`valor="${value.slice(0, 80)}"`);
    }
    if (element.checked || element.getAttribute("aria-checked") === "true") notes.push("marcado");
    if (element.getAttribute("aria-selected") === "true") notes.push("selecionado");
    if (element.getAttribute("aria-expanded")) notes.push(element.getAttribute("aria-expanded") === "true" ? "aberto" : "fechado");
    if (element.disabled || element.getAttribute("aria-disabled") === "true") notes.push("desativado");
    if (tag === "a") {
      const url = new URL(element.href, location.href);
      notes.push(url.origin === location.origin ? url.pathname.slice(0, 60) : url.hostname);
    }
    const line = `${kind} "${name}"${notes.length ? ` (${notes.join(", ")})` : ""}`;
    if (needle && !line.toLocaleLowerCase().includes(needle)) continue;

    let id = registry.ids.get(element);
    if (!id) {
      id = registry.next++;
      registry.ids.set(element, id);
      registry.nodes.set(id, new WeakRef(element));
    }
    const onScreen = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
    rows.push({ onScreen, line: `[${frameId}:${id}] ${line}` });
  }
  rows.sort((a, b) => b.onScreen - a.onScreen);

  let text = (document.body?.innerText ?? "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  if (needle) {
    text = text.split("\n").filter((line) => line.toLocaleLowerCase().includes(needle)).join("\n");
  }
  const scrollable = document.documentElement.scrollHeight - innerHeight;
  return {
    elements: rows.slice(0, maxElements).map((row) => row.line),
    hiddenElements: Math.max(0, rows.length - maxElements),
    text: text.slice(0, maxText),
    hiddenText: Math.max(0, text.length - maxText),
    scroll: scrollable > 4 ? Math.round((scrollY / scrollable) * 100) : null,
  };
}

export function act({ id, action, text, append, option, direction, pages }) {
  const element = id ? globalThis.__midnight?.nodes.get(id)?.deref() : null;
  if (id && !element?.isConnected) {
    return { error: "Este elemento não existe mais. Leia a página de novo com chrome_read." };
  }

  const flash = (target) => {
    const rect = target.getBoundingClientRect();
    const ring = document.createElement("div");
    ring.style.cssText = `position:fixed;left:${rect.left - 4}px;top:${rect.top - 4}px;width:${rect.width + 8}px;height:${rect.height + 8}px;border:2px solid #8b7bff;border-radius:10px;box-shadow:0 0 18px #8b7bffaa;pointer-events:none;z-index:2147483647`;
    document.documentElement.append(ring);
    ring.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700 }).onfinish = () => ring.remove();
  };
  const reveal = (target) => {
    target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    flash(target);
  };
  const changed = (target) => {
    target.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
  };

  if (action === "locate") {
    reveal(element);
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  if (action === "click") {
    if (element.disabled) return { error: "Este elemento está desativado." };
    reveal(element);
    const rect = element.getBoundingClientRect();
    const init = {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
    };
    element.dispatchEvent(new PointerEvent("pointerover", init));
    element.dispatchEvent(new MouseEvent("mouseover", init));
    element.dispatchEvent(new PointerEvent("pointerdown", { ...init, buttons: 1, isPrimary: true, pointerId: 1 }));
    element.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
    element.focus?.({ preventScroll: true });
    element.dispatchEvent(new PointerEvent("pointerup", { ...init, isPrimary: true, pointerId: 1 }));
    element.dispatchEvent(new MouseEvent("mouseup", init));
    element.click();
    return { ok: true };
  }

  if (action === "type") {
    reveal(element);
    element.focus({ preventScroll: true });
    if (element.isContentEditable) {
      const selection = getSelection();
      selection.selectAllChildren(element);
      if (append) selection.collapseToEnd();
      document.execCommand("insertText", false, text);
      return { value: element.innerText.trim().slice(0, 200) };
    }
    const field = element.matches("input,textarea") ? element : element.querySelector("input,textarea");
    if (!field) return { error: "Este elemento não aceita texto." };
    if (field.readOnly || field.disabled) return { error: "Este campo não pode ser editado." };
    const prototype = field.localName === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value").set;
    setter.call(field, append ? field.value + text : text);
    changed(field);
    return { value: field.type === "password" ? "(senha preenchida)" : field.value.slice(0, 200) };
  }

  if (action === "select") {
    if (element.localName !== "select") return { error: "Não é uma lista nativa. Clique nela e depois na opção." };
    const wanted = option.trim().toLocaleLowerCase();
    const options = [...element.options];
    const match =
      options.find((o) => o.text.trim().toLocaleLowerCase() === wanted || o.value.toLocaleLowerCase() === wanted) ??
      options.find((o) => o.text.toLocaleLowerCase().includes(wanted));
    if (!match) return { error: `Opção não encontrada. Disponíveis: ${options.map((o) => o.text.trim()).slice(0, 40).join(", ")}` };
    reveal(element);
    element.value = match.value;
    changed(element);
    return { value: match.text.trim() };
  }

  if (action === "scroll") {
    const target = element ?? document.scrollingElement;
    const height = element ? element.clientHeight : innerHeight;
    const top = { up: target.scrollTop - height * pages, down: target.scrollTop + height * pages, top: 0, bottom: target.scrollHeight }[direction];
    target.scrollTo({ top, behavior: "instant" });
    const range = target.scrollHeight - height;
    return { value: range > 4 ? `${Math.round((target.scrollTop / range) * 100)}%` : "a página não rola" };
  }

  return { error: "Ação desconhecida." };
}

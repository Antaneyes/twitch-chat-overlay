(function () {
  "use strict";

  const Core = globalThis.TCOCore;
  if (!Core || globalThis.__tcoLoaded) return;
  globalThis.__tcoLoaded = true;

  const SELECTORS = {
    player: ["[data-a-target='video-player']", ".video-player", ".persistent-player"],
    controls: ["[data-a-target='player-controls'] .player-controls__right-control-group", ".player-controls__right-control-group"],
    // Piezas de la barra inferior del reproductor que el overlay no debe tapar.
    controlBar: [".player-controls__left-control-group", ".player-controls__right-control-group", "[data-a-target='player-seekbar']"],
    // Menús y ventanas ante los que el overlay se aparta. Fuera de pantalla
    // completa Twitch los pinta en una capa aparte, fuera del reproductor.
    popups: ["[data-a-target='player-settings-menu']", "[role='menu']", "[role='dialog']", "[role='listbox']", ".tw-balloon"],
    chatInput: [
      "textarea[data-test-selector='chat-input']",
      "textarea[data-a-target='chat-input']",
      "[data-a-target='chat-input'][contenteditable='true']",
      "[data-a-target='chat-input'] textarea",
      "[data-test-selector='chat-input'][contenteditable='true']"
    ],
    chatSend: ["[data-a-target='chat-send-button']", "button[data-test-selector='chat-send-button']"],
    chatScope: [".chat-room__content", ".stream-chat", "[data-test-selector='chat-room-component-layout']", ".chat-shell", ".channel-root__right-column"],
    // Avisos que Twitch muestra sobre su caja de chat (normas, modos del chat…).
    chatNotices: [
      ".chat-input-tray__open", "[class*='chat-input-tray']", "[data-a-target*='chat-rules']", "[data-test-selector*='chat-rules']",
      "[role='dialog']", "[role='alert']", "[role='alertdialog']"
    ],
    chatRulesButton: "[data-test-selector='chat-rules-ok-button']",
    // Twitch ya no marca el botón con data-a-target; su etiqueta lleva el atajo «Alt+T».
    theatreButton: "[data-a-target='player-theatre-mode-button'], button[aria-label*='alt+t' i]",
    acceptButtonText: /entendido|acept|de acuerdo|estoy de acuerdo|agree|got it|understood|accept/i
  };
  const MAX_MESSAGES = 80;
  // Mientras se lee el historial (scroll hacia arriba) se conservan más mensajes.
  const MAX_BACKLOG = 300;
  const VOD_LOOKAHEAD = 10;
  const VOD_MAX_PAGES_PER_POLL = 5;
  const VOD_RETRY_DELAY = 10000;
  // Tiempo tras la última rueda/arrastre en que un scroll se atribuye al usuario.
  const USER_SCROLL_WINDOW = 1000;
  const LOCAL_PREFS_KEY = "tco-overlay-preferences-v1";
  const GQL_HEADERS = { "Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko", "Content-Type": "application/json" };
  // Twitch puede exigir Client-Integrity para paginar el chat con el Client-ID
  // web. El cliente Android permite consultar el mismo replay sin ese bloqueo.
  const VOD_GQL_HEADERS = { "Client-ID": "kd1unb4b3q4t58fwlpcbzcbnm76a8fp", "Content-Type": "application/json" };
  const first = (selectors, root = document) => selectors.map((s) => root.querySelector(s)).find(Boolean) || null;
  const trimCollection = (collection, max) => {
    while (collection.size > max) collection.delete(collection.keys().next().value);
  };

  function readLocalPrefs() {
    try {
      const value = JSON.parse(localStorage.getItem(LOCAL_PREFS_KEY) || "null");
      return value && typeof value === "object" ? value : {};
    } catch (_) { return {}; }
  }

  function persistLocalPrefs() {
    try { localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(Core.sanitizePrefs(state.prefs))); } catch (_) { /* storage may be blocked */ }
  }

  function readSelfLogin() {
    const cookie = document.cookie.split("; ").find((item) => item.startsWith("login="));
    try { return cookie ? decodeURIComponent(cookie.slice(6)).toLowerCase() : ""; } catch (_) { return ""; }
  }

  const syncWriter = Core.createPatchWriter((patch) => chrome.storage.sync.set(patch, () => void chrome.runtime.lastError));

  const state = {
    prefs: Core.sanitizePrefs(), mode: "normal", host: null, list: null, button: null,
    socket: null, socketChannel: "", reconnectTimer: 0, reconnectDelay: 1000,
    vodId: "", vodTimer: 0, vodPolling: false, vodRequestController: null, vodGeneration: 0,
    vodCursor: "", vodCursorBlocked: false, vodHasNext: false, vodFetchedUntil: -1, vodLastFetchAt: 0, vodRetryAt: 0,
    vodQueue: [], vodKnown: new Set(), vodPlaybackOffset: 0, vodDomMessages: new Map(), vodOwnerLookup: false,
    observer: null, playerObserver: null, watchedPlayer: null, reconcileTimer: 0, positionFrame: 0, popupWatchUntil: 0, dragging: null, seen: new Set(), composer: null, composerOpen: false,
    emotes: new Map(), emotesLoadedFor: "", emotesGeneration: 0, roomState: {}, badges: new Map(),
    // Tu usuario (cookie «login» de Twitch, solo el nombre) para resaltar menciones.
    selfLogin: readSelfLogin(),
    // Para autocompletar con Tab: emotes de Twitch vistos en el chat y nombres de quien escribe.
    seenTwitchEmotes: new Map(), chatters: new Set(), completion: null,
    followChat: true, unseenCount: 0, jumpButton: null, tooltip: null, userCard: null, userHistory: new Map(), shutdown: false,
    userScrollAt: 0, scrollbarHeld: false
  };

  function theatreDetected() {
    if (document.querySelector("[data-a-player-state='theatre'], [data-player-state='theatre'], .theatre-mode")) return true;
    const button = document.querySelector(SELECTORS.theatreButton);
    const label = `${button?.getAttribute("aria-label") || ""} ${button?.getAttribute("title") || ""}`.toLowerCase();
    if (/(exit|salir|cerrar).*(theatre|teatro)|(theatre|teatro).*(exit|salir|cerrar)/.test(label)) return true;
    const rect = first(SELECTORS.player)?.getBoundingClientRect();
    return Boolean(rect && innerWidth > 0 && rect.width / innerWidth >= 0.72 && rect.height / innerHeight >= 0.68);
  }

  const currentMode = () => Core.modeFor(document, theatreDetected());
  const currentChannel = () => Core.channelFromPath(location.pathname);
  const currentVodId = () => Core.videoIdFromPath(location.pathname);

  function storageSet(patch) {
    state.prefs = Core.sanitizePrefs({ ...state.prefs, ...patch });
    syncWriter.push(patch);
    persistLocalPrefs();
    applyVisuals();
    reconcile();
  }

  function createButton() {
    const controls = first(SELECTORS.controls);
    if (!controls) return null;
    let button = controls.querySelector("#tco-player-button");
    if (button) { state.button = button; return button; }
    button = document.createElement("button");
    button.id = "tco-player-button";
    button.type = "button";
    button.setAttribute("aria-label", "Mostrar chat superpuesto");
    button.title = "Chat superpuesto";
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v12H9l-5 4V4Zm3 4v2h10V8H7Zm0 4v2h7v-2H7Z"/></svg>';
    button.addEventListener("click", () => storageSet({ enabled: !state.prefs.enabled }));
    controls.prepend(button);
    state.button = button;
    return button;
  }

  function makeToolbar() {
    const toolbar = document.createElement("div");
    toolbar.className = "tco-toolbar";
    toolbar.innerHTML = `
      <label title="Fondo">◐ <input data-tco="opacity" type="range" min="0" max="80" step="5"></label>
      <label title="Texto">Aa <input data-tco="fontScale" type="range" min="75" max="150" step="5"></label>
      <button type="button" data-tco="reset" title="Restablecer posición y tamaño">↺</button>
      <button type="button" data-tco="close" title="Cerrar">×</button>
      <span class="tco-confirm" hidden>¿Restablecer posición y tamaño?
        <button type="button" data-tco="confirm-reset">Sí</button><button type="button" data-tco="cancel-reset">No</button></span>`;
    for (const input of toolbar.querySelectorAll("input")) input.addEventListener("change", syncWriter.flush);
    toolbar.querySelector("[data-tco='opacity']").addEventListener("input", (e) => storageSet({ opacity: Number(e.target.value) / 100 }));
    toolbar.querySelector("[data-tco='fontScale']").addEventListener("input", (e) => storageSet({ fontScale: Number(e.target.value) / 100 }));
    // Restablecer pide confirmación en la propia barra (un confirm() nativo
    // sacaría al reproductor de pantalla completa).
    const confirm = toolbar.querySelector(".tco-confirm");
    let confirmTimer = 0;
    const askReset = (asking) => {
      clearTimeout(confirmTimer);
      toolbar.classList.toggle("is-confirming", asking);
      confirm.hidden = !asking;
      if (asking) confirmTimer = setTimeout(() => askReset(false), 6000);
    };
    toolbar.querySelector("[data-tco='reset']").addEventListener("click", () => askReset(true));
    toolbar.querySelector("[data-tco='cancel-reset']").addEventListener("click", () => askReset(false));
    toolbar.querySelector("[data-tco='confirm-reset']").addEventListener("click", () => {
      askReset(false);
      const key = Core.rectKey(state.mode);
      storageSet({ [key]: { ...Core.DEFAULTS[key] } });
    });
    toolbar.querySelector("[data-tco='close']").addEventListener("click", () => storageSet({ enabled: false }));
    return toolbar;
  }

  const COMPOSER_PLACEHOLDER = "Escribe un mensaje… (Esc para cerrar)";

  function makeComposer() {
    const composer = document.createElement("form");
    composer.className = "tco-composer";
    composer.innerHTML = '<div class="tco-notice" role="status" hidden></div><div class="tco-suggestions" hidden></div><textarea rows="1" maxlength="500" aria-label="Mensaje del chat"></textarea><button type="submit">Enviar</button>';
    const editor = composer.querySelector("textarea");
    composer.addEventListener("submit", (event) => {
      event.preventDefault();
      sendLiveMessage(editor);
    });
    editor.addEventListener("keydown", (event) => {
      if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (completeWord(editor, event.shiftKey ? -1 : 1)) event.preventDefault();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendLiveMessage(editor);
      }
    });
    editor.addEventListener("input", resetCompletion);
    editor.addEventListener("blur", resetCompletion);
    composer.addEventListener("pointerdown", (event) => event.stopPropagation());
    state.composer = composer;
    updateComposerPlaceholder();
    return composer;
  }

  // ---------- Autocompletado con Tab ----------

  // Candidatos: emotes de 7TV/BTTV/FFZ cargados y emotes de Twitch vistos en el
  // chat; con «@», los nombres de quien ha escrito. Tab avanza y Mayús+Tab retrocede.
  function completionCandidates(word) {
    if (word.startsWith("@")) return [...state.chatters].reverse().map((name) => `@${name}`);
    return [...state.emotes.keys(), ...state.seenTwitchEmotes.keys()];
  }

  function emoteImageFor(name) {
    return state.emotes.get(name)?.src || state.seenTwitchEmotes.get(name) || "";
  }

  function completeWord(editor, direction) {
    let completion = state.completion;
    if (!completion || editor.selectionStart !== completion.end || editor.selectionEnd !== completion.end) {
      const { start, word } = Core.wordBeforeCursor(editor.value, editor.selectionStart);
      if (!word) return false;
      const matches = Core.findCompletions(word, completionCandidates(word));
      if (!matches.length) return false;
      completion = state.completion = { start, end: editor.selectionStart, matches, index: direction > 0 ? -1 : 0 };
    }
    completion.index = (completion.index + direction + completion.matches.length) % completion.matches.length;
    const replacement = `${completion.matches[completion.index]} `;
    editor.value = editor.value.slice(0, completion.start) + replacement + editor.value.slice(completion.end);
    completion.end = completion.start + replacement.length;
    editor.setSelectionRange(completion.end, completion.end);
    renderSuggestions();
    return true;
  }

  function renderSuggestions() {
    const panel = state.composer?.querySelector(".tco-suggestions");
    const completion = state.completion;
    if (!panel) return;
    panel.hidden = !completion;
    if (!completion) return;
    // Se muestran hasta 8 candidatos alrededor del seleccionado.
    const first = Math.max(0, Math.min(completion.index - 3, completion.matches.length - 8));
    panel.replaceChildren(...completion.matches.slice(first, first + 8).map((name, offset) => {
      const item = document.createElement("span");
      item.className = "tco-suggestion";
      item.classList.toggle("is-selected", first + offset === completion.index);
      const src = emoteImageFor(name);
      if (src) {
        const image = document.createElement("img");
        image.src = src;
        image.alt = "";
        item.append(image);
      }
      item.append(document.createTextNode(name));
      return item;
    }));
    if (completion.matches.length > 8) {
      const more = document.createElement("span");
      more.className = "tco-suggestion-count";
      more.textContent = `${completion.index + 1}/${completion.matches.length}`;
      panel.append(more);
    }
  }

  function resetCompletion() {
    if (!state.completion) return;
    state.completion = null;
    renderSuggestions();
  }

  // Muestra los modos del canal (solo seguidores, modo lento…) recibidos por ROOMSTATE.
  function updateComposerPlaceholder() {
    const editor = state.composer?.querySelector("textarea");
    if (!editor) return;
    const modes = Core.describeRoomState(state.roomState);
    editor.placeholder = modes.length ? `${COMPOSER_PLACEHOLDER} · ${modes.join(" · ")}` : COMPOSER_PLACEHOLDER;
  }

  // Con el overlay desactivado también se puede escribir: se monta solo la caja
  // de escritura (sin mensajes ni conexión al chat) y se quita al cerrarla.
  function openComposer() {
    if (!currentChannel() || !first(SELECTORS.player)) return;
    state.mode = currentMode();
    if (!state.host?.isConnected) mount(!state.prefs.enabled);
    if (!state.composer) return;
    state.composerOpen = true;
    state.composer.hidden = false;
    const editor = state.composer.querySelector("textarea");
    editor.focus();
    setTimeout(() => editor.focus(), 0);
  }

  // Quita el foco de la caja del overlay o de la de Twitch, para que las
  // teclas siguientes vuelvan a ser atajos del reproductor.
  function releaseChatFocus() {
    const focused = document.activeElement;
    if (focused && (state.composer?.contains(focused) || focused.closest?.(SELECTORS.chatInput.join(",")))) focused.blur();
  }

  function closeComposer() {
    const wasOpen = state.composerOpen;
    state.composerOpen = false;
    releaseChatFocus();
    // Si Twitch tenía abierta una ventana (inicio de sesión, normas…), al
    // cerrarse con el mismo Esc devuelve el foco a su caja de chat.
    if (wasOpen) for (const delay of [0, 150, 400]) setTimeout(() => { if (!state.composerOpen) releaseChatFocus(); }, delay);
    if (state.composer) {
      state.composer.hidden = true;
      const editor = state.composer.querySelector("textarea");
      editor.value = "";
      editor.disabled = false;
      renderComposerNotice(null);
      resetCompletion();
    }
    if (wasOpen && !state.prefs.enabled) reconcile();
  }

  // Panel encima de la caja de escritura con avisos propios o copiados del
  // chat de Twitch. Cada acción pulsa el botón original y reintenta el envío.
  function renderComposerNotice(notices) {
    const panel = state.composer?.querySelector(".tco-notice");
    if (!panel) return;
    const list = (Array.isArray(notices) ? notices : [notices]).filter(Boolean);
    panel.replaceChildren();
    panel.hidden = !list.length;
    if (!list.length) return;
    const editor = state.composer.querySelector("textarea");
    editor.disabled = false;
    for (const notice of list) {
      const section = document.createElement("section");
      const text = document.createElement("p");
      text.textContent = notice.text;
      section.append(text);
      if (notice.actions?.length) {
        const actions = document.createElement("div");
        actions.className = "tco-notice-actions";
        for (const action of notice.actions) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = action.label;
          button.addEventListener("click", () => {
            action.element.click();
            renderComposerNotice(null);
            setTimeout(() => sendLiveMessage(editor), 700);
          });
          actions.append(button);
        }
        section.append(actions);
      }
      panel.append(section);
    }
    editor.focus();
  }

  // Escribe en la caja de chat de Twitch. Devuelve false si no consigue el
  // foco: execCommand escribe en el elemento enfocado, y sin esta comprobación
  // el texto acabaría duplicado en la caja del overlay.
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // En Firefox, execCommand("insertText") llega al editor de Twitch (Slate)
  // tal cual; en Chromium (Chrome, Brave…) el texto aparece en pantalla pero
  // Slate no lo registra. cloneInto solo existe en los scripts de contenido de
  // Firefox, así que la página no puede alterar esta comprobación.
  const isFirefox = typeof globalThis.cloneInto === "function";

  async function setNativeChatText(input, text) {
    input.focus();
    if (document.activeElement !== input) return false;
    if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
      // React ignora asignaciones directas a .value; hay que usar el setter nativo del prototipo correcto.
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, text);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      return true;
    }
    const selectAll = () => {
      const range = document.createRange();
      range.selectNodeContents(input);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    };
    // En Chromium se envía a Slate un beforeinput con el texto. Slate
    // sincroniza la selección de forma asíncrona, así que hay que esperar un
    // poco antes o el evento no inserta nada. En Firefox se usa execCommand
    // directamente, sin espera, como siempre.
    for (const delay of isFirefox ? [] : [60, 200]) {
      selectAll();
      await sleep(delay);
      if (document.activeElement !== input) return false;
      const event = new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
      input.dispatchEvent(event);
      await sleep(30);
      if (nativeChatText(input).trim() === text) return true;
      // Si nadie atendió el evento no es un editor Slate: se usa execCommand.
      if (!event.defaultPrevented) break;
    }
    selectAll();
    // Si Twitch rechaza la inserción (p. ej. con las normas del chat pendientes)
    // no se fuerza el texto en Slate: rompería su estado. Se trata como bloqueo.
    if (!document.execCommand("insertText", false, text) && !input.hasAttribute("data-slate-editor")) {
      input.textContent = text;
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
    return true;
  }

  // En pantalla completa Twitch oculta la columna del chat (display: none) y su
  // caja no admite el foco. Durante el envío se muestra de forma invisible y
  // luego se restaura tal cual estaba.
  function revealNativeChat(input) {
    const changed = [];
    for (let node = input.parentElement; node && node !== document.body; node = node.parentElement) {
      if (getComputedStyle(node).display !== "none") continue;
      changed.push([node, node.getAttribute("style")]);
      node.style.setProperty("display", "flex", "important");
    }
    const outer = changed.at(-1)?.[0];
    if (outer) {
      const hidden = { position: "fixed", left: "0", top: "0", width: "340px", height: "600px", opacity: "0", "pointer-events": "none" };
      for (const [property, value] of Object.entries(hidden)) outer.style.setProperty(property, value, "important");
    }
    return () => {
      for (const [node, style] of changed) {
        if (style === null) node.removeAttribute("style");
        else node.setAttribute("style", style);
      }
    };
  }

  function nativeChatText(input) {
    if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) return input.value;
    // En Slate el texto real está en [data-slate-string]; el placeholder no cuenta.
    const strings = input.querySelectorAll("[data-slate-string]");
    if (strings.length) return [...strings].map((node) => node.textContent).join("");
    return input.querySelector("[data-slate-placeholder]") ? "" : input.textContent;
  }

  // checkVisibility acepta los nombres nuevos y antiguos de sus opciones según la versión del navegador.
  const isVisible = (element, opacity = false) => element.checkVisibility?.({
    visibilityProperty: true, checkVisibilityCSS: true, opacityProperty: opacity, checkOpacity: opacity
  }) ?? true;
  const pendingChatRules = () => [...document.querySelectorAll(SELECTORS.chatRulesButton)].some(isVisible);

  // Sube desde un botón hasta la tarjeta que lo contiene, sin llegar a
  // envolver la caja de chat ni la lista de mensajes.
  function noticeCardFor(button, scope, nativeInput) {
    let card = button;
    for (let parent = button.parentElement; parent && parent !== scope && scope.contains(parent); parent = parent.parentElement) {
      if (parent.contains(nativeInput) || (parent.innerText || "").length > 1200) break;
      card = parent;
    }
    return card;
  }

  function describeNotice(notice) {
    const controls = [...notice.querySelectorAll("button, a[href]")].map((element) => ({ element, label: element.innerText?.trim() || "" }));
    const actions = controls.filter(({ element, label }) => label && !/cerrar|close|descartar|dismiss/i.test(`${element.getAttribute("aria-label") || ""} ${label}`));
    const labels = new Set(controls.map((control) => control.label));
    const text = notice.innerText.split("\n").map((line) => line.trim()).filter((line) => line && !labels.has(line)).join("\n");
    return { text: text.slice(0, 400), actions: actions.map((action) => ({ ...action, label: action.label.slice(0, 40) })) };
  }

  // Busca los avisos que Twitch muestra junto a su caja de chat cuando no deja
  // escribir: normas del canal, solo seguidores, solo suscriptores…
  function findChatNotices(nativeInput) {
    const scope = nativeInput.closest(SELECTORS.chatScope.join(","));
    const root = scope || document.body;
    const usable = (element) => !element.contains(nativeInput) && !state.host?.contains(element) && isVisible(element) && element.innerText?.trim();
    const found = [...root.querySelectorAll(SELECTORS.chatNotices.join(","))].filter(usable);
    // Las normas del canal salen en un diálogo modal colgado del <body>, fuera
    // de la columna del chat.
    for (const button of document.querySelectorAll(SELECTORS.chatRulesButton)) {
      const card = button.closest("[role='dialog']") || noticeCardFor(button, document.body, nativeInput);
      if (usable(card)) found.push(card);
    }
    // Las tarjetas de normas no siempre llevan marcas reconocibles: se localizan
    // por su botón de aceptar. Solo dentro de la columna del chat, para no
    // confundirlas con botones del resto de la página.
    if (scope) {
      for (const button of scope.querySelectorAll("button")) {
        if (isVisible(button) && SELECTORS.acceptButtonText.test(button.innerText || "")) {
          const card = noticeCardFor(button, scope, nativeInput);
          if (usable(card)) found.push(card);
        }
      }
    }
    const unique = [...new Set(found)].filter((element, _, all) => !all.some((other) => other !== element && other.contains(element)));
    const seenTexts = new Set();
    return unique.map(describeNotice)
      .filter((notice) => (notice.text || notice.actions.length) && !seenTexts.has(notice.text) && seenTexts.add(notice.text))
      .sort((a, b) => b.actions.length - a.actions.length);
  }

  function sendLiveMessage(editor) {
    const text = editor?.value.trim();
    if (!text || editor.disabled) return;
    const nativeInput = first(SELECTORS.chatInput);
    if (!nativeInput || !first(SELECTORS.chatSend)) {
      renderComposerNotice({ text: "No se encuentra el chat de Twitch. Ábrelo o inicia sesión para poder escribir." });
      return;
    }
    renderComposerNotice(null);
    editor.disabled = true;
    const restoreChat = revealNativeChat(nativeInput);
    const finish = (sent, fallbackText) => {
      // Los avisos se leen antes de volver a ocultar la columna del chat.
      const notices = sent || !state.composerOpen ? [] : findChatNotices(nativeInput);
      restoreChat();
      if (document.activeElement === nativeInput) nativeInput.blur();
      editor.disabled = false;
      if (!state.composerOpen) return;
      if (sent) closeComposer();
      else renderComposerNotice(notices.length ? notices : { text: fallbackText || "Twitch no ha enviado el mensaje. Revisa el chat de Twitch e inténtalo de nuevo." });
    };
    // Twitch actualiza su estado de React después del evento input; esperamos
    // a que el texto llegue a su caja y el botón se habilite, hacemos un único
    // clic y comprobamos que la caja se vacía. Las normas pendientes abren un
    // diálogo modal que impide escribir, así que el texto nunca llega: eso
    // cuenta como bloqueo, no como envío.
    let attempts = 0;
    const trySend = () => {
      if (!state.composerOpen) { finish(false); return; }
      if (pendingChatRules()) { finish(false); return; }
      const sendButton = first(SELECTORS.chatSend);
      if (sendButton && !sendButton.disabled && nativeChatText(nativeInput).trim()) {
        sendButton.click();
        setTimeout(() => finish(!pendingChatRules() && (nativeChatText(nativeInput).trim() === "" || !nativeInput.isConnected)), 800);
      } else if (++attempts < 10) {
        setTimeout(trySend, 100);
      } else {
        finish(false);
      }
    };
    // Se deja un instante para que la columna mostrada tenga diseño antes de enfocarla.
    setTimeout(async () => {
      if (!state.composerOpen) { finish(false); return; }
      if (!await setNativeChatText(nativeInput, text)) {
        finish(false, "No se puede escribir en el chat de Twitch desde aquí. Sal de pantalla completa o abre el chat e inténtalo de nuevo.");
        return;
      }
      setTimeout(trySend, 100);
    }, 50);
  }

  function isInteractiveTarget(target) {
    return Boolean(target?.closest?.("input, textarea, select, button, a[href], [contenteditable=''], [contenteditable='true'], [role='button'], [role='textbox'], [role='menuitem']"));
  }

  function handleComposerShortcut(event) {
    if (state.shutdown) return;
    if (event.key === "Escape" && state.userCard) {
      event.preventDefault();
      closeUserCard();
      return;
    }
    if (event.key === "Escape" && state.composerOpen) {
      event.preventDefault();
      closeComposer();
      return;
    }
    if (event.key !== "Enter" || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (state.composerOpen || !currentChannel() || !first(SELECTORS.player) || isInteractiveTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    openComposer();
  }

  function mount(composerOnly = false) {
    const player = first(SELECTORS.player);
    if (!player) return false;
    if (!state.host?.isConnected) {
      const host = document.createElement("section");
      host.id = "tco-overlay";
      host.setAttribute("aria-label", "Mensajes del chat de Twitch");
      host.addEventListener("pointerdown", (event) => {
        // La barra se arrastra como el resto de la caja, salvo sus controles.
        if (event.target.closest(".tco-toolbar label, .tco-toolbar button, .tco-resize, .tco-jump, .tco-name, .tco-reply")) return;
        // La barra de scroll de la lista no debe iniciar un arrastre de la caja.
        if (event.target === state.list && event.offsetX >= state.list.clientWidth) return;
        startPointer(event, "drag");
      });
      host.append(makeToolbar());
      state.composer = makeComposer();
      state.composer.hidden = true;
      host.append(state.composer);
      const list = document.createElement("div");
      list.className = "tco-messages";
      list.setAttribute("role", "log");
      list.setAttribute("aria-live", "polite");
      list.addEventListener("scroll", onListScroll, { passive: true });
      // Solo estos gestos cuentan como scroll del usuario (ver onListScroll).
      const markUserScroll = () => { state.userScrollAt = performance.now(); };
      list.addEventListener("wheel", markUserScroll, { passive: true });
      list.addEventListener("touchmove", markUserScroll, { passive: true });
      list.addEventListener("pointerdown", (event) => {
        if (event.offsetX < list.clientWidth) return;
        // Arrastre de la barra de scroll: dura hasta soltar el botón.
        state.scrollbarHeld = true;
        document.addEventListener("pointerup", () => { state.scrollbarHeld = false; markUserScroll(); }, { once: true });
      });
      list.addEventListener("mouseover", (event) => {
        const image = event.target.closest?.(".tco-emote, .tco-badge");
        if (image) showEmoteTooltip(image);
      });
      list.addEventListener("mouseout", (event) => {
        const selector = ".tco-emote, .tco-badge";
        if (event.target.closest?.(selector) && event.relatedTarget?.closest?.(selector) !== event.target.closest(selector)) hideEmoteTooltip();
      });
      list.addEventListener("click", (event) => {
        const name = event.target.closest?.(".tco-name");
        if (name) openUserCard(name);
        const reply = event.target.closest?.(".tco-reply[data-parent-id]");
        if (reply) jumpToMessage(reply.dataset.parentId);
      });
      // Si la caja cambia de alto (p. ej. al aparecer los controles) o un emote
      // termina de cargar y alarga su mensaje, sigue pegada abajo.
      const stickToBottom = () => { if (state.followChat) list.scrollTop = list.scrollHeight; };
      new ResizeObserver(stickToBottom).observe(list);
      list.addEventListener("load", stickToBottom, true);
      host.append(list);
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "tco-jump";
      jump.hidden = true;
      jump.addEventListener("click", () => scrollChatToBottom());
      host.append(jump);
      state.jumpButton = jump;
      const resize = document.createElement("div");
      resize.className = "tco-resize";
      resize.addEventListener("pointerdown", (e) => startPointer(e, "resize"));
      host.append(resize);
      (document.fullscreenElement || document.body).append(host);
      state.host = host;
      state.list = list;
    } else {
      const target = document.fullscreenElement || document.body;
      if (state.host.parentElement !== target) target.append(state.host);
    }
    state.host.classList.toggle("is-composer-only", composerOnly);
    if (composerOnly) {
      disconnect();
      stopVod();
      resetMessages();
      applyVisuals();
      return true;
    }
    const vodId = currentVodId();
    if (vodId) startVod(vodId);
    else {
      if (state.vodId) { stopVod(); resetMessages(); }
      connect(currentChannel());
    }
    applyVisuals();
    return true;
  }

  function unmount() {
    hideEmoteTooltip();
    closeUserCard();
    state.host?.remove();
    state.host = state.list = state.composer = null;
    state.composerOpen = false;
    disconnect();
    stopVod();
    resetMessages();
  }

  function resetMessages() {
    state.followChat = true;
    state.unseenCount = 0;
    if (state.jumpButton) state.jumpButton.hidden = true;
    hideEmoteTooltip();
    state.seen.clear();
    state.vodQueue = [];
    state.userHistory.clear();
    closeUserCard();
    state.list?.replaceChildren();
  }

  function applyVisuals() {
    if (state.button) {
      const active = state.prefs.enabled;
      state.button.classList.toggle("is-active", active);
      state.button.setAttribute("aria-pressed", String(active));
      state.button.setAttribute("aria-label", active ? "Ocultar chat superpuesto" : "Mostrar chat superpuesto");
    }
    if (!state.host) return;
    const rect = state.prefs[Core.rectKey(state.mode)];
    const playerRect = first(SELECTORS.player)?.getBoundingClientRect();
    if (!playerRect || playerRect.width <= 0 || playerRect.height <= 0) return;
    const top = playerRect.top + playerRect.height * rect.y / 100;
    let height = playerRect.height * rect.height / 100;
    // Con los controles de Twitch visibles, la caja se recorta para quedar por
    // encima de la barra inferior y no bloquear sus botones.
    const barTop = state.dragging ? null : visibleControlBarTop();
    if (barTop !== null) height = Math.max(0, Math.min(height, barTop - 6 - top));
    const left = playerRect.left + playerRect.width * rect.x / 100;
    const width = playerRect.width * rect.width / 100;
    // Algunas extensiones (7TV, FFZ…) dejan en modo teatro la cabecera y la
    // ficha del canal por encima del reproductor: se recorta hasta lo visible.
    if (!state.dragging) {
      const bottom = visiblePlayerBottom(left + width / 2, top, top + height);
      height = Math.max(0, Math.min(height, bottom - 6 - top));
    }
    state.host.classList.toggle("is-dragging", Boolean(state.dragging));
    // Si un menú del reproductor (ajustes, calidad…) se cruza con la caja, la
    // caja se oculta y deja pasar los clics hasta que el menú se cierre.
    const box = { left, top, right: left + width, bottom: top + height };
    const yielding = !state.dragging && openPopups().some((popup) => intersects(box, popup));
    state.host.classList.toggle("is-yielding", yielding);
    if (yielding) hideEmoteTooltip();
    Object.assign(state.host.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    state.host.style.setProperty("--tco-background", String(state.prefs.opacity));
    state.host.style.setProperty("--tco-font-scale", String(state.prefs.fontScale));
    state.host.querySelector("[data-tco='opacity']").value = String(state.prefs.opacity * 100);
    state.host.querySelector("[data-tco='fontScale']").value = String(state.prefs.fontScale * 100);
  }

  function isShown(element, boundary) {
    // Twitch marca la visibilidad de los controles con data-a-visible; si no
    // existe, se comprueba la opacidad de la cadena de ancestros.
    const flagged = element.closest("[data-a-visible]");
    if (flagged && boundary.contains(flagged)) return flagged.getAttribute("data-a-visible") === "true";
    for (let node = element; node && node !== boundary.parentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) < 0.1) return false;
    }
    return true;
  }

  function visibleControlBarTop() {
    const player = first(SELECTORS.player);
    if (!player) return null;
    const tops = SELECTORS.controlBar
      .map((selector) => player.querySelector(selector))
      .filter((element) => element && isShown(element, player))
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.height > 0)
      .map((box) => box.top);
    return tops.length ? Math.min(...tops) : null;
  }

  // ¿Lo que se ve en (x, y) es el reproductor? Se ignora el propio overlay.
  function playerVisibleAt(player, x, y) {
    const hit = document.elementsFromPoint(x, y).find((element) => !state.host?.contains(element));
    return Boolean(hit && (player.contains(hit) || hit.contains(player)));
  }

  // Límite inferior real del reproductor en la columna x: lo que otra pieza de
  // la página tapa por abajo (o lo que queda fuera de la ventana) no cuenta.
  function visiblePlayerBottom(x, top, bottom) {
    const player = first(SELECTORS.player);
    bottom = Math.min(bottom, innerHeight);
    if (!player || bottom <= top || x < 0 || x >= innerWidth) return bottom;
    if (playerVisibleAt(player, x, bottom - 1)) return bottom;
    // Búsqueda binaria: la zona tapada es una franja continua desde abajo.
    let low = top;
    let high = bottom - 1;
    if (!playerVisibleAt(player, x, Math.max(0, low))) return bottom;
    while (high - low > 2) {
      const middle = (low + high) / 2;
      if (playerVisibleAt(player, x, middle)) low = middle;
      else high = middle;
    }
    return Math.floor(low) + 1;
  }

  function openPopups() {
    const root = document.fullscreenElement || document;
    return [...root.querySelectorAll(SELECTORS.popups.join(","))]
      .filter((element) => !state.host?.contains(element) && element !== state.userCard && isVisible(element, true))
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
  }

  const intersects = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  // Detecta cuándo Twitch muestra u oculta sus controles para recolocar la caja.
  function watchPlayer() {
    const player = first(SELECTORS.player);
    if (player === state.watchedPlayer) return;
    state.playerObserver?.disconnect();
    state.watchedPlayer = player;
    if (!player) return;
    state.playerObserver = new MutationObserver(() => {
      schedulePosition();
      // Repite tras la transición de opacidad de los controles.
      setTimeout(schedulePosition, 350);
    });
    state.playerObserver.observe(player, { attributes: true, subtree: true, attributeFilter: ["data-a-visible", "class"] });
  }

  // Recoloca la caja en cada fotograma durante un instante tras abrirse o
  // cerrarse un menú, hasta que termina su animación.
  function followPopupAnimation(duration = 400) {
    const running = state.popupWatchUntil > performance.now();
    state.popupWatchUntil = performance.now() + duration;
    if (running) return;
    const step = () => {
      applyVisuals();
      if (performance.now() < state.popupWatchUntil) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // El overlay es position: fixed, así que hay que seguir al reproductor cuando
  // la página se desplaza (sobre todo en modo normal).
  function schedulePosition() {
    if (state.shutdown || state.positionFrame || !state.host) return;
    state.positionFrame = requestAnimationFrame(() => {
      state.positionFrame = 0;
      applyVisuals();
    });
  }

  // ---------- Directo (IRC) ----------

  function connect(channel) {
    if (!channel || (state.socket && state.socketChannel === channel && state.socket.readyState <= 1)) return;
    const channelChanged = state.socketChannel !== channel;
    if (state.socketChannel && channelChanged) resetMessages();
    disconnect(false);
    state.socketChannel = channel;
    state.roomState = {};
    updateComposerPlaceholder();
    // En una reconexión al mismo canal se conservan los emotes ya cargados.
    if (channelChanged || !state.emotes.size) resetThirdPartyEmotes();
    const socket = new WebSocket("wss://irc-ws.chat.twitch.tv:443");
    state.socket = socket;
    socket.addEventListener("open", () => {
      state.reconnectDelay = 1000;
      socket.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      socket.send("PASS SCHMOOPIIE");
      socket.send(`NICK justinfan${Math.floor(10000 + Math.random() * 89999)}`);
      socket.send(`JOIN #${channel}`);
    });
    socket.addEventListener("message", (event) => handleIrc(event.data));
    socket.addEventListener("close", () => {
      if (state.socket === socket) state.socket = null;
      scheduleReconnect(channel);
    });
    socket.addEventListener("error", () => socket.close());
  }

  function disconnect(clearChannel = true) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = 0;
    const socket = state.socket;
    state.socket = null;
    if (socket && socket.readyState <= 1) socket.close();
    if (clearChannel) state.socketChannel = "";
  }

  function scheduleReconnect(channel) {
    if (state.socket || !state.host?.isConnected || !state.prefs.enabled || currentChannel() !== channel) return;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = setTimeout(() => connect(channel), state.reconnectDelay);
    state.reconnectDelay = Math.min(state.reconnectDelay * 2, 30000);
  }

  function handleIrc(payload) {
    for (const line of String(payload).split("\r\n")) {
      if (!line) continue;
      if (line.startsWith("PING")) { state.socket?.send(line.replace(/^PING/, "PONG")); continue; }
      if (line.includes(" ROOMSTATE ")) {
        const tags = Core.parseTags(line.slice(1, line.indexOf(" ")));
        if (tags["room-id"]) loadChannelEmotes(tags["room-id"]);
        state.roomState = { ...state.roomState, ...tags };
        updateComposerPlaceholder();
        continue;
      }
      if (line.includes(" RECONNECT ")) { state.socket?.close(); continue; }
      const moderation = Core.parseModeration(line);
      if (moderation) { applyModeration(moderation); continue; }
      const message = Core.parseIrcMessage(line);
      if (message) addMessage(message);
    }
  }

  // Los mensajes moderados no se quitan: se atenúan y se etiquetan.
  function applyModeration(event) {
    if (!state.list) return;
    const label = Core.moderationLabel(event);
    for (const row of state.list.querySelectorAll(".tco-message")) {
      const matches = event.type === "clear"
        || (event.type === "delete" && row.dataset.messageId === event.messageId)
        || ((event.type === "ban" || event.type === "timeout")
          && ((event.userId && row.dataset.userId === event.userId) || row.dataset.login === event.login));
      if (!matches) continue;
      // Una limpieza general no sustituye una etiqueta más concreta.
      if (event.type === "clear" && row.classList.contains("is-removed")) continue;
      let tag = row.querySelector(".tco-removed");
      if (!tag) {
        tag = document.createElement("span");
        tag.className = "tco-removed";
        row.prepend(tag);
      }
      tag.textContent = label;
      row.classList.add("is-removed");
    }
  }

  // ---------- VOD (chat replay) ----------

  function stopVod() {
    clearTimeout(state.vodTimer);
    state.vodTimer = 0;
    state.vodPolling = false;
    state.vodGeneration += 1;
    state.vodRequestController?.abort();
    state.vodRequestController = null;
    state.vodId = "";
    state.vodPlaybackOffset = 0;
    state.vodDomMessages.clear();
    state.vodOwnerLookup = false;
    state.vodCursorBlocked = false;
    resetVodFeed();
  }

  function resetVodFeed() {
    state.vodCursor = "";
    state.vodHasNext = false;
    state.vodFetchedUntil = -1;
    state.vodLastFetchAt = 0;
    state.vodRetryAt = 0;
    state.vodQueue = [];
    state.vodKnown.clear();
  }

  function startVod(videoId) {
    if (state.vodId === videoId) {
      // Reanuda el sondeo si se detuvo mientras el overlay estaba desmontado.
      if (!state.vodTimer && !state.vodPolling) pollVod(videoId);
      return;
    }
    stopVod();
    disconnect();
    resetMessages();
    state.vodId = videoId;
    resetThirdPartyEmotes();
    pollVod(videoId);
  }

  async function pollVod(videoId) {
    if (state.vodPolling || state.vodId !== videoId || !state.host?.isConnected || !state.prefs.enabled) return;
    clearTimeout(state.vodTimer);
    state.vodTimer = 0;
    state.vodPolling = true;
    const generation = state.vodGeneration;
    try {
      const video = first(["video"]);
      const offset = Math.max(0, Math.floor(video?.currentTime || 0));
      // Un salto en la línea de tiempo invalida lo descargado y lo mostrado.
      if (offset + 5 < state.vodPlaybackOffset || offset > state.vodPlaybackOffset + 30) {
        resetVodFeed();
        resetMessages();
      }
      state.vodPlaybackOffset = offset;
      await fillVodQueue(videoId, offset, generation);
      if (state.vodGeneration !== generation) return;
      flushVodComments(offset);
      syncVodDomMessages(false);
    } finally {
      if (state.vodGeneration === generation) {
        state.vodPolling = false;
        state.vodTimer = setTimeout(() => {
          state.vodTimer = 0;
          pollVod(videoId);
        }, 1500);
      }
    }
  }

  async function fillVodQueue(videoId, offset, generation) {
    if (Date.now() < state.vodRetryAt) {
      syncVodDomMessages(true);
      return;
    }
    if (state.vodFetchedUntil < 0) {
      if (!await fetchVodComments(videoId, { contentOffsetSeconds: offset }, generation)) return;
    }
    // Una página puede cubrir solo unos segundos en chats rápidos: seguimos el
    // cursor hasta tener mensajes suficientes por delante de la reproducción.
    // Si Twitch rechaza el cursor (comprobación de integridad), se pagina por
    // segundo del vídeo: es menos preciso en chats muy rápidos, pero no se atasca.
    for (let page = 0; page < VOD_MAX_PAGES_PER_POLL; page += 1) {
      if (!state.vodHasNext || state.vodFetchedUntil >= offset + VOD_LOOKAHEAD) break;
      if (!state.vodCursorBlocked && state.vodCursor) {
        if (await fetchVodComments(videoId, { cursor: state.vodCursor }, generation)) continue;
        if (state.vodGeneration !== generation) return;
        state.vodCursorBlocked = true;
        state.vodRetryAt = 0;
      }
      if (!await fetchVodComments(videoId, { contentOffsetSeconds: state.vodFetchedUntil + 1 }, generation)) return;
    }
    // Sin más páginas (p. ej. el VOD de un directo en curso): reconsulta cada poco.
    if (!state.vodHasNext && offset + VOD_LOOKAHEAD > state.vodFetchedUntil && Date.now() - state.vodLastFetchAt > VOD_RETRY_DELAY) {
      await fetchVodComments(videoId, { contentOffsetSeconds: Math.max(offset, state.vodFetchedUntil) }, generation);
    }
  }

  async function fetchVodComments(videoId, variables, generation) {
    const controller = new AbortController();
    state.vodRequestController = controller;
    const failed = () => {
      if (state.vodGeneration !== generation) return false;
      state.vodRetryAt = Date.now() + VOD_RETRY_DELAY;
      syncVodDomMessages(true);
      return false;
    };
    try {
      const response = await fetch("https://gql.twitch.tv/gql", {
        method: "POST",
        headers: VOD_GQL_HEADERS,
        signal: controller.signal,
        body: JSON.stringify([{
          operationName: "VideoCommentsByOffsetOrCursor",
          variables: { videoID: videoId, ...variables },
          extensions: { persistedQuery: { version: 1, sha256Hash: "b70a3591ff0f4e0313d126c6a1502d79a1c02baebb288227c582044aa76adf6a" } }
        }])
      });
      if (state.vodGeneration !== generation || state.vodId !== videoId) return false;
      if (!response.ok) return failed();
      const result = await response.json();
      if (state.vodGeneration !== generation || state.vodId !== videoId) return false;
      const video = result?.[0]?.data?.video;
      const comments = video?.comments;
      if (result?.[0]?.errors?.length || !comments) return failed();
      loadVodOwnerEmotes(video, videoId);
      const edges = comments.edges || [];
      let lastOffset = variables.contentOffsetSeconds ?? -1;
      for (const edge of edges) {
        const message = Core.normalizeVodComment(edge.node, videoId, edge.cursor);
        if (!message) continue;
        lastOffset = Math.max(lastOffset, message.offset);
        if (state.vodKnown.has(message.id)) continue;
        state.vodKnown.add(message.id);
        state.vodQueue.push(message);
      }
      trimCollection(state.vodKnown, 5000);
      state.vodCursor = edges.at(-1)?.cursor || state.vodCursor;
      state.vodHasNext = Boolean(comments.pageInfo?.hasNextPage);
      state.vodFetchedUntil = Math.max(state.vodFetchedUntil, lastOffset);
      state.vodLastFetchAt = Date.now();
      state.vodRetryAt = 0;
      return true;
    } catch (_) {
      // El VOD sigue reproduciéndose aunque el endpoint de chat falle.
      return controller.signal.aborted ? false : failed();
    } finally {
      if (state.vodRequestController === controller) state.vodRequestController = null;
    }
  }

  function loadVodOwnerEmotes(video, videoId) {
    const ownerId = video?.creator?.id || video?.owner?.id;
    if (ownerId) { loadChannelEmotes(ownerId); return; }
    if (state.vodOwnerLookup) return;
    state.vodOwnerLookup = true;
    fetch("https://gql.twitch.tv/gql", {
      method: "POST",
      headers: GQL_HEADERS,
      body: JSON.stringify({ query: "query($id: ID!) { video(id: $id) { owner { id } } }", variables: { id: videoId } })
    })
      .then((response) => response.ok ? response.json() : null)
      .then((result) => {
        const id = result?.data?.video?.owner?.id;
        if (id && state.vodId === videoId) loadChannelEmotes(id);
      })
      .catch(() => { /* Sin dueño conocido solo se muestran los emotes 7TV globales. */ });
  }

  function collectDomFragments(node, fragments = []) {
    for (const child of node.childNodes || []) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent) fragments.push({ text: child.textContent });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.matches("img")) fragments.push({ image: child.currentSrc || child.src, text: child.alt || "emote" });
        else collectDomFragments(child, fragments);
      }
    }
    return fragments;
  }

  function domMessageFromLine(line) {
    const body = line.querySelector(".seventv-chat-message-body, [data-a-target='chat-line-message-body'], .message") || line;
    const nameNode = line.querySelector(".seventv-chat-user-username, [data-a-target='chat-message-username'], .chat-author__display-name");
    const userNode = line.querySelector(".seventv-chat-user, [data-a-target='chat-author']");
    const text = body.textContent?.trim();
    const displayName = nameNode?.textContent?.trim();
    if (!text || !displayName) return null;
    return {
      id: line.getAttribute("msg-id") || line.getAttribute("data-id") || line.dataset.id || `dom-${displayName}-${text}`,
      userId: "",
      login: displayName,
      displayName,
      color: userNode?.style.color || nameNode?.style.color || "#b8b8c0",
      emotes: "",
      domFragments: collectDomFragments(body),
      text,
      action: false,
      offset: 0
    };
  }

  function enrichVodMessage(message) {
    const domMessage = state.vodDomMessages.get(message.id);
    if (!domMessage) return;
    message.domFragments = domMessage.domFragments;
    const row = state.list?.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
    const body = row?.querySelector(".tco-body");
    if (body) {
      body.replaceChildren();
      renderBody(body, message);
    }
  }

  // Lee el chat replay nativo: sirve para reutilizar los emotes que ya pinta
  // la página y, solo si la API falla, como fuente de mensajes de respaldo.
  function syncVodDomMessages(fallback) {
    const lines = [...document.querySelectorAll(
      "[data-a-target='chat-line-message'], .chat-line__message, .seventv-user-message[msg-id]"
    )];
    for (const line of lines.slice(-50)) {
      const message = domMessageFromLine(line);
      if (!message) continue;
      state.vodDomMessages.set(message.id, message);
      if (state.seen.has(message.id)) enrichVodMessage(message);
      else if (fallback && !state.vodKnown.has(message.id)) {
        state.vodKnown.add(message.id);
        addMessage(message);
      }
    }
    trimCollection(state.vodDomMessages, 500);
  }

  function flushVodComments(offset) {
    state.vodQueue.sort((a, b) => a.offset - b.offset);
    while (state.vodQueue.length && state.vodQueue[0].offset <= offset) {
      const message = state.vodQueue.shift();
      enrichVodMessage(message);
      addMessage(message);
    }
  }

  // ---------- Emotes de 7TV, BTTV y FFZ ----------

  // Si dos proveedores usan el mismo nombre, los del canal pisan a los globales
  // y, a igualdad, 7TV > BTTV > FFZ (el mismo orden que usan las extensiones).
  const EMOTE_PRIORITY = { FFZ: 1, BTTV: 2, "7TV": 3 };
  const httpsUrl = (url) => String(url || "").replace(/^\/\//, "https://");
  const scopeLabel = (channel) => channel ? "Emote del canal" : "Emote global";

  const EMOTE_PARSERS = {
    "7TV": (data, channel) => ((channel ? data.emote_set?.emotes : data.emotes) || []).map((emote) => {
      const host = emote.data?.host;
      const webp = (host?.files || []).filter((item) => item.name.endsWith(".webp"));
      const file = webp.find((item) => item.name === "2x.webp") || webp[0];
      if (!host?.url || !file) return null;
      const large = webp.find((item) => item.name === "4x.webp") || webp.at(-1);
      return [emote.name, {
        src: `https:${host.url}/${file.name}`, large: `https:${host.url}/${large.name}`,
        owner: emote.data?.owner?.display_name || emote.data?.owner?.username || "",
        original: emote.data?.name && emote.data.name !== emote.name ? emote.data.name : ""
      }];
    }),
    BTTV: (data, channel) => (channel ? [...(data.channelEmotes || []), ...(data.sharedEmotes || [])] : data || []).map((emote) => [emote.code, {
      src: `https://cdn.betterttv.net/emote/${emote.id}/2x.webp`, large: `https://cdn.betterttv.net/emote/${emote.id}/3x.webp`,
      owner: emote.user?.displayName || ""
    }]),
    FFZ: (data, channel) => {
      const setIds = channel ? Object.keys(data.sets || {}) : (data.default_sets || []).map(String);
      return setIds.flatMap((id) => data.sets?.[id]?.emoticons || []).map((emote) => {
        const urls = emote.animated || emote.urls || {};
        const src = urls["2"] || urls["1"];
        return src ? [emote.name, { src: httpsUrl(src), large: httpsUrl(urls["4"] || src), owner: emote.owner?.display_name || "" }] : null;
      });
    }
  };

  const EMOTE_SOURCES = {
    global: {
      "7TV": "https://7tv.io/v3/emote-sets/global",
      BTTV: "https://api.betterttv.net/3/cached/emotes/global",
      FFZ: "https://api.frankerfacez.com/v1/set/global"
    },
    channel: {
      "7TV": (roomId) => `https://7tv.io/v3/users/twitch/${roomId}`,
      BTTV: (roomId) => `https://api.betterttv.net/3/cached/users/twitch/${roomId}`,
      FFZ: (roomId) => `https://api.frankerfacez.com/v1/room/id/${roomId}`
    }
  };

  function resetThirdPartyEmotes() {
    state.emotesGeneration += 1;
    state.emotes.clear();
    state.emotesLoadedFor = "";
    state.badges.clear();
    for (const [provider, url] of Object.entries(EMOTE_SOURCES.global)) loadEmoteSet(provider, url, false);
    loadBadges("");
  }

  function loadChannelEmotes(roomId) {
    if (state.emotesLoadedFor === roomId) return;
    state.emotesLoadedFor = roomId;
    for (const [provider, url] of Object.entries(EMOTE_SOURCES.channel)) loadEmoteSet(provider, url(roomId), true);
    loadBadges(roomId);
  }

  function rerenderMessages() {
    state.list?.querySelectorAll(".tco-message").forEach((row) => {
      const body = row.querySelector(".tco-body");
      if (body && row._tcoMessage) {
        body.replaceChildren();
        renderBody(body, row._tcoMessage);
      }
      if (row._tcoMessage) renderBadges(row, row._tcoMessage);
    });
  }

  async function loadEmoteSet(provider, url, channel) {
    const generation = state.emotesGeneration;
    try {
      const response = await fetch(url);
      if (!response.ok) return;
      const data = await response.json();
      // Ignora respuestas que llegan después de cambiar de canal o de VOD.
      if (generation !== state.emotesGeneration) return;
      const priority = EMOTE_PRIORITY[provider] + (channel ? 10 : 0);
      for (const entry of EMOTE_PARSERS[provider](data, channel)) {
        if (!entry?.[0]) continue;
        const [name, info] = entry;
        if ((state.emotes.get(name)?.priority || 0) > priority) continue;
        state.emotes.set(name, { ...info, provider, scope: scopeLabel(channel), priority });
      }
      rerenderMessages();
    } catch (_) { /* Si un proveedor no responde, el resto de emotes y el texto siguen funcionando. */ }
  }

  // ---------- Insignias ----------

  // Las insignias globales se piden una vez; las del canal (subs, bits…) pisan a las globales.
  async function loadBadges(roomId) {
    const generation = state.emotesGeneration;
    const fields = "setID version title imageURL(size: DOUBLE) large: imageURL(size: QUADRUPLE)";
    const query = roomId
      ? { query: `query($id: ID!) { user(id: $id) { broadcastBadges { ${fields} } } }`, variables: { id: roomId } }
      : { query: `query { badges { ${fields} } }` };
    try {
      // Con Accept-Language Twitch devuelve los títulos traducidos («Moderador»…).
      const headers = { ...GQL_HEADERS, "Accept-Language": navigator.language || "es-ES" };
      const response = await fetch("https://gql.twitch.tv/gql", { method: "POST", headers, body: JSON.stringify(query) });
      if (!response.ok) return;
      const result = await response.json();
      if (generation !== state.emotesGeneration) return;
      const badges = roomId ? result?.data?.user?.broadcastBadges : result?.data?.badges;
      for (const badge of badges || []) {
        if (!badge?.setID || !badge.imageURL) continue;
        const key = `${badge.setID}/${badge.version}`;
        if (!roomId && state.badges.get(key)?.channel) continue;
        state.badges.set(key, { src: badge.imageURL, large: badge.large || badge.imageURL, title: badge.title || badge.setID, channel: Boolean(roomId) });
      }
      rerenderMessages();
    } catch (_) { /* Sin insignias, los mensajes se muestran igual. */ }
  }

  function renderBadges(row, message) {
    row.querySelector(".tco-badges")?.remove();
    const images = (message.badges || []).map((badge) => {
      const info = state.badges.get(`${badge.setID}/${badge.version}`);
      if (!info) return null;
      const image = document.createElement("img");
      image.className = "tco-badge";
      image.src = info.src;
      image.alt = info.title;
      // Misma ficha que los emotes, como la de Twitch al pasar el ratón.
      const months = Number(message.badgeInfo?.[badge.setID]);
      const detail = badge.setID === "subscriber" && months > 0 ? `${months} ${months === 1 ? "mes" : "meses"} suscrito` : "";
      image._tcoEmote = { name: info.title, large: info.large, provider: "", scope: detail, badge: true };
      return image;
    }).filter(Boolean);
    if (!images.length) return;
    const holder = document.createElement("span");
    holder.className = "tco-badges";
    holder.append(...images);
    row.querySelector(".tco-name")?.before(holder);
  }

  // ---------- Renderizado ----------

  function appendTextWithEmotes(parent, text) {
    for (const token of text.split(/(\s+)/)) {
      const emote = state.emotes.get(token);
      if (emote) parent.append(makeEmote(emote.src, token, emote));
      else parent.append(document.createTextNode(token));
    }
  }

  // info: { provider, scope, owner, original, large } para la ficha al pasar el ratón.
  function makeEmote(src, name, info = {}) {
    const image = document.createElement("img");
    image.className = "tco-emote";
    image.src = src;
    image.alt = name;
    image.loading = "eager";
    image._tcoEmote = { name, large: info.large || src, provider: info.provider || "Twitch", scope: info.scope || "", owner: info.owner || "", original: info.original || "" };
    return image;
  }

  function rememberTwitchEmote(name, id) {
    if (!name || /\s/.test(name)) return;
    state.seenTwitchEmotes.delete(name);
    state.seenTwitchEmotes.set(name, twitchEmoteUrl(id));
    trimCollection(state.seenTwitchEmotes, 1000);
  }

  const twitchEmoteInfo = (id) => ({ provider: "Twitch", scope: "Emote de Twitch", large: `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/3.0` });

  function domEmoteInfo(src) {
    const provider = /7tv\.app/.test(src) ? "7TV" : /betterttv/.test(src) ? "BTTV" : /frankerfacez/.test(src) ? "FFZ" : "Twitch";
    return { provider, scope: provider === "Twitch" ? "Emote de Twitch" : "", large: src.replace(/\/[123]x\.(webp|avif|png|gif)$/, "/4x.$1").replace(/\/[12]\.0$/, "/3.0") };
  }

  // ---------- Ficha de emote ----------

  function showEmoteTooltip(image) {
    const info = image._tcoEmote;
    if (!info) return;
    if (!state.tooltip) {
      state.tooltip = document.createElement("div");
      state.tooltip.id = "tco-emote-tooltip";
      state.tooltip.setAttribute("role", "tooltip");
    }
    const tooltip = state.tooltip;
    const preview = document.createElement("img");
    preview.src = info.large;
    preview.alt = "";
    const name = document.createElement("strong");
    name.textContent = info.name;
    const title = document.createElement("div");
    title.className = "tco-tooltip-title";
    title.append(name);
    if (info.provider) {
      const provider = document.createElement("span");
      provider.className = "tco-tooltip-provider";
      provider.textContent = info.provider;
      title.append(provider);
    }
    tooltip.classList.toggle("is-badge", Boolean(info.badge));
    const lines = [info.original && `Alias de ${info.original}`, info.owner && `por ${info.owner}`, info.scope].filter(Boolean).map((text) => {
      const line = document.createElement("span");
      line.textContent = text;
      return line;
    });
    tooltip.replaceChildren(preview, title, ...lines);
    (document.fullscreenElement || document.body).append(tooltip);
    const anchor = image.getBoundingClientRect();
    const box = tooltip.getBoundingClientRect();
    const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - box.width / 2), innerWidth - box.width - 8);
    const above = anchor.top - box.height - 8;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${above >= 8 ? above : anchor.bottom + 8}px`;
  }

  function hideEmoteTooltip() {
    state.tooltip?.remove();
  }

  // ---------- Ficha de usuario ----------

  // Como la tarjeta de Twitch al pulsar un nombre: banner, avatar, insignias,
  // antigüedad de la cuenta, seguidores y su historial (el nombre abre el perfil).
  function openUserCard(nameElement) {
    const message = nameElement.closest(".tco-message")?._tcoMessage;
    const login = (message?.login || "").toLowerCase();
    if (!/^[a-z0-9_]{1,25}$/.test(login)) return;
    if (state.userCard?.dataset.login === login) { closeUserCard(); return; }
    closeUserCard();
    hideEmoteTooltip();
    const card = document.createElement("div");
    card.id = "tco-user-card";
    card.dataset.login = login;
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", `Perfil de ${message.displayName}`);
    card.innerHTML = `
      <div class="tco-card-banner"></div>
      <button type="button" class="tco-card-close" title="Cerrar">×</button>
      <div class="tco-card-head"><img class="tco-card-avatar" alt=""><div>
        <a class="tco-card-name" target="_blank" rel="noopener noreferrer"></a>
        <div class="tco-card-badges"></div></div></div>
      <div class="tco-card-info"></div>
      <div class="tco-card-divider"></div>
      <div class="tco-card-history"><span class="tco-history-empty">Todavía no hay mensajes suyos.</span></div>`;
    card.querySelector(".tco-card-divider").textContent = state.vodId ? "Mensajes en este vídeo" : "Mensajes en este chat";
    const name = card.querySelector(".tco-card-name");
    name.textContent = message.displayName;
    name.href = `https://www.twitch.tv/${login}`;
    name.title = "Abrir perfil";
    const badges = nameElement.closest(".tco-message").querySelector(".tco-badges");
    if (badges) card.querySelector(".tco-card-badges").append(...[...badges.children].map((badge) => {
      const copy = badge.cloneNode();
      copy._tcoEmote = badge._tcoEmote;
      return copy;
    }));
    card.querySelector(".tco-card-close").addEventListener("click", closeUserCard);
    const imageSelector = ".tco-badge, .tco-emote";
    card.addEventListener("mouseover", (event) => { const image = event.target.closest?.(imageSelector); if (image) showEmoteTooltip(image); });
    card.addEventListener("mouseout", (event) => { if (event.target.closest?.(imageSelector)) hideEmoteTooltip(); });
    card.querySelector(".tco-card-history").addEventListener("click", (event) => {
      const row = event.target.closest(".tco-history-row");
      if (row) jumpToMessage(row.dataset.messageId);
    });
    state.userCard = card;
    (document.fullscreenElement || document.body).append(card);
    for (const entry of state.userHistory.get(login) || []) appendHistoryRow(card, entry);
    card._tcoAnchor = nameElement.getBoundingClientRect();
    placeUserCard();
    document.addEventListener("pointerdown", closeUserCardOutside, true);
    loadUserCard(card, login);
  }

  // Se recoloca al llegar los datos, porque la ficha crece.
  function placeUserCard() {
    const card = state.userCard;
    if (!card) return;
    const anchor = card._tcoAnchor;
    const box = card.getBoundingClientRect();
    const left = Math.min(Math.max(8, anchor.left), innerWidth - box.width - 8);
    const below = anchor.bottom + 6;
    card.style.left = `${left}px`;
    const top = below + box.height <= innerHeight - 8 ? below : anchor.top - box.height - 6;
    card.style.top = `${Math.max(8, Math.min(top, innerHeight - box.height - 8))}px`;
  }

  async function loadUserCard(card, login) {
    const info = card.querySelector(".tco-card-info");
    info.textContent = "Cargando…";
    try {
      const response = await fetch("https://gql.twitch.tv/gql", {
        method: "POST",
        headers: GQL_HEADERS,
        body: JSON.stringify({
          query: "query($login: String!) { user(login: $login) { profileImageURL(width: 70) bannerImageURL createdAt description followers { totalCount } } }",
          variables: { login }
        })
      });
      const user = (await response.json())?.data?.user;
      if (state.userCard !== card) return;
      if (!user) { info.textContent = "No se ha encontrado la cuenta."; return; }
      if (user.profileImageURL) card.querySelector(".tco-card-avatar").src = user.profileImageURL;
      if (user.bannerImageURL) card.querySelector(".tco-card-banner").style.backgroundImage = `url("${user.bannerImageURL}")`;
      const lines = [];
      if (user.createdAt) {
        const created = new Date(user.createdAt).toLocaleDateString(navigator.language || "es-ES", { day: "numeric", month: "long", year: "numeric" });
        lines.push(`Cuenta creada el ${created}`);
      }
      const followers = user.followers?.totalCount;
      if (Number.isFinite(followers)) lines.push(`${followers.toLocaleString(navigator.language || "es-ES")} ${followers === 1 ? "seguidor" : "seguidores"}`);
      info.replaceChildren(...lines.map((text) => {
        const line = document.createElement("span");
        line.textContent = text;
        return line;
      }));
      if (user.description) {
        const description = document.createElement("p");
        description.textContent = user.description;
        info.append(description);
      }
      placeUserCard();
    } catch (_) {
      if (state.userCard === card) info.textContent = "No se ha podido cargar el perfil.";
    }
  }

  function closeUserCardOutside(event) {
    if (!state.userCard || state.userCard.contains(event.target) || event.target.closest?.(".tco-name")) return;
    closeUserCard();
  }

  function closeUserCard() {
    state.userCard?.remove();
    state.userCard = null;
    document.removeEventListener("pointerdown", closeUserCardOutside, true);
  }

  // ---------- Desplazamiento por el historial ----------

  const isAtBottom = (list) => list.scrollHeight - list.scrollTop - list.clientHeight < 24;

  function onListScroll() {
    hideEmoteTooltip();
    const following = isAtBottom(state.list);
    if (following === state.followChat) return;
    // Al cambiar el tamaño de la caja (modo teatro, pantalla completa…) o al
    // moverla de sitio, el navegador también desplaza la lista. Eso no debe
    // dejar de seguir el chat: solo lo hace un scroll del usuario.
    const byUser = state.scrollbarHeld || performance.now() - state.userScrollAt < USER_SCROLL_WINDOW;
    if (!following && !byUser) {
      state.list.scrollTop = state.list.scrollHeight;
      return;
    }
    state.followChat = following;
    if (following) {
      state.unseenCount = 0;
      state.jumpButton.hidden = true;
    }
  }

  // Lleva al mensaje al que responde otro (o a uno del historial de la ficha)
  // y lo resalta un momento, para leer el chat de ese instante.
  function jumpToMessage(id) {
    const row = id && [...(state.list?.children || [])].find((element) => element.dataset.messageId === id);
    if (!row || row.hidden) {
      showToast("Ese mensaje ya no está en el chat");
      return;
    }
    // Deja de seguir el chat al momento (si no, el siguiente mensaje devolvería
    // la lista abajo) y muestra el botón para volver al final.
    state.followChat = false;
    state.userScrollAt = performance.now();
    if (state.jumpButton) {
      state.jumpButton.textContent = state.unseenCount ? state.jumpButton.textContent : "↓ Volver al final";
      state.jumpButton.hidden = false;
    }
    const list = state.list;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - row.offsetHeight) / 2;
    row.classList.remove("is-highlighted");
    void row.offsetWidth;
    row.classList.add("is-highlighted");
    setTimeout(() => row.classList.remove("is-highlighted"), 2200);
  }

  function showToast(text) {
    if (!state.host) return;
    state.host.querySelector(".tco-toast")?.remove();
    const toast = document.createElement("div");
    toast.className = "tco-toast";
    toast.setAttribute("role", "status");
    toast.textContent = text;
    state.host.append(toast);
    setTimeout(() => toast.remove(), 2500);
  }

  const MAX_USER_HISTORY = 100;

  // Guarda los mensajes de cada usuario vistos en esta sesión para la ficha.
  function rememberUserMessage(message) {
    const login = (message.login || "").toLowerCase();
    if (!login) return;
    const entry = { message, at: state.vodId ? null : Date.now() };
    const history = state.userHistory.get(login) || [];
    state.userHistory.delete(login);
    history.push(entry);
    if (history.length > MAX_USER_HISTORY) history.shift();
    state.userHistory.set(login, history);
    trimCollection(state.userHistory, 500);
    if (state.userCard?.dataset.login === login) appendHistoryRow(state.userCard, entry, true);
  }

  function formatHistoryTime(entry) {
    if (entry.at) return new Date(entry.at).toLocaleTimeString(navigator.language || "es-ES", { hour: "2-digit", minute: "2-digit" });
    const total = Math.max(0, Math.floor(entry.message.offset || 0));
    const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
    return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`;
  }

  function appendHistoryRow(card, entry, live = false) {
    const list = card.querySelector(".tco-card-history");
    if (!list) return;
    const stuck = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
    const { message } = entry;
    const row = document.createElement("div");
    row.className = "tco-history-row";
    row.dataset.messageId = message.id;
    row.title = "Ver en el chat";
    const time = document.createElement("span");
    time.className = "tco-history-time";
    time.textContent = formatHistoryTime(entry);
    const name = document.createElement("span");
    name.className = "tco-name";
    name.style.color = message.color;
    name.textContent = `${message.displayName}:`;
    const body = document.createElement("span");
    renderBody(body, message);
    row.append(time, name, document.createTextNode(" "), body);
    renderBadges(row, message);
    list.querySelector(".tco-history-empty")?.remove();
    list.append(row);
    if (list.children.length > MAX_USER_HISTORY) list.firstElementChild.remove();
    if (!live || stuck) list.scrollTop = list.scrollHeight;
  }

  function scrollChatToBottom() {
    state.followChat = true;
    state.unseenCount = 0;
    if (state.jumpButton) state.jumpButton.hidden = true;
    if (state.list) state.list.scrollTop = state.list.scrollHeight;
  }

  const twitchEmoteUrl = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;


  function renderBody(parent, message) {
    if (message.domFragments?.length) {
      for (const fragment of message.domFragments) {
        if (fragment.image) parent.append(makeEmote(fragment.image, fragment.text, domEmoteInfo(fragment.image)));
        else appendTextWithEmotes(parent, fragment.text || "");
      }
      return;
    }
    if (message.fragments?.length) {
      for (const fragment of message.fragments) {
        const token = fragment.text || fragment.emoticon?.token || "";
        const emote = fragment.emote || fragment.emoticon;
        // En los VODs `id` es "emoteID;desde;hasta": el ID real va antes del ";".
        const id = String(emote?.emoteID || emote?.emoteId || emote?.emoticonID || emote?.emoticonId || emote?.id || "").split(";")[0];
        if (id) {
          rememberTwitchEmote(token, id);
          parent.append(makeEmote(twitchEmoteUrl(id), token, twitchEmoteInfo(id)));
        }
        else appendTextWithEmotes(parent, token);
      }
      return;
    }
    for (const part of Core.splitTwitchEmotes(message.text, Core.twitchEmoteRanges(message.emotes))) {
      if (part.emoteId) {
        rememberTwitchEmote(part.text, part.emoteId);
        parent.append(makeEmote(twitchEmoteUrl(part.emoteId), part.text, twitchEmoteInfo(part.emoteId)));
      }
      else appendTextWithEmotes(parent, part.text);
    }
  }

  function addMessage(message) {
    if (!state.list || state.seen.has(message.id)) return;
    state.seen.add(message.id);
    const row = document.createElement("div");
    row.className = "tco-message";
    row.classList.toggle("is-action", Boolean(message.action));
    row.classList.toggle("is-mention", Core.isMention(message, state.selfLogin));
    row.dataset.messageId = message.id;
    row.dataset.userId = message.userId || "";
    row.dataset.login = (message.login || "").toLowerCase();
    row._tcoMessage = message;
    // Los mensajes filtrados se guardan ocultos para poder mostrarlos si se quita el filtro.
    row.hidden = Core.shouldHideMessage(message, state.prefs);
    if (message.reply) {
      const reply = document.createElement("div");
      reply.className = "tco-reply";
      reply.textContent = `↪ Respondiendo a @${message.reply.displayName}: ${message.reply.body}`;
      if (message.reply.id) {
        reply.dataset.parentId = message.reply.id;
        reply.title = "Ir al mensaje original";
      }
      row.append(reply);
    }
    const name = document.createElement("span");
    name.className = "tco-name";
    name.style.color = message.color;
    name.textContent = `${message.displayName}:`;
    const body = document.createElement("span");
    body.className = "tco-body";
    renderBody(body, message);
    row.append(name, document.createTextNode(" "), body);
    renderBadges(row, message);
    rememberChatter(message.displayName);
    rememberUserMessage(message);
    state.list.append(row);
    const limit = state.followChat ? MAX_MESSAGES : MAX_BACKLOG;
    while (state.list.children.length > limit) {
      const old = state.list.firstElementChild;
      // Al quitar mensajes de arriba mientras se lee, se compensa el scroll para que no salte.
      const height = state.followChat ? 0 : old.offsetHeight;
      state.seen.delete(old?.dataset.messageId);
      old?.remove();
      if (height) state.list.scrollTop -= height;
    }
    if (state.followChat) {
      state.list.scrollTop = state.list.scrollHeight;
    } else if (!row.hidden) {
      state.unseenCount += 1;
      state.jumpButton.textContent = `↓ ${state.unseenCount} ${state.unseenCount === 1 ? "mensaje nuevo" : "mensajes nuevos"}`;
      state.jumpButton.hidden = false;
    }
  }

  // Vuelve a aplicar los filtros a los mensajes ya mostrados cuando cambian los ajustes.
  function applyFilters() {
    state.list?.querySelectorAll(".tco-message").forEach((row) => {
      if (row._tcoMessage) row.hidden = Core.shouldHideMessage(row._tcoMessage, state.prefs);
    });
    if (state.followChat && state.list) state.list.scrollTop = state.list.scrollHeight;
  }

  function rememberChatter(displayName) {
    if (!displayName) return;
    state.chatters.delete(displayName);
    state.chatters.add(displayName);
    trimCollection(state.chatters, 500);
  }

  // ---------- Arrastre y redimensión ----------

  function startPointer(event, kind) {
    if (!state.host) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const key = Core.rectKey(state.mode);
    const player = first(SELECTORS.player);
    if (!player) return;
    state.dragging = { kind, key, startX: event.clientX, startY: event.clientY, rect: { ...state.prefs[key] }, player: player.getBoundingClientRect() };
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", endPointer, { once: true });
  }

  function onPointerMove(event) {
    const d = state.dragging;
    if (!d) return;
    const dx = Core.pixelDeltaToPercent(event.clientX - d.startX, d.player.width);
    const dy = Core.pixelDeltaToPercent(event.clientY - d.startY, d.player.height);
    const next = d.kind === "drag"
      ? Core.sanitizeRect({ ...d.rect, x: d.rect.x + dx, y: d.rect.y + dy }, d.rect)
      : Core.sanitizeRect({ ...d.rect, width: d.rect.width + dx, height: d.rect.height + dy }, d.rect);
    state.prefs = Core.sanitizePrefs({ ...state.prefs, [d.key]: next });
    applyVisuals();
  }

  function endPointer() {
    if (!state.dragging) return;
    const key = state.dragging.key;
    syncWriter.push({ [key]: state.prefs[key] });
    syncWriter.flush();
    persistLocalPrefs();
    state.dragging = null;
    document.removeEventListener("pointermove", onPointerMove);
    applyVisuals();
  }

  // Twitch muta el DOM constantemente; en vez de reiniciar el temporizador con
  // cada cambio (lo que podría aplazarlo indefinidamente), se agrupan en una
  // ejecución como mucho cada 80 ms.
  function reconcile() {
    if (state.shutdown || state.reconcileTimer) return;
    state.reconcileTimer = setTimeout(() => {
      state.reconcileTimer = 0;
      state.mode = currentMode();
      const available = Boolean(currentChannel() || currentVodId());
      const button = createButton();
      if (button) button.hidden = !available;
      if (state.prefs.enabled && available) mount();
      // Con el overlay desactivado solo se mantiene la caja de escritura si está abierta.
      else if (state.composerOpen && currentChannel()) mount(true);
      else unmount();
      watchPlayer();
      applyVisuals();
    }, 80);
  }

  // Al recargar o actualizar la extensión, la instancia anterior puede seguir
  // en la página (o dejar su overlay huérfano) y verse dos chats superpuestos.
  // La nueva instancia pide a las anteriores que se apaguen y borra sus restos.
  const INSTANCE_EVENT = "tco-instance-started";
  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  function shutdown() {
    if (state.shutdown) return;
    state.shutdown = true;
    clearTimeout(state.reconcileTimer);
    state.observer?.disconnect();
    state.playerObserver?.disconnect();
    unmount();
    state.button?.remove();
  }

  document.dispatchEvent(new CustomEvent(INSTANCE_EVENT, { detail: instanceId }));
  document.addEventListener(INSTANCE_EVENT, (event) => { if (event.detail !== instanceId) shutdown(); });
  document.querySelectorAll("#tco-overlay, #tco-player-button, #tco-emote-tooltip").forEach((element) => element.remove());

  chrome.storage.sync.get(null, (stored) => {
    if (state.shutdown) return;
    const localPrefs = readLocalPrefs();
    const hasLocalPrefs = Object.keys(localPrefs).length > 0;
    const needsTransparentMigration = stored.transparentOverlayVersion !== 1;
    const needsAutoMigration = stored.autoOverlayVersion !== 2;
    state.prefs = Core.sanitizePrefs({
      ...Core.DEFAULTS,
      ...localPrefs,
      ...stored,
      ...(needsTransparentMigration && !hasLocalPrefs ? { opacity: 0 } : {}),
      ...(needsAutoMigration && !hasLocalPrefs ? { enabled: true } : {})
    });
    persistLocalPrefs();
    if (needsTransparentMigration || needsAutoMigration) {
      chrome.storage.sync.set({
        ...(needsTransparentMigration ? { opacity: 0, transparentOverlayVersion: 1 } : {}),
        ...(needsAutoMigration ? { enabled: true, autoOverlayVersion: 2 } : {})
      }, () => void chrome.runtime.lastError);
    }
    const popupSelector = SELECTORS.popups.join(",");
    const isPopupNode = (node) => node.nodeType === Node.ELEMENT_NODE && (node.matches(popupSelector) || node.querySelector(popupSelector));
    state.observer = new MutationObserver((mutations) => {
      const external = mutations.filter((mutation) => !mutation.target.closest?.("#tco-overlay"));
      if (!external.length) return;
      // Los menús que se abren fuera del reproductor se atienden ya, antes del
      // siguiente pintado, y se siguen vigilando mientras dura su animación de
      // entrada (pueden insertarse con opacidad 0 y aparecer después).
      if (external.some((mutation) => mutation.target.closest?.(popupSelector)
        || [...mutation.addedNodes, ...mutation.removedNodes].some(isPopupNode))) {
        applyVisuals();
        followPopupAnimation();
      }
      reconcile();
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("fullscreenchange", reconcile);
    document.addEventListener("click", (event) => {
      if (event.target.closest(SELECTORS.theatreButton)) {
        setTimeout(reconcile, 100);
        setTimeout(reconcile, 400);
        setTimeout(reconcile, 1000);
      }
    }, true);
    document.addEventListener("keydown", handleComposerShortcut, true);
    // Intro pulsado dentro de una extensión de Twitch (iframe sobre el vídeo).
    addEventListener("message", (event) => {
      if (state.shutdown || !/^https:\/\/[a-z0-9-]+\.ext-twitch\.tv$/.test(event.origin)) return;
      if (event.data?.source !== "tco-frame" || event.data?.type !== "open-composer") return;
      if (!state.composerOpen && currentChannel()) openComposer();
    });
    addEventListener("scroll", schedulePosition, { capture: true, passive: true });
    addEventListener("resize", reconcile);
    addEventListener("popstate", reconcile);
    addEventListener("pagehide", syncWriter.flush);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync" || state.shutdown) return;
      // Ignora ecos de escrituras propias más antiguas que el valor local actual.
      const patch = Object.fromEntries(Object.entries(changes)
        .filter(([key]) => !syncWriter.isPending(key) && key !== state.dragging?.key)
        .map(([key, value]) => [key, value.newValue]));
      if (!Object.keys(patch).length) return;
      state.prefs = Core.sanitizePrefs({ ...state.prefs, ...patch });
      persistLocalPrefs();
      if (["hideBots", "hideCommands", "hiddenUsers"].some((key) => key in patch)) applyFilters();
      reconcile();
    });
    reconcile();
  });
})();

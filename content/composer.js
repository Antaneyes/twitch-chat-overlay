(function () {
  "use strict";

  const T = globalThis.__tco;
  if (!T) return;
  const { Core, SELECTORS, state, first, sleep, isFirefox, isVisible, currentChannel, currentMode } = T;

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
    const startIndex = Math.max(0, Math.min(completion.index - 3, completion.matches.length - 8));
    panel.replaceChildren(...completion.matches.slice(startIndex, startIndex + 8).map((name, offset) => {
      const item = document.createElement("span");
      item.className = "tco-suggestion";
      item.classList.toggle("is-selected", startIndex + offset === completion.index);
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
    if (!state.host?.isConnected) T.mount(!state.prefs.enabled);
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
    if (wasOpen && !state.prefs.enabled) T.reconcile();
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

  // ---------- Envío a través del chat nativo de Twitch ----------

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
      T.closeUserCard();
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

  Object.assign(T, { makeComposer, updateComposerPlaceholder, openComposer, closeComposer, handleComposerShortcut });
})();

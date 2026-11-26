(function () {
  "use strict";
  const Core = globalThis.TCOCore;
  const ids = ["enabled", "opacity", "fontScale", "rectKey", "width", "height", "reset", "hideBots", "hideCommands", "hiddenUsers"];
  const elements = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
  const outputs = Object.fromEntries(["opacity", "fontScale", "width", "height"].map((id) => [id, document.getElementById(`${id}Value`)]));
  const writer = Core.createPatchWriter((patch) => chrome.storage.sync.set(patch, () => void chrome.runtime.lastError));
  let current = Core.sanitizePrefs();

  const percent = (value) => `${Math.round(value)} %`;
  const selectedKey = () => elements.rectKey.value === "fullscreenRect" ? "fullscreenRect" : "theatreRect";

  function render(raw) {
    current = Core.sanitizePrefs(raw);
    const rect = current[selectedKey()];
    elements.enabled.checked = current.enabled;
    elements.hideBots.checked = current.hideBots;
    elements.hideCommands.checked = current.hideCommands;
    // No se pisa la lista mientras se está escribiendo en ella.
    if (document.activeElement !== elements.hiddenUsers) elements.hiddenUsers.value = current.hiddenUsers.join(", ");
    elements.opacity.value = String(current.opacity * 100);
    elements.fontScale.value = String(current.fontScale * 100);
    elements.width.value = String(rect.width);
    elements.height.value = String(rect.height);
    outputs.opacity.textContent = percent(current.opacity * 100);
    outputs.fontScale.textContent = percent(current.fontScale * 100);
    outputs.width.textContent = percent(rect.width);
    outputs.height.textContent = percent(rect.height);
  }

  function save(patch) {
    current = Core.sanitizePrefs({ ...current, ...patch });
    writer.push(patch);
  }

  function resizePatch(dimension, value) {
    const key = selectedKey();
    return { [key]: Core.sanitizeRect({ ...current[key], [dimension]: value }, current[key]) };
  }

  function bindSlider(id, toPatch) {
    elements[id].addEventListener("input", () => {
      outputs[id].textContent = percent(elements[id].value);
      save(toPatch(Number(elements[id].value)));
    });
    elements[id].addEventListener("change", writer.flush);
  }

  chrome.storage.sync.get(Core.DEFAULTS, render);

  // En Firefox (MV3) el acceso a los sitios puede quedar sin conceder: entonces
  // la extensión solo se ejecuta en una pestaña tras pulsarla en el menú de
  // extensiones, y el botón del reproductor aparece unas veces sí y otras no.
  const origins = chrome.runtime.getManifest().host_permissions || [];
  const warning = document.getElementById("permissionWarning");
  const checkPermissions = () => chrome.permissions.contains({ origins }, (granted) => { warning.hidden = Boolean(granted); });
  checkPermissions();
  document.getElementById("grantPermissions").addEventListener("click", () => {
    // La petición debe hacerse directamente en el clic para que el navegador la acepte.
    chrome.permissions.request({ origins }, (granted) => {
      if (!granted) return;
      warning.hidden = true;
      chrome.tabs?.reload?.();
    });
  });
  elements.enabled.addEventListener("change", () => {
    save({ enabled: elements.enabled.checked });
    writer.flush();
  });
  for (const id of ["hideBots", "hideCommands"]) {
    elements[id].addEventListener("change", () => {
      save({ [id]: elements[id].checked });
      writer.flush();
    });
  }
  // Se guarda mientras se escribe (por si el popup se cierra sin salir del campo) y se normaliza al salir.
  elements.hiddenUsers.addEventListener("input", () => save({ hiddenUsers: Core.parseUserList(elements.hiddenUsers.value) }));
  elements.hiddenUsers.addEventListener("change", () => {
    const hiddenUsers = Core.parseUserList(elements.hiddenUsers.value);
    elements.hiddenUsers.value = hiddenUsers.join(", ");
    save({ hiddenUsers });
    writer.flush();
  });
  bindSlider("opacity", (value) => ({ opacity: value / 100 }));
  bindSlider("fontScale", (value) => ({ fontScale: value / 100 }));
  bindSlider("width", (value) => resizePatch("width", value));
  bindSlider("height", (value) => resizePatch("height", value));
  elements.rectKey.addEventListener("change", () => render(current));
  // Restablecer pide una segunda pulsación, como el botón de la caja.
  let confirmTimer = 0;
  const resetLabel = elements.reset.textContent;
  const askReset = (asking) => {
    clearTimeout(confirmTimer);
    elements.reset.classList.toggle("is-confirming", asking);
    elements.reset.textContent = asking ? "¿Seguro? Pulsa otra vez para restablecer" : resetLabel;
    if (asking) confirmTimer = setTimeout(() => askReset(false), 4000);
  };
  elements.reset.addEventListener("click", () => {
    if (!elements.reset.classList.contains("is-confirming")) { askReset(true); return; }
    askReset(false);
    // Restablece aspecto y posición; los filtros se conservan.
    const { hideBots, hideCommands, hiddenUsers, ...defaults } = Core.DEFAULTS;
    const reset = { ...defaults, enabled: true, theatreRect: { ...Core.DEFAULTS.theatreRect }, fullscreenRect: { ...Core.DEFAULTS.fullscreenRect }, autoOverlayVersion: 2 };
    writer.flush();
    chrome.storage.sync.set(reset, () => render({ ...current, ...reset }));
  });
  addEventListener("pagehide", writer.flush);
  chrome.storage.onChanged.addListener((changes, area) => {
    // Mientras haya cambios propios pendientes, no repintamos para que el
    // slider no salte a un valor anterior.
    if (area !== "sync" || Object.keys(changes).some(writer.isPending)) return;
    chrome.storage.sync.get(Core.DEFAULTS, render);
  });
})();

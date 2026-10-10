(function () {
  "use strict";

  // Las extensiones de Twitch (Heat, etc.) son iframes encima del vídeo: al
  // hacer clic en el vídeo el foco entra en ellos y las teclas ya no llegan a
  // la página. Este script reenvía el atajo de escritura a la página principal.
  if (window === window.top || globalThis.__tcoFrameLoaded) return;
  globalThis.__tcoFrameLoaded = true;

  const INTERACTIVE = "input, textarea, select, button, a[href], [contenteditable=''], [contenteditable='true'], [role='button'], [role='textbox'], [role='menuitem']";

  addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.target?.closest?.(INTERACTIVE)) return;
    window.top.postMessage({ source: "tco-frame", type: "open-composer" }, "https://www.twitch.tv");
  }, true);
})();

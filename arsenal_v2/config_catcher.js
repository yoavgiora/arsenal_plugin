// The config catcher. Chrome runs this file in every game ticket page as the
// page starts loading, before the site's own scripts, and in the page's own
// script world (manifest.json, content_scripts). It keeps a copy of the
// event's config, the answer the page itself asks for as it loads
// (GET /arsenal/EDP/Event/Config/<event>), so that a run reads the config
// without a request of its own, which the site refused with status 403 on
// 2026-12-19.
//
// It sends nothing, clicks nothing, and shows nothing. It wraps the page's
// XMLHttpRequest only to listen for that one answer, which reaches the site's
// code unchanged, and writes the copy into the page as a hidden JSON element,
// CONFIG_ELEMENT_ID, where the page steps read it: they run in the
// extension's own script world and see the page, not this world's variables.
// It does nothing more until a session starts, and nothing at all when none
// does.

(() => {
  const CONFIG_ELEMENT_ID = "arsenal-extension-config";
  const CONFIG_PATH = /\/arsenal\/EDP\/Event\/Config\/(\d+)/;

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const match = String(url).match(CONFIG_PATH);
    if (match) {
      this.addEventListener("load", () => keepCopy(match[1], this));
    }
    return open.call(this, method, url, ...rest);
  };

  // Writes the answer into the page, replacing an earlier copy. Only a whole
  // answer with status 200 is kept.
  function keepCopy(eventId, request) {
    if (request.status !== 200 || typeof request.responseText !== "string") {
      return;
    }
    document.getElementById(CONFIG_ELEMENT_ID)?.remove();
    const element = document.createElement("script");
    element.type = "application/json";
    element.id = CONFIG_ELEMENT_ID;
    element.dataset.eventId = eventId;
    element.textContent = request.responseText;
    document.documentElement.append(element);
  }
})();

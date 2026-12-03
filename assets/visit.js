/* Counts this page view: the path, the domain of the site that linked here (nothing more
   of the address) and whether this is a phone, tablet or computer. No cookie, no visitor id.
   /api/v adds the country and stores it; the privacy section of /terms says so.
   A browser that has opened the private dashboard is not counted. */
(function () {
  "use strict";
  try {
    if (navigator.webdriver) return;
    try { if (window.localStorage.getItem("oriphim.ops.self") === "1") return; } catch (e) {}
    var referrer = "";
    try {
      if (document.referrer) {
        var from = new URL(document.referrer);
        if (from.host !== window.location.host) referrer = from.hostname.toLowerCase();
      }
    } catch (e) {}
    var width = Math.min(window.screen ? window.screen.width : 1280, window.innerWidth || 1280);
    var device = width < 768 ? "mobile" : width < 1100 ? "tablet" : "desktop";
    var body = JSON.stringify({ p: window.location.pathname, r: referrer, d: device });
    if (navigator.sendBeacon && navigator.sendBeacon("/api/v", new Blob([body], { type: "application/json" }))) return;
    fetch("/api/v", { method: "POST", body: body, keepalive: true, headers: { "Content-Type": "application/json" } });
  } catch (e) {}
})();

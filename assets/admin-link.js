/* A footer shortcut for admins. When the account signed in on this browser is listed in
   ops_admins, the "© 2026 ORIPHIM, INC." line opens /analytics. It looks exactly the same;
   only the cursor changes on hover. Everyone else keeps plain text, and /analytics checks
   again for itself.

   No Supabase library is needed: it reads the session the site already keeps in this
   browser ("oriphim.auth") and asks the database once. A yes is remembered for that account
   on this browser, so the link also appears while the session token is being renewed. */
(function () {
  "use strict";

  var API = "https://kvcoyxofptmtaywdjbzo.supabase.co";
  var PUBLISHABLE_KEY = "sb_publishable_wRWOcUBzB0u-4zlM2qCcTQ_IovLSH7Q";
  var REMEMBER = "oriphim.ops.admin";
  var LINE = /©\s*2026\s+ORIPHIM,\s*INC\./i;

  function read(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function remember(id) {
    try {
      if (id) window.localStorage.setItem(REMEMBER, id);
      else window.localStorage.removeItem(REMEMBER);
    } catch (e) {}
  }

  function session() {
    try {
      var s = JSON.parse(read("oriphim.auth") || "null");
      if (s && s.currentSession) s = s.currentSession;
      return s && s.access_token && s.user && s.user.id ? s : null;
    } catch (e) {
      return null;
    }
  }

  function findLine() {
    var footer = document.querySelector("footer");
    if (!footer) return null;
    var walker = document.createTreeWalker(footer, NodeFilter.SHOW_TEXT);
    for (var node = walker.nextNode(); node; node = walker.nextNode()) {
      if (LINE.test(node.nodeValue) && !node.parentNode.closest("a")) return node;
    }
    return null;
  }

  function linkUp() {
    var node = findLine();
    if (!node) return;
    var match = node.nodeValue.match(LINE);
    var label = node.splitText(match.index);
    label.splitText(match[0].length);

    var a = document.createElement("a");
    a.href = "/analytics";
    // Inline styles outrank every footer link rule (including :hover), so it looks unchanged.
    var s = a.style;
    s.color = "inherit";
    s.font = "inherit";
    s.letterSpacing = "inherit";
    s.textTransform = "inherit";
    s.textDecoration = "none";
    s.display = "inline";
    s.border = "0";
    s.padding = "0";
    s.margin = "0";
    s.background = "none";
    s.boxShadow = "none";
    s.cursor = "pointer";
    label.parentNode.replaceChild(a, label);
    a.appendChild(label);
  }

  function start() {
    var s = session();
    if (!s) return;
    var id = s.user.id;
    if (read(REMEMBER) === id) linkUp();

    // Ask the database (row-level security answers only for this account itself).
    if (s.expires_at && s.expires_at * 1000 < Date.now() + 30000) return;
    fetch(API + "/rest/v1/ops_admins?select=user_id&user_id=eq." + encodeURIComponent(id), {
      headers: { apikey: PUBLISHABLE_KEY, Authorization: "Bearer " + s.access_token, Accept: "application/json" }
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (rows) {
        if (!Array.isArray(rows)) return;
        var admin = rows.length > 0;
        if (admin && read(REMEMBER) !== id) { remember(id); linkUp(); }
        else if (!admin && read(REMEMBER) === id) remember(null);
      })
      .catch(function () {});
  }

  try { start(); } catch (e) {}
})();

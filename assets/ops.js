/* The private operations page (oriphim.com/analytics).

   Who sees it: the database decides. Only accounts listed in public.ops_admins can read the
   ops_* tables (row-level security); for anyone else this script shows the site's 404 page,
   so the dashboard's markup never appears.

   Where the data comes from: agents report after each run through ops_report(), page views
   arrive through /api/v, and todos and document statuses are changed here. Every value is
   written with textContent, and a link is only made when it is https. */
(function () {
  "use strict";

  var sb = window.sb;
  var TZ = "America/Indiana/Indianapolis";
  try { TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || TZ; } catch (e) {}
  var REFRESH_MS = 60000;
  var TABLES = ["ops_agent_runs", "ops_events", "ops_todos", "ops_documents", "ops_pipeline", "site_visits", "ops_pause"];
  var GMAIL_DRAFTS = "https://mail.google.com/mail/?authuser=philv@oriphim.com#drafts";

  var state = { data: null, loading: false, again: false, timer: null, open: {}, pausing: false };

  /* ---------------------------------------------------------------- helpers */
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  function isHttps(url) { return typeof url === "string" && /^https:\/\/[^\s<>"]+$/.test(url); }
  function link(url, text, cls) {
    var a = el("a", cls, text);
    if (isHttps(url)) { a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; }
    return a;
  }
  function num(v) { var n = Number(v); return isFinite(n) && n >= 0 ? Math.round(n) : 0; }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : (many || one + "s")); }
  function empty(text) { return el("p", "ops-empty", text); }

  var dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  function dayKey(d) { return dayFmt.format(d); }
  function clock(d) {
    return d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })
      .replace(/\s?AM$/i, " a.m.").replace(/\s?PM$/i, " p.m.");
  }
  function when(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d)) return "";
    var now = new Date();
    var k = dayKey(d);
    if (k === dayKey(now)) return clock(d);
    if (k === dayKey(new Date(now.getTime() - 864e5))) return "yesterday " + clock(d);
    if (k === dayKey(new Date(now.getTime() + 864e5))) return "tomorrow " + clock(d);
    if (Math.abs(now - d) < 6 * 864e5) {
      return d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" }) + " " + clock(d);
    }
    return d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
  }

  var regions = null;
  try { regions = new Intl.DisplayNames(["en"], { type: "region" }); } catch (e) {}
  function country(code) {
    if (!code) return "";
    if (code === "T1") return "Tor";
    if (code === "XX") return "";
    try { return regions ? regions.of(code) : code; } catch (e) { return code; }
  }

  function showProblem(text) {
    var p = $("problem");
    p.textContent = text || "";
    p.hidden = !text;
  }

  /* ---------------------------------------------------------------- gate */
  function notFound() {
    return fetch("/404.html", { cache: "no-store", credentials: "same-origin" })
      .then(function (r) {
        if (!/text\/html/.test(r.headers.get("Content-Type") || "")) throw new Error("no page");
        return r.text();
      })
      .then(function (html) { document.open(); document.write(html); document.close(); })
      .catch(function () {
        document.title = "Page not found | Oriphim";
        clear(document.body).appendChild(el("p", "ops-empty", "Page not found."));
      });
  }

  function start() {
    if (!sb) return notFound();
    return sb.auth.getSession()
      .then(function (res) {
        var session = res && res.data && res.data.session;
        if (!session) return null;
        return sb.from("ops_admins").select("user_id").eq("user_id", session.user.id).maybeSingle()
          .then(function (check) { return check.error || !check.data ? null : session; });
      })
      .catch(function () { return null; })
      .then(function (session) {
        if (!session) return notFound();
        if (/[?&](code|error|error_description)=/.test(window.location.search)) {
          window.history.replaceState(null, "", window.location.pathname);
        }
        // This browser belongs to the admin: leave its own page views out of the counts.
        // and let the footer's copyright line link here (assets/admin-link.js).
        try {
          window.localStorage.setItem("oriphim.ops.self", "1");
          window.localStorage.setItem("oriphim.ops.admin", session.user.id);
        } catch (e) {}
        $("ops").hidden = false;
        wire();
        load();
        subscribe();
        window.setInterval(load, REFRESH_MS);
        window.setInterval(render, 30000);
        document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
        sb.auth.onAuthStateChange(function (event) { if (event === "SIGNED_OUT") window.location.replace("/"); });
      });
  }

  /* ---------------------------------------------------------------- data */
  function load() {
    if (state.loading) { state.again = true; return; }
    state.loading = true;
    var since = new Date(Date.now() - 2 * 864e5).toISOString();
    Promise.all([
      sb.from("ops_agents").select("*").order("sort"),
      sb.from("ops_agent_runs").select("*").order("finished_at", { ascending: false }).limit(80),
      sb.from("ops_events").select("*").order("at", { ascending: false }).limit(40),
      sb.from("site_visits").select("at,path,referrer_host,country,device").order("at", { ascending: false }).limit(25),
      sb.from("ops_todos").select("*").or('done_at.is.null,done_at.gte."' + since + '"')
        .order("created_at", { ascending: false }).limit(150),
      sb.from("ops_documents").select("*").order("updated_at", { ascending: false }).limit(40),
      sb.from("ops_pipeline").select("*").order("at", { ascending: false }).limit(1),
      sb.rpc("ops_traffic", { p_tz: TZ }),
      // Contact-form applications, as the reply watcher reports them.
      sb.from("ops_events").select("id,at,text,link").eq("kind", "contact")
        .order("at", { ascending: false }).limit(20),
      // The "Pause all" switch the agents check before each run.
      sb.from("ops_pause").select("paused,changed_at").maybeSingle()
    ]).then(function (res) {
      var failed = res.filter(function (r) { return r.error; });
      showProblem(failed.length ? "Some panels couldn't load (" + failed[0].error.message + "). Trying again in a minute." : "");
      state.data = {
        agents: res[0].data || [],
        runs: res[1].data || [],
        events: res[2].data || [],
        visits: res[3].data || [],
        todos: res[4].data || [],
        docs: res[5].data || [],
        pipe: (res[6].data || [])[0] || null,
        traffic: res[7].data || null,
        applications: res[8].data || [],
        pause: res[9].data || null,
        at: new Date()
      };
      render();
    }).catch(function () {
      showProblem("Couldn't reach the database. Trying again in a minute.");
    }).then(function () {
      state.loading = false;
      if (state.again) { state.again = false; load(); }
    });
  }

  function soon() {
    window.clearTimeout(state.timer);
    state.timer = window.setTimeout(load, 600);
  }

  function setLive(mode) {
    var live = $("live");
    live.setAttribute("data-state", mode);
    live.lastChild.textContent = mode === "live" ? "Live" : mode === "polling" ? "Every minute" : "Connecting";
    live.title = mode === "live" ? "Updates appear as they happen"
      : mode === "polling" ? "Live updates are unavailable; the page refreshes every minute" : "";
  }

  function subscribe() {
    try {
      var channel = sb.channel("ops-live");
      TABLES.forEach(function (table) {
        channel.on("postgres_changes", { event: "*", schema: "public", table: table }, soon);
      });
      channel.subscribe(function (status) {
        if (status === "SUBSCRIBED") setLive("live");
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") setLive("polling");
      });
    } catch (e) {
      setLive("polling");
    }
  }

  /* ---------------------------------------------------------------- render */
  function render() {
    var d = state.data;
    if (!d) return;
    renderHead(d);
    renderTiles(d);
    renderAgents(d);
    renderFeed(d);
    renderPipeline(d);
    renderTodos(d);
    renderTraffic(d);
    renderContact(d);
    renderDocs(d);
    renderLinks(d);
  }

  function latestRuns(runs) {
    var latest = {};
    runs.forEach(function (r) { if (!latest[r.agent]) latest[r.agent] = r; });
    return latest;
  }

  function pauseState() {
    var p = state.data && state.data.pause;
    return { on: !!(p && p.paused), since: p && p.changed_at ? new Date(p.changed_at) : null };
  }

  function agentState(agent, run) {
    var pause = pauseState();
    if (pause.on && (agent.built || run)) return { cls: "is-off", label: "paused" };
    if (!run) return agent.built ? { cls: "is-off", label: "no report yet" } : { cls: "is-off", label: "not built" };
    if (run.status === "failed") return { cls: "is-bad", label: "failed" };
    // Runs skipped while paused aren't late: give each agent a day after a resume to run again.
    var resumed = !pause.on && pause.since && new Date(run.finished_at) < pause.since &&
      Date.now() < pause.since.getTime() + 26 * 3600e3;
    if (!resumed && run.next_run_at && Date.now() > new Date(run.next_run_at).getTime() + 2 * 3600e3) {
      return { cls: "is-warn", label: "late" };
    }
    if (run.status === "partial") return { cls: "is-warn", label: "partial" };
    return { cls: "is-ok", label: "ok" };
  }

  function openTodos(d) { return d.todos.filter(function (t) { return !t.done_at; }); }
  function dueNow(t) { return t.due_on && t.due_on <= dayKey(new Date()); }
  // A reply waiting = an open "reply-<company>" todo that is due. The reply watcher adds one
  // within the hour of a reply, and the 4 a.m. agent closes it once Phil's answer is in Sent.
  function repliesWaiting(d) {
    return openTodos(d).filter(function (t) {
      return t.dedupe_key && t.dedupe_key.indexOf("reply-") === 0 && dueNow(t);
    }).length;
  }

  function renderHead(d) {
    var now = new Date();
    var weekday = now.toLocaleDateString("en-GB", { timeZone: TZ, weekday: "long" });
    var date = now.toLocaleDateString("en-GB", { timeZone: TZ, day: "numeric", month: "long" });
    $("today").textContent = weekday + ", " + date + ".";

    var p = d.pipe || {};
    var parts = [];
    var replies = repliesWaiting(d);
    var drafts = num(p.drafts_to_send);
    var due = openTodos(d).filter(dueNow).length;
    if (replies) parts.push("answer " + plural(replies, "reply", "replies"));
    if (drafts) parts.push("send " + plural(drafts, "draft"));
    if (due) parts.push(plural(due, "todo") + " due");
    var sentence = parts.length
      ? "Today: " + parts.join(", ").replace(/, ([^,]*)$/, " and $1") + "."
      : "Nothing needs you right now.";

    var pause = pauseState();
    if (pause.on) {
      var head = "Agents paused" + (pause.since ? " since " + when(pause.since) : "");
      $("todaySub").textContent = head.replace(/\.?$/, ".") + " Nothing new runs until you resume. " + sentence;
      return;
    }
    var latest = latestRuns(d.runs);
    var built = d.agents.filter(function (a) { return a.built; });
    var late = built.filter(function (a) {
      return latest[a.key] && agentState(a, latest[a.key]).label === "late";
    }).map(function (a) { return a.name; });
    var silent = built.filter(function (a) { return !latest[a.key]; }).map(function (a) { return a.name; });
    if (late.length) sentence += " Late reporting: " + late.join(", ") + ".";
    else if (silent.length) sentence += " Not reported yet: " + silent.join(", ") + ".";
    $("todaySub").textContent = sentence;
  }

  function tile(n, title, sub, hot) {
    var t = el("div", "ops-tile");
    t.appendChild(el("div", "n" + (hot && typeof n === "number" && n > 0 ? " hot" : ""), n));
    t.appendChild(el("div", "t", title));
    t.appendChild(el("div", "s", sub));
    return t;
  }

  function renderTiles(d) {
    var p = d.pipe;
    var tr = d.traffic || {};
    var open = openTodos(d);
    var due = open.filter(dueNow).length;
    var box = clear($("tiles"));
    var replies = repliesWaiting(d);
    box.appendChild(tile(replies, "Replies waiting", replies ? "drafts ready in Gmail" : "none right now", true));
    box.appendChild(tile(p ? num(p.drafts_to_send) : "–", "Drafts to send",
      p ? "as of " + when(p.at) : "no report yet"));
    box.appendChild(tile(num(tr.today), "Visits today", plural(num(tr.week), "visit") + " this week"));
    box.appendChild(tile(open.length, "Your todos", due ? due + " due" : "none due"));
  }

  function renderAgents(d) {
    var latest = latestRuns(d.runs);
    var list = d.agents.slice();
    Object.keys(latest).forEach(function (key) {
      if (!list.some(function (a) { return a.key === key; })) {
        list.push({ key: key, name: key, description: "", schedule: "", built: true });
      }
    });
    var box = clear($("agents"));
    if (!list.length) { box.appendChild(empty("No agents yet.")); return; }

    var built = list.filter(function (a) { return a.built || latest[a.key]; }).length;
    var pause = pauseState();
    $("agentsMeta").textContent = pause.on
      ? "paused" + (pause.since ? " since " + when(pause.since) : "")
      : built + " running · " + (list.length - built) + " planned";
    renderPauseButton(pause);

    list.forEach(function (a) {
      var run = latest[a.key];
      var st = agentState(a, run);
      var row = el("div", "ops-row ops-agent");
      // Name and status share the first column, so a long status never runs into the summary.
      var who = el("div", "who");
      who.appendChild(el("div", "name", a.name));
      who.appendChild(el("span", "ops-badge " + st.cls, st.label));
      row.appendChild(who);
      var text = run && run.summary ? run.summary : a.description;
      var sum = el("div", "sum", text);
      row.appendChild(sum);
      var meta = run
        ? "ran " + when(run.finished_at) + (run.next_run_at ? "\nnext " + when(run.next_run_at) : "")
        : a.schedule || "";
      row.appendChild(el("div", "meta", meta));
      if (state.open[a.key]) row.classList.add("open");
      if (text && text.length > 160) {
        row.classList.add("has-more");
        row.title = "Click to show the whole summary";
        row.addEventListener("click", function () {
          state.open[a.key] = !state.open[a.key];
          row.classList.toggle("open");
        });
      }
      box.appendChild(row);
    });
  }

  // "Pause all": every agent checks this switch before it starts a run and stops if it's on.
  function renderPauseButton(pause) {
    var button = $("pauseAll");
    if (state.pausing) return;
    button.hidden = false;
    button.disabled = false;
    button.textContent = pause.on ? "Resume all" : "Pause all";
    button.setAttribute("aria-pressed", pause.on ? "true" : "false");
    button.title = pause.on
      ? "Let the agents run again from their next scheduled time"
      : "Stop every agent at the start of its next run. A run already going finishes.";
  }

  function setPause(on) {
    var button = $("pauseAll");
    state.pausing = true;
    button.disabled = true;
    button.textContent = on ? "Pausing…" : "Resuming…";
    sb.rpc("ops_set_pause", { p_paused: on }).then(function (r) {
      state.pausing = false;
      if (r.error) {
        showProblem("Couldn't " + (on ? "pause" : "resume") + " the agents: " + r.error.message);
      } else if (state.data && r.data) {
        state.data.pause = r.data;
      }
      render();
      load();
    });
  }

  function kindClass(kind) {
    if (/^(reply|replied|paid|call|contact)/.test(kind)) return "is-ok";
    if (/^(bounce|error|fail)/.test(kind)) return "is-bad";
    if (/^(follow|late|warn)/.test(kind)) return "is-warn";
    return "";
  }

  function renderFeed(d) {
    var items = d.events.map(function (e) {
      return { at: e.at, tag: e.kind, cls: kindClass(e.kind), text: e.text, link: e.link, detail: e.source !== e.kind ? e.source : "" };
    }).concat(d.visits.map(function (v) {
      var bits = [country(v.country), v.device, v.referrer_host ? "from " + v.referrer_host : ""].filter(Boolean);
      return { at: v.at, tag: "site", cls: "is-off", text: "Opened " + v.path, detail: bits.join(" · ") };
    }));
    items.sort(function (a, b) { return new Date(b.at) - new Date(a.at); });
    var box = clear($("feed"));
    if (!items.length) {
      box.appendChild(empty("Nothing yet. Agents add to this after each run, and page views appear as they happen."));
      return;
    }
    items.slice(0, 30).forEach(function (it) {
      var row = el("div", "ops-row ops-event");
      row.appendChild(el("span", "time", when(it.at)));
      row.appendChild(el("span", "ops-tag " + it.cls, it.tag));
      var body = el("div");
      if (isHttps(it.link)) body.appendChild(link(it.link, it.text));
      else body.appendChild(el("span", null, it.text));
      if (it.detail) body.appendChild(el("span", "detail", it.detail));
      row.appendChild(body);
      box.appendChild(row);
    });
  }

  var GROUPS = [
    { key: "drafted", label: "Drafted", color: "#3a3230", match: function (s) { return s === "drafted"; } },
    { key: "sent", label: "Sent", color: "#7a6f66", match: function (s) { return s === "sent" || s === "scheduled"; } },
    { key: "follow", label: "Follow-up", color: "var(--amber)", match: function (s) { return s.indexOf("follow-up") === 0; } },
    { key: "replied", label: "Replied", color: "var(--green)", match: function (s) { return s.indexOf("replied") === 0 || s === "call booked" || s === "paid"; } },
    { key: "bounced", label: "Bounced", color: "var(--bad)", match: function (s) { return s === "bounced"; } },
    { key: "closed", label: "Closed", color: "#2a2324", match: function () { return true; } }
  ];

  function renderPipeline(d) {
    var box = clear($("pipeline"));
    var p = d.pipe;
    $("pipeMeta").textContent = p ? "as of " + when(p.at) : "";
    if (!p) { box.appendChild(empty("No snapshot yet. The outreach agent sends one after each run.")); return; }

    var totals = GROUPS.map(function () { return 0; });
    var counts = p.counts && typeof p.counts === "object" ? p.counts : {};
    Object.keys(counts).forEach(function (status) {
      var s = String(status).toLowerCase().trim();
      for (var i = 0; i < GROUPS.length; i++) {
        if (GROUPS[i].match(s)) { totals[i] += num(counts[status]); break; }
      }
    });
    var sum = totals.reduce(function (a, b) { return a + b; }, 0);
    if (sum) {
      var bar = el("div", "ops-bar");
      bar.setAttribute("role", "img");
      var legend = el("div", "ops-legend");
      var words = [];
      GROUPS.forEach(function (g, i) {
        if (!totals[i]) return;
        var part = el("div");
        part.style.width = (100 * totals[i] / sum) + "%";
        part.style.background = g.color;
        bar.appendChild(part);
        var item = el("span");
        var swatch = el("b");
        swatch.style.background = g.color;
        item.appendChild(swatch);
        item.appendChild(document.createTextNode(g.label + " " + totals[i]));
        legend.appendChild(item);
        words.push(g.label + " " + totals[i]);
      });
      bar.setAttribute("aria-label", words.join(", "));
      box.appendChild(bar);
      box.appendChild(legend);
    }

    var contacted = num(p.contacted);
    var replied = num(p.replied);
    var rate = contacted ? (100 * replied / contacted).toFixed(1).replace(/\.0$/, "") + "%" : "–";
    var kv = el("div", "ops-kv");
    [[p.prospects != null ? num(p.prospects) : sum, "Prospects"], [rate, "Reply rate"],
     [num(p.calls), "Calls"], [num(p.paid), "Paid"]].forEach(function (pair) {
      var cell = el("div");
      cell.appendChild(el("div", "n", pair[0]));
      cell.appendChild(el("div", "t", pair[1]));
      kv.appendChild(cell);
    });
    box.appendChild(kv);
    if (num(p.followups_due)) {
      box.appendChild(el("p", "ops-empty", plural(num(p.followups_due), "follow-up") + " due."));
    }
  }

  function renderTodos(d) {
    var box = clear($("todos"));
    var today = dayKey(new Date());
    var open = openTodos(d).sort(function (a, b) {
      if (a.due_on && b.due_on && a.due_on !== b.due_on) return a.due_on < b.due_on ? -1 : 1;
      if (a.due_on && !b.due_on) return -1;
      if (!a.due_on && b.due_on) return 1;
      return new Date(b.created_at) - new Date(a.created_at);
    });
    var done = d.todos.filter(function (t) { return t.done_at; });
    $("todoMeta").textContent = open.length + " open";
    if (!open.length && !done.length) { box.appendChild(empty("Nothing to do. Add one below, or agents will add them.")); return; }

    open.concat(done).forEach(function (t) {
      var row = el("div", "ops-row ops-todo" + (t.done_at ? " done" : ""));
      var box2 = el("input");
      box2.type = "checkbox";
      box2.checked = !!t.done_at;
      box2.setAttribute("aria-label", (t.done_at ? "Mark not done: " : "Mark done: ") + t.text);
      box2.addEventListener("change", function () { setDone(t, box2.checked); });
      row.appendChild(box2);

      var text = el("div", "text");
      if (isHttps(t.link)) text.appendChild(link(t.link, t.text));
      else text.appendChild(document.createTextNode(t.text));
      if (t.due_on && !t.done_at) {
        var late = t.due_on < today;
        var label = t.due_on === today ? "today" : late ? "overdue" : "due " + t.due_on.slice(5).replace("-", "/");
        text.appendChild(el("span", "due " + (late ? "is-bad" : t.due_on === today ? "is-warn" : "ops-dim"), label));
      }
      row.appendChild(text);
      row.appendChild(el("span", "ops-tag", t.source === "you" ? "you" : t.source));

      var x = el("button", "x", "×");
      x.type = "button";
      x.setAttribute("aria-label", "Remove: " + t.text);
      x.addEventListener("click", function () { removeTodo(t); });
      row.appendChild(x);
      box.appendChild(row);
    });
  }

  function setDone(todo, done) {
    sb.from("ops_todos").update({ done_at: done ? new Date().toISOString() : null }).eq("id", todo.id)
      .then(function (r) { if (r.error) showProblem("Couldn't update that todo: " + r.error.message); load(); });
  }

  function removeTodo(todo) {
    sb.from("ops_todos").delete().eq("id", todo.id)
      .then(function (r) { if (r.error) showProblem("Couldn't remove that todo: " + r.error.message); load(); });
  }

  function sparkline(days) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 300 60");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Visits per day: " + days.map(function (x) { return x.n; }).join(", "));
    var max = Math.max.apply(null, days.map(function (x) { return x.n; }).concat([1]));
    var pts = days.map(function (x, i) {
      var px = days.length > 1 ? (300 * i) / (days.length - 1) : 150;
      var py = 54 - (48 * x.n) / max;
      return px.toFixed(1) + "," + py.toFixed(1);
    });
    var area = document.createElementNS(ns, "polygon");
    area.setAttribute("points", "0,60 " + pts.join(" ") + " 300,60");
    area.setAttribute("fill", "rgba(194,57,27,.14)");
    svg.appendChild(area);
    var line = document.createElementNS(ns, "polyline");
    line.setAttribute("points", pts.join(" "));
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", "#c2391b");
    line.setAttribute("stroke-width", "2");
    line.setAttribute("vector-effect", "non-scaling-stroke");
    svg.appendChild(line);
    return svg;
  }

  function countList(title, rows, label) {
    var frag = document.createDocumentFragment();
    if (!rows || !rows.length) return frag;
    frag.appendChild(el("div", "ops-list-h", title));
    rows.forEach(function (r) {
      var row = el("div", "ops-row ops-count");
      row.appendChild(el("span", "ops-mono", label ? label(r.k) : r.k));
      row.appendChild(el("span", "ops-mono ops-soft", num(r.n)));
      frag.appendChild(row);
    });
    return frag;
  }

  function renderTraffic(d) {
    var box = clear($("traffic"));
    var t = d.traffic;
    if (!t) { box.appendChild(empty("Traffic couldn't load.")); return; }
    var top = el("div", "ops-traffic-top");
    var left = el("div");
    left.appendChild(el("div", "n", num(t.week)));
    left.appendChild(el("div", "ops-tag", "visits"));
    var right = el("div");
    right.style.textAlign = "right";
    right.appendChild(el("div", "n", num(t.today)));
    right.appendChild(el("div", "ops-tag", "today"));
    top.appendChild(left);
    top.appendChild(right);
    box.appendChild(top);

    var days = Array.isArray(t.days) ? t.days.map(function (x) { return { d: String(x.d), n: num(x.n) }; }) : [];
    if (days.length) {
      var spark = el("div", "ops-spark");
      spark.appendChild(sparkline(days));
      box.appendChild(spark);
      var labels = el("div", "ops-days");
      days.forEach(function (x) {
        var date = new Date(x.d + "T12:00:00");
        labels.appendChild(el("span", null, isNaN(date) ? "" : date.toLocaleDateString("en-US", { weekday: "narrow" })));
      });
      box.appendChild(labels);
    }
    if (!num(t.week)) {
      box.appendChild(empty("No page views yet. They appear here as soon as the counter is live."));
      return;
    }
    box.appendChild(countList("Pages", t.pages));
    box.appendChild(countList("Came from", t.referrers));
    box.appendChild(countList("Countries", t.countries, function (c) { return country(c) || c; }));
  }

  // Who looks at the contact page, and who applies through it. Applications come from the
  // reply watcher, which reads each form email within the hour and drafts the answer.
  function renderContact(d) {
    var box = clear($("contact"));
    var t = d.traffic || {};
    var weekAgo = Date.now() - 7 * 864e5;
    var recent = d.applications.filter(function (a) { return new Date(a.at).getTime() >= weekAgo; });
    var top = el("div", "ops-traffic-top");
    var left = el("div");
    left.appendChild(el("div", "n", num(t.contact)));
    left.appendChild(el("div", "ops-tag", num(t.contact) === 1 ? "view" : "views"));
    var right = el("div");
    right.style.textAlign = "right";
    right.appendChild(el("div", "n" + (recent.length ? " hot" : ""), recent.length));
    right.appendChild(el("div", "ops-tag", recent.length === 1 ? "application" : "applications"));
    top.appendChild(left);
    top.appendChild(right);
    box.appendChild(top);
    if (!d.applications.length) {
      box.appendChild(empty("No applications yet. Each one shows up here within the hour, with a reply drafted in Gmail."));
      return;
    }
    box.appendChild(el("div", "ops-list-h", "Latest applications"));
    d.applications.slice(0, 3).forEach(function (a) {
      var row = el("div", "ops-row ops-count");
      row.appendChild(isHttps(a.link) ? link(a.link, a.text) : el("span", null, a.text));
      row.appendChild(el("span", "ops-mono ops-dim", when(a.at)));
      box.appendChild(row);
    });
  }

  var STATUSES = ["draft", "sent", "signed", "paid", "void"];
  // An experiment plan: approved (with a cap) -> running (the delivery agent's study) ->
  // ready (report, hand-check sheet and email draft wait for you) -> sent.
  var PLAN_STATUSES = ["draft", "approved", "running", "ready", "sent", "void"];
  var STATUS_CLASS = {
    draft: "is-warn", approved: "ops-soft", running: "ops-soft", ready: "is-warn",
    sent: "ops-soft", signed: "is-ok", paid: "is-ok", void: "is-off"
  };
  var DEFAULT_CAP = 15;

  function setDocStatus(doc, fields) {
    fields.updated_at = new Date().toISOString();
    sb.from("ops_documents").update(fields).eq("id", doc.id)
      .then(function (r) { if (r.error) showProblem("Couldn't change that status: " + r.error.message); load(); });
  }

  // Running a plan spends your API credit, so it starts only from here, with a cap you set.
  function approve(doc, capText) {
    var cap = Number(capText);
    if (!(cap > 0 && cap <= 200)) {
      showProblem("Give the run a cap between $1 and $200.");
      return;
    }
    var who = doc.company ? doc.company + "'s" : "this";
    var ok = window.confirm(
      "Run " + who + " study?\n\nThe delivery agent starts it on your Mac the next time the Mac is " +
      "awake, and stops it if it reaches $" + cap + " of your Anthropic API credit."
    );
    if (!ok) { load(); return; }
    var now = new Date().toISOString();
    setDocStatus(doc, { status: "approved", cap_usd: cap, approved_at: now });
  }

  function planLine(doc) {
    var cap = doc.cap_usd ? "cap $" + Number(doc.cap_usd) : "";
    if (doc.status === "approved") return ["approved " + when(doc.approved_at), cap, "starts when your Mac is awake"];
    if (doc.status === "running") return ["running", cap];
    if (doc.status === "ready") return ["ready: hand-check it, then send the draft"];
    return [];
  }

  function approveForm(doc) {
    var form = el("form", "ops-approve");
    var label = el("label", null, "Cap $");
    var input = el("input");
    input.type = "number";
    input.min = "1";
    input.max = "200";
    input.step = "1";
    input.value = String(DEFAULT_CAP);
    input.setAttribute("aria-label", "Cost cap in US dollars for " + doc.title);
    label.appendChild(input);
    var button = el("button", null, "Approve run");
    button.type = "submit";
    form.appendChild(label);
    form.appendChild(button);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      approve(doc, input.value);
    });
    return form;
  }

  function renderDocs(d) {
    var box = clear($("docs"));
    if (!d.docs.length) {
      box.appendChild(empty("Nothing yet. NDAs, experiment plans and proposals land here when an agent drafts them."));
      return;
    }
    d.docs.forEach(function (doc) {
      var row = el("div", "ops-row ops-doc");
      var left = el("div");
      left.appendChild(isHttps(doc.url) ? link(doc.url, doc.title) : el("span", null, doc.title));
      var plan = doc.kind === "plan";
      var facts = [doc.kind, doc.company].concat(plan ? planLine(doc) : []);
      left.appendChild(el("span", "kind", facts.filter(Boolean).join(" · ")));
      if (plan && doc.status === "draft") left.appendChild(approveForm(doc));
      row.appendChild(left);
      var select = el("select", STATUS_CLASS[doc.status] || "");
      select.setAttribute("aria-label", "Status of " + doc.title);
      (plan ? PLAN_STATUSES : STATUSES).forEach(function (s) {
        var o = el("option", null, s);
        o.value = s;
        if (s === doc.status) o.selected = true;
        select.appendChild(o);
      });
      select.addEventListener("change", function () {
        if (plan && select.value === "approved") {
          approve(doc, doc.cap_usd || DEFAULT_CAP);
          return;
        }
        setDocStatus(doc, { status: select.value });
      });
      row.appendChild(select);
      box.appendChild(row);
    });
  }

  function renderLinks(d) {
    var box = clear($("links"));
    box.appendChild(el("span", null, "Updated " + when(d.at)));
    if (d.pipe && isHttps(d.pipe.sheet_url)) box.appendChild(link(d.pipe.sheet_url, "Outreach sheet ↗"));
    box.appendChild(link(GMAIL_DRAFTS, "Gmail drafts ↗"));
    box.appendChild(link("https://dash.cloudflare.com/", "Cloudflare ↗"));
    box.appendChild(link("https://supabase.com/dashboard/project/kvcoyxofptmtaywdjbzo", "Supabase ↗"));
    box.appendChild(link("https://dashboard.stripe.com/", "Stripe ↗"));
  }

  /* ---------------------------------------------------------------- actions */
  function wire() {
    $("pauseAll").addEventListener("click", function () {
      if (!state.data || state.pausing) return;
      setPause(!pauseState().on);
    });
    $("todoForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var input = $("todoText");
      var text = input.value.trim();
      if (!text) return;
      input.disabled = true;
      sb.from("ops_todos").insert({ text: text.slice(0, 500) }).then(function (r) {
        input.disabled = false;
        if (r.error) { showProblem("Couldn't add that todo: " + r.error.message); return; }
        input.value = "";
        input.focus();
        load();
      });
    });
  }

  start();
})();

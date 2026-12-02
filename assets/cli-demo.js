// The terminal on the landing page.
//
// Scrolling works whatever the visitor's settings: the log can be wheeled, dragged, or moved with
// the keys, and the status line says what the real Ori says (tui.py): "reviewing earlier output"
// while you are looking back, and "new output below" if something arrives meanwhile.
//
// Playback is on top of that. The first time the terminal scrolls into view it plays one session
// in the order the real Ori does it: the prompt is typed and sent, the agents' work arrives in the
// log as ⎿ lines, and the working line (the orbit, a phrase, time and tokens) sits above the prompt
// while Ori works. Without script, or with reduced motion, the whole session is simply there.
//
// The session is shortened from a real run (the xenon test of 2026-11-14). Its tool lines and
// commit messages are the run's own; the two planning turns are reconstructed.
(() => {
  const demo = document.querySelector('.cli-demo');
  if (!demo) return;

  const $ = (id) => demo.querySelector(`[data-id="${id}"]`);
  const log = demo.querySelector('.tui-log');
  const body = demo.querySelector('.tui-in');
  const typed = demo.querySelector('.t-typed');
  const left = demo.querySelector('.t-s-left');
  const status = {
    idle: demo.querySelector('.t-s-idle'),
    type: demo.querySelector('.t-s-type'),
    work: demo.querySelector('.t-s-work'),
    review: demo.querySelector('.t-s-review'),
    fresh: demo.querySelector('.t-s-fresh')
  };

  // ---- the window's width in characters ------------------------------------
  let chars = 0;
  const columns = () => {
    if (!chars) {
      const probe = document.createElement('span');
      probe.textContent = '0'.repeat(40);
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
      body.appendChild(probe);
      chars = probe.getBoundingClientRect().width / 40;
      probe.remove();
    }
    return Math.max(20, Math.floor(body.clientWidth / chars));
  };

  // ---- grouped lines -------------------------------------------------------
  // Ori draws a run of ⎿ lines that start with the same word as one line, and when that line is
  // too long for the window it says how many there are and cuts it (tui.py groups(), group_row()).
  const GROUPS = {
    g1: ['· conversation', '· ran ls -la; git log --oneline | head; python3 --version; python3 -c "import numpy, scipy, matplotlib; pr', '· ran cat README.md .gitignore; uv venv .venv -q && uv pip install -q --python .venv/bin/python numpy scip', "· ran cd $TMPDIR && cat > xe.py <<'EOF' import numpy as np lI=np.log(2)/(6.57*3600); lX=np.log(2)/(9.14*36", '· wrote PLAN.md', '· edited PLAN.md'],
    g2: ['· conversation', '· read PLAN.md', '· edited PLAN.md'],
    g3: ['· build and run', "· ran mkdir -p src/pkxe tests results notes data && cat > pyproject.toml <<'EOF' [project] name = \"pkxe\" v", '· wrote src/pkxe/constants.py', '· wrote src/pkxe/kinetics.py', "· ran cd src/pkxe && python3 - <<'EOF' p='kinetics.py'; s=open(p).read() s=s.replace(\" if rho < beta:\\n ta", '· wrote src/pkxe/coupled.py', "· ran .venv/bin/python - <<'EOF' import sys; sys.path.insert(0,'src') import numpy as np from scipy.linalg", '· wrote run.py', '· wrote tests/test_model.py', '· ran echo ".mplcache/" >> .gitignore; .venv/bin/python -m pytest -q 2>&1 | tail -5', '· edited tests/test_model.py', '· ran .venv/bin/python -m pytest -q 2>&1 | tail -8', "· ran python3 - <<'EOF' p='src/pkxe/coupled.py'; s=open(p).read() s=s.replace(\"State vector y (13 entries)"],
    g4: ['· Set pass/fail checks pre-run', '· read PLAN.md', '· read src/pkxe/constants.py', '· read run.py', '· read src/pkxe/kinetics.py', '· read src/pkxe/coupled.py', '· ran ls results tests tests/checks notes 2>&1; grep -n "def test" tests/test_model.py; ls .venv/bin/pytho', '· read tests/test_model.py', '· wrote tests/checks/_ref.py', '· wrote tests/checks/test_partA_kinetics.py', '· wrote tests/checks/test_partB_xenon.py', '· edited tests/checks/test_partB_xenon.py', '· wrote tests/checks/test_partC_restart.py', '· edited tests/checks/test_partC_restart.py', '· ran .venv/bin/python -m pytest -q tests/checks 2>&1 | tail -5', '· checks: 28 checks set'],
    g5: ['· edited src/pkxe/kinetics.py', '· ran time .venv/bin/python run.py --size small', '· ran time .venv/bin/python run.py --size full', "· ran .venv/bin/python -m pytest -q tests/checks 2>&1 | tail -15; .venv/bin/python - <<'EOF' import json,c"],
    g6: ['· Review results, write LIMITS.md', '· ran cat PLAN.md && ls src/pkxe results tests/checks notes && wc -l src/pkxe/*.py run.py && cat results/s', "· ran python3 -c \" import json;d=json.load(open('results/summary.json'));d.pop('partA');d['partB'].pop('1e", '· ran cat tests/checks/test_partB_xenon.py; head -3 results/partB_xenon_vs_time_base.csv; cat tests/checks', '· edited tests/checks/test_partB_xenon.py', '· ran .venv/bin/python -m pytest -q tests/checks 2>&1 | tail -3; cat tests/checks/test_partC_restart.py | ', "· ran .venv/bin/python -c \" import csv,sys sys.path.insert(0,'tests/checks'); import _ref as R rows=list(c", '· ran grep -n "dead\\|brentq\\|root\\|def \\|sign" run.py | head -60', "· ran sed -n 125,135p run.py; sed -n 206,228p run.py; .venv/bin/python -c \" import sys;sys.path.insert(0,'", '· read results/partC_restart_window.png', '· read results/partA_period_and_jump.png', '· read results/partB_xenon.png', '· ran cat LIMITS.md 2>/dev/null | head -20; grep -n -i "prompt\\|sustain" README.md | head', '· wrote LIMITS.md', '· review: 0 suspect, 5 limits'],
    g7: ['· read results/partC_restart_window.png', '· read results/partA_power_each_step.png', '· wrote README.md', '· ran .venv/bin/python -m pytest -q tests 2>&1 | tail -2; git status --short | head -20']
  };
  const groups = [...demo.querySelectorAll('.t-grp')];
  const shown = new Map(groups.map((el) => [el, GROUPS[el.dataset.id].length]));
  const groupText = (verb, items, width) => {
    if (items.length === 1) return `${verb} ${items[0]}`;
    const text = `${verb} ${items.join(', ')}`;
    if (text.length <= width - 6) return text;
    return `${verb} ${items.length}: ${items.join(', ')}`.slice(0, Math.max(0, width - 7)) + '…';
  };
  const drawGroup = (el) => {
    el.querySelector('.t-g').textContent = groupText(el.dataset.verb, GROUPS[el.dataset.id].slice(0, shown.get(el)), columns());
  };
  const drawGroups = () => groups.forEach(drawGroup);
  drawGroups();

  // ---- scrolling ---------------------------------------------------------
  // The log is a column-reverse flex box, so it rests at its end and scrollTop is 0 at the latest
  // output, going negative as you read back up.
  let base = 'idle';       // what the status line says when you are at the latest output
  let reviewing = false;   // looking at earlier output
  let unseen = false;      // something arrived while you were
  const behind = () => Math.abs(log.scrollTop);
  const above = () => log.scrollHeight - log.clientHeight - behind();
  const renderStatus = () => {
    const name = reviewing ? (unseen ? 'fresh' : 'review') : base;
    for (const key in status) status[key].hidden = key !== name;
    left.classList.toggle('is-link', reviewing);
  };
  const update = () => {
    log.classList.toggle('can-up', above() > 2);
    log.classList.toggle('can-down', behind() > 2);
    reviewing = behind() > 4;
    if (!reviewing) unseen = false;
    renderStatus();
  };
  const setStatus = (name) => { base = name; renderStatus(); };
  const toLatest = () => { log.scrollTop = 0; unseen = false; update(); };

  log.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', () => { chars = 0; drawGroups(); update(); }, { passive: true });
  left.addEventListener('click', () => { if (reviewing) toLatest(); });
  log.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'End') { event.preventDefault(); toLatest(); }
    else if (event.key === 'Home') { event.preventDefault(); log.scrollTop = -(log.scrollHeight - log.clientHeight); }
  });
  update();

  // ---- playback ----------------------------------------------------------
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;

  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  // New lines arrive below. If you are reading back, the view stays where it is, as it does in Ori.
  const keepPlace = (change) => {
    const before = log.scrollHeight;
    change();
    if (reviewing) {
      log.scrollTop -= log.scrollHeight - before;
      unseen = true;
    }
    update();
  };
  const show = (id) => keepPlace(() => $(id).classList.add('is-shown'));

  // A group arrives one line at a time: its count goes up as the agent works.
  async function grow(id, ms) {
    const el = $(id);
    const total = GROUPS[id].length;
    shown.set(el, 1);
    drawGroup(el);
    show(id);
    for (let n = 2; n <= total; n += 1) {
      await sleep(ms / total);
      shown.set(el, n);
      drawGroup(el);
    }
  }

  // ---- the working line (tui.py working_line, spinner.py, phrases.py) ------
  // The orbit's 60 frames, as spinner.py draws them.
  const ORBIT = ['⠀⠀⠀⠰⠰⠰', '⠀⠀⠀⠰⠰⠰', '⠀⠀⠀⠠⠠⠠', '⠀⠀⠀⠤⠤⠠', '⠀⠀⠀⠄⠄⠠', '⠀⠀⠀⢄⠄⠤', '⠀⠀⠠⢄⠀⠄', '⠀⠀⠠⣀⠀⡄', '⠀⠀⢤⡀⢀⡀', '⠀⠀⣄⠀⢀⠀', '⠀⠀⣄⠀⣀⠀', '⠀⠠⡆⠀⡀⠀', '⠀⠠⠂⢀⡀⠀', '⠀⠤⠒⢀⠀⠀', '⠀⠄⠐⣀⠀⠀', '⠀⠄⠐⡀⠀⠀', '⠀⠆⢐⡂⠀⠀', '⠀⠂⣀⠂⠀⠀', '⠀⠒⡀⠒⠀⠀', '⠀⢐⡀⠐⠀⠀', '⠀⢐⠁⠐⠀⠀', '⠀⣀⠁⠰⠀⠀', '⠀⡀⠉⠠⠀⠀', '⢀⡀⠈⠥⠀⠀', '⢠⠀⠀⠍⠀⠀', '⠠⠀⠀⠍⠀⠀', '⠤⠀⠠⠜⠂⠀', '⠤⠀⠠⠀⠂⠀', '⠄⠀⠤⠀⠒⠀', '⠄⠀⠄⠀⠐⠀', '⠄⠀⠄⠀⠐⠀', '⠆⠀⠆⠀⠰⠀', '⠂⠀⠂⠀⠠⠀', '⠂⠀⠒⠀⠤⠀', '⠂⠀⠐⠀⠄⠀', '⠒⠀⠐⢀⠄⠀', '⠐⠀⠐⢂⠀⠀', '⠘⠀⠀⣂⠀⠀', '⠈⠁⢀⡒⠀⠀', '⠀⠁⣀⠐⠀⠀', '⠀⠉⣀⠐⠀⠀', '⠀⠨⡄⠰⠀⠀', '⠀⠨⠁⠠⠀⠀', '⠀⠤⠁⠤⠀⠀', '⠀⠄⠉⠄⠀⠀', '⠀⠄⠨⠄⠀⠀', '⠀⠆⠨⠅⠀⠀', '⠀⠂⠠⠉⠀⠀', '⠀⠒⠤⠈⠀⠀', '⠀⠐⠄⠈⠁⠀', '⠀⠐⠅⠀⠁⠀', '⠀⠀⠇⠀⠉⠀', '⠀⠀⠋⠀⠈⠀', '⠀⠀⠚⠁⠈⠁', '⠀⠀⠐⠉⠀⠃', '⠀⠀⠐⠋⠀⠂', '⠀⠀⠐⠚⠂⠒', '⠀⠀⠀⠂⠂⠒', '⠀⠀⠀⠒⠒⠐', '⠀⠀⠀⠐⠐⠐'];
  // Some of Ori's own phrases; Ori changes them every six seconds, faster here.
  const PHRASES = ['deriving the experiment', 'consulting the solvers', 'checking units twice', 'setting boundary conditions', 'taming the differential equations', 'converging, slowly but surely', 'cross-examining the data', 'gathering the evidence', 'sifting truth from noise', 'letting the atoms settle', 'mapping the phase space', 'asking the equations nicely'];
  const line = demo.querySelector('.t-wline');
  const orbit = line.querySelector('.t-spin');
  const [before, lit, after] = line.querySelectorAll('.t-phrase > span');
  const details = line.querySelector('.t-det');
  const duration = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`);
  const count = (n) => (n < 1000 ? String(n) : n < 100000 ? `${(n / 1000).toFixed(1)}k` : `${Math.floor(n / 1000)}k`);

  // Time and tokens run faster than real ones (`speed` seconds a second, `rate` tokens a second),
  // so a twenty-minute run fits in a few seconds; each message starts them from zero, as Ori does.
  const work = { on: false, last: 0, seconds: 0, tokens: 0, speed: 1, rate: 0, phrase: 0, since: 0 };
  const startWork = (speed, rate) => {
    const now = performance.now();
    Object.assign(work, { on: true, last: now, seconds: 0, tokens: 0, speed, rate, since: now });
    work.phrase += 1;
    line.classList.add('is-on');
    setStatus('work');
  };
  const stopWork = () => {
    work.on = false;
    line.classList.remove('is-on');
    setStatus('idle');
  };
  const drawWork = (now) => {
    if (!work.on) return;
    work.seconds += ((now - work.last) / 1000) * work.speed;
    work.tokens += ((now - work.last) / 1000) * work.rate;
    work.last = now;
    if (now - work.since > 2600) { work.phrase += 1; work.since = now; }
    const text = PHRASES[work.phrase % PHRASES.length];
    orbit.textContent = ORBIT[Math.floor(now / 50) % ORBIT.length];
    // A highlight sweeps across the phrase so progress is visible even when nothing else changes.
    const sweep = (Math.floor((now / 1000) * 14) % (text.length + 8)) - 4;
    const from = Math.min(text.length, Math.max(0, sweep - 1));
    const to = Math.min(text.length, Math.max(0, sweep + 2));
    before.textContent = text.slice(0, from);
    lit.textContent = text.slice(from, to);
    after.textContent = text.slice(to);
    // Least important last: in a narrow window "esc to stop" goes first, then the tokens.
    const parts = [duration(Math.floor(work.seconds))];
    if (work.tokens >= 1) parts.push(`${count(Math.floor(work.tokens))} tokens`);
    parts.push('esc to stop');
    const used = ORBIT[0].length + 1 + text.length + 1;
    while (parts.length && used + `  (${parts.join(' · ')})`.length > columns()) parts.pop();
    details.textContent = parts.length ? `  (${parts.join(' · ')})` : '';
  };
  let ticking = 0;
  const tick = (now) => { drawWork(now); ticking = requestAnimationFrame(tick); };

  // Type what the prompt box says, then send it: the box empties and the message joins the log.
  async function send(id) {
    const text = $(id).textContent.replace(/^\s*›\s*/, '');
    setStatus('type');
    for (const char of text) {
      typed.textContent += char;
      await sleep(18 + Math.random() * 26);
    }
    await sleep(380);
    typed.textContent = '';
    show(id);
    setStatus('idle');
  }

  async function play() {
    ticking = requestAnimationFrame(tick);
    demo.classList.add('is-playing');
    update();
    show('head');
    show('hint');
    await sleep(1100);

    // A question: Ori makes a project for it and writes the plan.
    await send('you1');
    keepPlace(() => $('hint').classList.remove('is-shown'));
    startWork(9, 5200);
    await sleep(300);
    show('p1');
    await sleep(350);
    await grow('g1', 2400);
    show('c1');
    await sleep(600);
    show('c2');
    await sleep(300);
    show('p2');
    await sleep(300);
    stopWork();
    show('ori1');
    await sleep(3400);

    // A change in plain words.
    await send('you2');
    startWork(9, 6000);
    await sleep(300);
    await grow('g2', 1200);
    show('c3');
    await sleep(400);
    stopWork();
    show('ori2');
    await sleep(2200);

    // The go-ahead: Ori builds and runs it, and the Sceptic checks before and after.
    await send('you3');
    show('r1');
    await sleep(300);
    show('r2');
    startWork(100, 200000);
    await sleep(500);
    await grow('g3', 2600);
    show('c4');
    await sleep(600);
    await grow('g4', 2600);
    show('a1');
    await sleep(900);
    await grow('g5', 1100);
    await grow('g6', 2600);
    await grow('g7', 1000);
    show('c5');
    await sleep(500);
    show('c6');
    await sleep(400);
    stopWork();
    show('ori3');
    cancelAnimationFrame(ticking);
  }

  const observer = new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting) return;
    observer.disconnect();
    play();
  }, { threshold: 0.35 });
  observer.observe(demo);
})();

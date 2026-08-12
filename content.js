// Jesusfy content script — runs on every http(s) page, top frame only.
// Every scrap of data lives in chrome.storage.local, on this device alone.

(() => {
  'use strict';
  if (window.top !== window) return;
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;

  const HOST = location.hostname.toLowerCase().replace(/^www\./, '');
  if (!HOST) return;

  const HEARTBEAT_SECONDS = 5;
  const USAGE_KEEP_DAYS = 14;
  // Gap after which returning to a site counts as a fresh visit.
  const VISIT_GAP_MINUTES = 10;
  const BUBBLE_LINGER_MS = 20000;
  const CONTINUE_WAIT_SECONDS = 10;
  const LEAVE_ANIM_MS = 460;

  const DEFAULT_SETTINGS = {
    enabled: true,
    thresholdMinutes: 15,
    scriptureIntervalMinutes: 2,
    overlayFrequency: 'always', // 'always' (each fresh visit) | 'daily' | 'never'
    overlayRepeatMinutes: 10, // scroll returns this many minutes after Continue (0 = off)
    blockAdult: true,
    showTimer: true,
    sounds: true,
    jesusSize: 'medium', // 'small' | 'medium' | 'large'
    timerPosition: 'bottom-left', // 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
    customBlocked: [],
    ignoredSites: [],
    reminderSites: []
  };

  const ACKNOWLEDGMENTS = [
    'Your message has been received. Be at peace. ✝',
    'Jesus has heard you. Walk in the light. ✝',
    'Your message is kept in His heart. Do not be afraid. ✝'
  ];

  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let ui = null; // { root, shadow, wrap, img, bubble }
  let pageBlocked = false;
  let promptShowing = false;
  let overlayShowing = false;
  let scriptureTimer = null;
  let scripturePending = false;
  let overlayRepeatTimer = null;
  let bubbleHideTimer = null;
  let paused = false; // the site was untracked/ignored while this tab was open

  // ---------- little helpers ----------

  const sget = (keys) => chrome.storage.local.get(keys);
  const sset = (obj) => chrome.storage.local.set(obj);

  function dayKey() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function matchesList(host, list) {
    for (const raw of list || []) {
      const d = String(raw || '').toLowerCase().replace(/^www\./, '');
      if (d && (host === d || host.endsWith('.' + d))) return true;
    }
    return false;
  }

  const isReminderSite = () => (settings.reminderSites || []).includes(HOST);

  // Your own machine is never watched — dev servers are work, not browsing.
  function isLocalHost(host) {
    return host === 'localhost' || host.endsWith('.localhost') ||
      host === '0.0.0.0' || host === '::1' || host === '[::1]' ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  }

  const isIgnoredHost = () =>
    isLocalHost(HOST) || matchesList(HOST, settings.ignoredSites);

  const JESUS_SIZES = { small: 64, medium: 96, large: 144 };
  const jesusWidthPx = () => JESUS_SIZES[settings.jesusSize] || JESUS_SIZES.medium;

  function whenBodyReady() {
    return new Promise((resolve) => {
      if (document.body) return resolve();
      const t = setInterval(() => {
        if (document.body) { clearInterval(t); resolve(); }
      }, 50);
    });
  }

  async function savePrayer(text) {
    const data = await sget(['prayers']);
    const prayers = data.prayers || [];
    prayers.push({ when: new Date().toISOString(), site: HOST, text: String(text).slice(0, 2000) });
    while (prayers.length > 200) prayers.shift();
    await sset({ prayers });
  }

  // ---------- little sounds ----------
  // Synthesised on the spot — no audio files, no network, nothing to load.

  let audioCtx = null;

  // Each note: { f: hertz, at: seconds from now, dur: seconds, gain: 0-1 }.
  const SOUND_SPAWN = [
    { f: 587.33, at: 0, dur: 0.30, gain: 0.055 },  // D5
    { f: 880.00, at: 0.09, dur: 0.34, gain: 0.045 }, // A5
    { f: 1174.66, at: 0.18, dur: 0.46, gain: 0.03 }  // D6
  ];
  const SOUND_LEAVE = [
    { f: 880.00, at: 0, dur: 0.22, gain: 0.045 },
    { f: 587.33, at: 0.08, dur: 0.30, gain: 0.035 }
  ];
  const SOUND_CLICK = [{ f: 720, at: 0, dur: 0.06, gain: 0.05, type: 'triangle' }];

  function playSound(notes) {
    if (!settings.sounds) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      // Chrome keeps the context suspended until the page has been interacted
      // with; if the resume is refused we simply stay quiet.
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const t0 = audioCtx.currentTime;
      for (const n of notes) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = n.type || 'sine';
        osc.frequency.setValueAtTime(n.f, t0 + n.at);
        gain.gain.setValueAtTime(0.0001, t0 + n.at);
        gain.gain.exponentialRampToValueAtTime(n.gain, t0 + n.at + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t0 + n.at);
        osc.stop(t0 + n.at + n.dur + 0.03);
      }
    } catch (e) { /* audio is a garnish, never a requirement */ }
  }

  const clickSound = () => playSound(SOUND_CLICK);

  // ---------- styles ----------

  const CSS_TEXT = `
    :host { all: initial; }
    * { box-sizing: border-box; margin: 0; padding: 0;
        font-family: Georgia, 'Palatino Linotype', 'Book Antiqua', 'Times New Roman', serif; }
    .jz-hidden { display: none !important; }

    .jz-wrap { position: fixed; right: 80px; bottom: 16px; z-index: 2147483647;
      display: flex; flex-direction: column; align-items: center; width: 150px;
      user-select: none; -webkit-user-select: none; }
    .jz-img { width: 96px; height: auto; image-rendering: pixelated; cursor: grab;
      filter: drop-shadow(0 6px 8px rgba(0,0,0,.45));
      animation: jz-bob 3s ease-in-out infinite; touch-action: none; }
    .jz-img:active { cursor: grabbing; }
    @keyframes jz-bob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-6px); } }

    /* Arriving and departing. */
    @keyframes jz-spawn {
      0%   { opacity: 0; transform: translateY(16px) scale(.45); }
      55%  { opacity: 1; transform: translateY(-7px) scale(1.09); }
      75%  { transform: translateY(2px) scale(.98); }
      100% { opacity: 1; transform: translateY(0) scale(1); }
    }
    @keyframes jz-leave {
      0%   { opacity: 1; transform: translateY(0) scale(1); }
      25%  { opacity: 1; transform: translateY(5px) scale(.93); }
      100% { opacity: 0; transform: translateY(-30px) scale(.45); }
    }
    @keyframes jz-halo {
      0%   { opacity: .95; transform: translate(-50%,-50%) scale(.15); }
      100% { opacity: 0; transform: translate(-50%,-50%) scale(2.4); }
    }
    .jz-wrap.jz-spawning { animation: jz-spawn .6s cubic-bezier(.2,1.25,.4,1) both; }
    .jz-wrap.jz-leaving { animation: jz-leave .46s ease-in both; pointer-events: none; }
    .jz-halo { position: absolute; left: 50%; top: 55%; width: 170px; height: 170px;
      border-radius: 50%; pointer-events: none; z-index: -1;
      background: radial-gradient(circle, rgba(255,240,190,.9) 0%,
        rgba(246,201,69,.35) 45%, rgba(246,201,69,0) 70%);
      animation: jz-halo .75s ease-out both; }

    .jz-bubble { position: absolute; left: 0; bottom: 100%;
      width: min(300px, calc(100vw - 24px));
      margin-bottom: 14px; padding: 16px 22px;
      background: linear-gradient(160deg, #f6ead0 0%, #eeddb0 45%, #e7d19b 100%);
      border: 2px solid #7a5b2e; border-radius: 6px;
      box-shadow: inset 0 0 18px rgba(122,91,46,.35), 0 8px 18px rgba(0,0,0,.4);
      color: #3d2b12; font-size: 14px; line-height: 1.55; text-align: center; }
    .jz-bubble::before, .jz-bubble::after { content: ''; position: absolute;
      top: -7px; bottom: -7px; width: 11px;
      background: linear-gradient(90deg, #8a6733, #c9a25e 45%, #7c5c2b);
      border: 2px solid #5d431f; border-radius: 6px; }
    .jz-bubble::before { left: -9px; }
    .jz-bubble::after { right: -9px; }
    .jz-tail { position: absolute; bottom: -8px; left: 50%; width: 14px; height: 14px;
      transform: translateX(-50%) rotate(45deg); background: #e7d19b;
      border-right: 2px solid #7a5b2e; border-bottom: 2px solid #7a5b2e; }
    /* When there is no room above him the bubble hangs below instead. */
    .jz-bubble.jz-below { bottom: auto; top: 100%; margin: 14px 0 0; }
    .jz-bubble.jz-below .jz-tail { bottom: auto; top: -8px; background: #f6ead0;
      border: 0; border-left: 2px solid #7a5b2e; border-top: 2px solid #7a5b2e; }
    .jz-bubble-text { white-space: pre-line; }
    .jz-ref { display: block; margin-top: 8px; font-style: italic; font-size: 12.5px;
      color: #6b4d22; letter-spacing: 1px; }
    .jz-close { position: absolute; top: -11px; right: -13px; z-index: 2;
      width: 24px; height: 24px; padding: 0; line-height: 20px; text-align: center;
      font-size: 14px; cursor: pointer; color: #f7ecd2;
      background: linear-gradient(180deg, #8a6733, #6b4d22);
      border: 2px solid #4a3416; border-radius: 50%;
      box-shadow: 0 2px 4px rgba(0,0,0,.4); }
    .jz-close:hover { filter: brightness(1.2); }

    .jz-btn-row { display: flex; gap: 12px; margin-top: 14px; justify-content: center; }
    .jz-btn { font: inherit; font-size: 14px; padding: 6px 24px; cursor: pointer;
      color: #f7ecd2; background: linear-gradient(180deg, #8a6733, #6b4d22);
      border: 2px solid #4a3416; border-radius: 4px; box-shadow: 0 2px 0 #3a2810;
      letter-spacing: 1px; }
    .jz-btn:hover { filter: brightness(1.15); }
    .jz-btn:active { transform: translateY(1px); }
    .jz-btn[disabled] { opacity: .45; cursor: default; }
    .jz-btn[disabled]:hover { filter: none; }

    .jz-overlay { position: fixed; inset: 0; z-index: 2147483647;
      display: flex; align-items: center; justify-content: center; padding: 28px;
      background: radial-gradient(ellipse at center, rgba(26,17,6,.94), rgba(9,5,2,.985));
      animation: jz-fade .5s ease; }
    @keyframes jz-fade { from { opacity: 0; } }
    /* <dialog> shown via showModal() renders in the browser's top layer —
       always above ordinary page content, no matter what z-index or
       stacking-context tricks the page's own CSS plays. Just strip the
       UA chrome that comes with the element. */
    dialog.jz-overlay { border: 0; max-width: none; max-height: none;
      width: 100%; height: 100%; color: inherit; }
    dialog.jz-overlay::backdrop { background: transparent; }

    .jz-scrollwrap { position: relative; width: min(560px, 94vw); }
    .jz-rod { position: absolute; left: -16px; right: -16px; height: 18px; z-index: 1;
      background: linear-gradient(180deg, #9a7439, #cfa763 45%, #7c5c2b);
      border: 2px solid #4a3416; border-radius: 9px;
      box-shadow: 0 4px 10px rgba(0,0,0,.5); }
    .jz-rod-top { top: -9px; }
    .jz-rod-bottom { bottom: -9px; }
    .jz-scroll { max-height: 84vh; overflow-y: auto; padding: 40px 42px 34px;
      background:
        repeating-linear-gradient(0deg, rgba(122,91,46,.06) 0 2px, transparent 2px 5px),
        linear-gradient(165deg, #f6ead0 0%, #eeddb0 50%, #e3cd96 100%);
      border: 3px solid #6d5124; border-radius: 8px; text-align: center;
      color: #3a2a10; font-size: 15px; line-height: 1.6;
      box-shadow: inset 0 0 60px rgba(109,81,36,.45), 0 24px 60px rgba(0,0,0,.6); }
    .jz-big-img { width: 120px; height: auto; image-rendering: pixelated;
      filter: drop-shadow(0 0 24px rgba(246,201,69,.55)); }
    .jz-title { font-size: 26px; letter-spacing: 5px; font-variant: small-caps;
      margin: 12px 0 4px; color: #4a3210; text-shadow: 0 1px 0 #fff3d0; }
    .jz-divider { margin: 14px auto; width: 55%; border: 0;
      border-top: 2px solid rgba(109,81,36,.45); }
    .jz-word { margin: 0 auto; max-width: 42ch; }
    .jz-verse { margin: 10px auto 0; max-width: 44ch; font-style: italic; font-size: 14px;
      color: #5d431f; }
    .jz-msgbox { margin-top: 16px; text-align: left; }
    .jz-msgbox label { display: block; text-align: center; font-variant: small-caps;
      letter-spacing: 2px; margin-bottom: 6px; color: #5d431f; }
    .jz-textarea { width: 100%; min-height: 72px; padding: 10px; font: inherit;
      font-size: 14px; color: #3a2a10; background: rgba(255,248,225,.8);
      border: 2px solid #7a5b2e; border-radius: 4px; resize: vertical; }
    .jz-msg-actions { text-align: center; margin-top: 8px; }
    .jz-ack { font-style: italic; margin-top: 10px; text-align: center; color: #5d431f; }
    .jz-count { margin-top: 16px; font-size: 13px; color: #6b4d22; letter-spacing: 1px; }
    .jz-passes { margin: 12px auto 0; max-width: 44ch; font-size: 13px;
      font-variant: small-caps; letter-spacing: 1.5px; color: #6b4d22; }
    .jz-passes b { color: #9c3c34; font-size: 15px; }

    .jz-timer { position: fixed; z-index: 2147483647;
      padding: 5px 13px; font-size: 12.5px; letter-spacing: 1px; color: #3d2b12;
      background: linear-gradient(160deg, #f6ead0, #e7d19b);
      border: 2px solid #7a5b2e; border-radius: 999px;
      box-shadow: inset 0 0 8px rgba(122,91,46,.3), 0 4px 10px rgba(0,0,0,.35);
      user-select: none; -webkit-user-select: none; cursor: default; }
    .jz-timer.jz-over { color: #9c3c34; font-weight: bold; }

    @media (prefers-reduced-motion: reduce) {
      .jz-img { animation: none; }
      .jz-halo { display: none; }
      .jz-wrap.jz-spawning, .jz-wrap.jz-leaving { animation-duration: .01ms; }
    }
  `;

  function guardKeys(shadow) {
    // Keep keystrokes inside our UI — otherwise the page's hotkey handlers
    // (YouTube, Reddit, etc.) react while typing in the prayer box.
    for (const type of ['keydown', 'keyup', 'keypress']) {
      shadow.addEventListener(type, (e) => e.stopPropagation());
    }
  }

  function applyStyles(shadow) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS_TEXT);
      shadow.adoptedStyleSheets = [sheet];
    } catch (e) {
      const st = document.createElement('style');
      st.textContent = CSS_TEXT;
      shadow.appendChild(st);
    }
  }

  // ---------- the companion ----------

  function ensureJesus() {
    if (ui && ui.root.isConnected) return ui;
    const root = document.createElement('jesusfy-root');
    root.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
    const shadow = root.attachShadow({ mode: 'open' });
    applyStyles(shadow);
    guardKeys(shadow);

    const wrap = document.createElement('div');
    wrap.className = 'jz-wrap';

    const bubble = document.createElement('div');
    bubble.className = 'jz-bubble jz-hidden';

    const img = document.createElement('img');
    img.className = 'jz-img';
    img.alt = 'Jesus';
    img.draggable = false;
    img.src = chrome.runtime.getURL('assets/jesus.png');
    img.style.width = jesusWidthPx() + 'px';
    img.title = 'Drag me around. Double-click to hide me until your next visit.';
    // His height is unknown until the sprite lands; re-settle once it has.
    img.addEventListener('load', () => {
      if (!ui || ui.wrap !== wrap) return; // a later companion took his place
      const left = parseFloat(wrap.style.left);
      if (Number.isFinite(left)) setPos(left, parseFloat(wrap.style.top) || 0);
      layoutBubble();
    });

    wrap.appendChild(bubble);
    wrap.appendChild(img);
    shadow.appendChild(wrap);
    (document.body || document.documentElement).appendChild(root);

    ui = { root, shadow, wrap, img, bubble };
    makeDraggable(wrap, img);
    restorePosition(wrap);
    animateSpawn(wrap);

    img.addEventListener('dblclick', () => {
      if (!promptShowing && !overlayShowing) hideJesus();
    });
    return ui;
  }

  // He does not blink into existence — he arrives.
  function animateSpawn(wrap) {
    wrap.classList.remove('jz-leaving');
    wrap.classList.add('jz-spawning');
    const halo = document.createElement('i');
    halo.className = 'jz-halo';
    wrap.appendChild(halo);
    setTimeout(() => halo.remove(), 800);
    setTimeout(() => wrap.classList.remove('jz-spawning'), 650);
    playSound(SOUND_SPAWN);
  }

  // Bring him back after a double-click dismissal, with the same entrance.
  function showJesus() {
    const u = ensureJesus();
    if (u.wrap.classList.contains('jz-hidden')) {
      u.wrap.classList.remove('jz-hidden');
      animateSpawn(u.wrap);
    }
    return u;
  }

  // Fades him out, but keeps him around to be summoned again.
  function hideJesus() {
    if (!ui || ui.wrap.classList.contains('jz-hidden')) return;
    const wrap = ui.wrap;
    hideBubble();
    wrap.classList.remove('jz-spawning');
    wrap.classList.add('jz-leaving');
    playSound(SOUND_LEAVE);
    setTimeout(() => {
      wrap.classList.remove('jz-leaving');
      wrap.classList.add('jz-hidden');
    }, LEAVE_ANIM_MS);
  }

  function removeJesus(instant) {
    if (!ui) return;
    const gone = ui;
    ui = null;
    if (instant || gone.wrap.classList.contains('jz-hidden')) {
      gone.root.remove();
      return;
    }
    gone.wrap.classList.remove('jz-spawning');
    gone.wrap.classList.add('jz-leaving');
    playSound(SOUND_LEAVE);
    setTimeout(() => gone.root.remove(), LEAVE_ANIM_MS);
  }

  // ---------- the on-page timer chip ----------

  let timerUi = null;
  let timerHidden = false;

  function fmtDuration(s) {
    return s < 60 ? Math.round(s) + 's' : Math.round(s / 60) + ' min';
  }

  function applyTimerPosition(chip) {
    const pos = settings.timerPosition || 'bottom-left';
    chip.style.top = pos.indexOf('top') === 0 ? '12px' : 'auto';
    chip.style.bottom = pos.indexOf('bottom') === 0 ? '12px' : 'auto';
    chip.style.left = pos.indexOf('left') > 0 ? '12px' : 'auto';
    chip.style.right = pos.indexOf('right') > 0 ? '12px' : 'auto';
  }

  function ensureTimer() {
    if (timerUi && timerUi.root.isConnected) return timerUi;
    const root = document.createElement('jesusfy-timer');
    root.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
    const shadow = root.attachShadow({ mode: 'open' });
    applyStyles(shadow);
    const chip = document.createElement('div');
    chip.className = 'jz-timer';
    chip.title = 'Time on ' + HOST + ' today. Double-click to hide until the next page load.';
    chip.addEventListener('dblclick', () => { timerHidden = true; removeTimer(); });
    applyTimerPosition(chip);
    shadow.appendChild(chip);
    (document.body || document.documentElement).appendChild(root);
    timerUi = { root, chip };
    return timerUi;
  }

  function removeTimer() {
    if (timerUi) { timerUi.root.remove(); timerUi = null; }
  }

  function updateTimer(seconds) {
    if (!settings.showTimer || timerHidden || pageBlocked) { removeTimer(); return; }
    const t = ensureTimer();
    const limitSec = Math.max(1, Number(settings.thresholdMinutes) || 1) * 60;
    t.chip.textContent = '✝ ' + fmtDuration(seconds) + ' today';
    t.chip.classList.toggle('jz-over', seconds >= limitSec);
  }

  function setPos(x, y) {
    if (!ui) return;
    // The bubble floats free of the layout, so the wrap is only as tall as he is.
    const h = ui.wrap.offsetHeight || 120;
    const maxX = Math.max(0, window.innerWidth - 110);
    const maxY = Math.max(0, window.innerHeight - h);
    x = Math.min(Math.max(-30, x), maxX);
    y = Math.min(Math.max(0, y), maxY);
    ui.wrap.style.left = x + 'px';
    ui.wrap.style.top = y + 'px';
    ui.wrap.style.right = 'auto';
    ui.wrap.style.bottom = 'auto';
    layoutBubble();
  }

  // Back to the corner he started in (the popup's Reset button, and any tab
  // that hears the saved spot being cleared).
  function resetPosition() {
    if (!ui) return;
    ui.wrap.style.left = '';
    ui.wrap.style.top = '';
    ui.wrap.style.right = '';
    ui.wrap.style.bottom = '';
    layoutBubble();
  }

  async function restorePosition(wrap) {
    try {
      const data = await sget(['jesusPos']);
      if (data.jesusPos && typeof data.jesusPos.x === 'number') {
        setPos(data.jesusPos.x, data.jesusPos.y);
      }
    } catch (e) { /* default corner is fine */ }
  }

  function makeDraggable(wrap, handle) {
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false, moved = false;
    handle.addEventListener('pointerdown', (e) => {
      dragging = true; moved = false;
      sx = e.clientX; sy = e.clientY;
      const r = wrap.getBoundingClientRect();
      ox = r.left; oy = r.top;
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      if (moved) setPos(ox + dx, oy + dy);
    });
    const stop = async () => {
      if (!dragging) return;
      dragging = false;
      if (moved && ui) {
        const r = ui.wrap.getBoundingClientRect();
        try { await sset({ jesusPos: { x: r.left, y: r.top } }); } catch (e) {}
      }
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }

  // ---------- speech bubble ----------

  function clearBubbleTimer() {
    if (bubbleHideTimer) { clearTimeout(bubbleHideTimer); bubbleHideTimer = null; }
  }

  // Where he stands, ignoring any spawn/leave transform mid-flight — a
  // measured rect would be mid-animation and put the bubble in the wrong place.
  function wrapBox() {
    const wrap = ui.wrap;
    const width = wrap.offsetWidth || 150;
    const height = wrap.offsetHeight || 120;
    const sl = parseFloat(wrap.style.left);
    const stp = parseFloat(wrap.style.top);
    return {
      width, height,
      left: Number.isFinite(sl) ? sl : Math.max(0, window.innerWidth - 80 - width),
      top: Number.isFinite(stp) ? stp : Math.max(0, window.innerHeight - 16 - height)
    };
  }

  // The bubble sits outside the flow, anchored to him — so speaking never
  // shoves him down the page, however low he is standing.
  function layoutBubble() {
    if (!ui) return;
    const { bubble } = ui;
    if (bubble.classList.contains('jz-hidden')) return;
    const w = wrapBox();
    const bw = bubble.offsetWidth;
    const bh = bubble.offsetHeight;

    // Above him by default; below when the top of the window is in the way.
    bubble.classList.toggle('jz-below', w.top - bh - 14 < 8);

    // Keep the parchment on screen, then let the tail chase him.
    const centre = w.left + w.width / 2;
    const room = Math.max(8, window.innerWidth - bw - 8);
    const left = Math.min(Math.max(8, centre - bw / 2), room);
    bubble.style.left = (left - w.left) + 'px';
    const tail = bubble.querySelector('.jz-tail');
    if (tail) {
      const tx = Math.min(Math.max(16, centre - left), Math.max(16, bw - 16));
      tail.style.left = tx + 'px';
    }
  }

  function hideBubble() {
    clearBubbleTimer();
    if (ui) ui.bubble.classList.add('jz-hidden');
    window.removeEventListener('keydown', onBubbleKey, true);
  }

  function onBubbleKey(e) {
    // Let the page have the key too — we only take our bubble down.
    if (e.key === 'Escape') hideBubble();
  }

  function bubbleBase() {
    const { wrap, bubble } = showJesus();
    wrap.classList.remove('jz-hidden');
    clearBubbleTimer();
    // Whatever was in here is gone, and so is its Esc handler.
    window.removeEventListener('keydown', onBubbleKey, true);
    bubble.innerHTML = '';
    const tail = document.createElement('i');
    tail.className = 'jz-tail';
    bubble.appendChild(tail);
    bubble.classList.remove('jz-hidden');
    return bubble;
  }

  // A dismiss button, so a verse never has to be waited out.
  function addBubbleCloser(bubble) {
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'jz-close';
    x.textContent = '✕';
    x.title = 'Dismiss (Esc)';
    x.setAttribute('aria-label', 'Dismiss');
    x.addEventListener('click', () => { clickSound(); hideBubble(); });
    bubble.appendChild(x);
    window.addEventListener('keydown', onBubbleKey, true);
  }

  function showBubbleText(text, ref, lingerMs) {
    const bubble = bubbleBase();
    const p = document.createElement('div');
    p.className = 'jz-bubble-text';
    p.textContent = text;
    bubble.appendChild(p);
    if (ref) {
      const r = document.createElement('span');
      r.className = 'jz-ref';
      r.textContent = '— ' + ref;
      bubble.appendChild(r);
    }
    addBubbleCloser(bubble);
    layoutBubble();
    if (lingerMs) {
      bubbleHideTimer = setTimeout(hideBubble, lingerMs);
    }
  }

  function askInBubble(text, labels) {
    return new Promise((resolve) => {
      const bubble = bubbleBase();
      const p = document.createElement('div');
      p.className = 'jz-bubble-text';
      p.textContent = text;
      bubble.appendChild(p);
      const row = document.createElement('div');
      row.className = 'jz-btn-row';
      for (const label of labels) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'jz-btn';
        b.textContent = label;
        b.addEventListener('click', () => { clickSound(); resolve(label); }, { once: true });
        row.appendChild(b);
      }
      bubble.appendChild(row);
      // No closer here: a question waits for its answer.
      layoutBubble();
    });
  }

  // ---------- prayer box (shared by overlays) ----------

  function buildPrayerBox() {
    const box = document.createElement('div');
    box.className = 'jz-msgbox';

    const label = document.createElement('label');
    label.textContent = 'Send Jesus a message';
    const ta = document.createElement('textarea');
    ta.className = 'jz-textarea';
    ta.placeholder = 'Write whatever is on your heart…';
    const actions = document.createElement('div');
    actions.className = 'jz-msg-actions';
    const send = document.createElement('button');
    send.type = 'button';
    send.className = 'jz-btn';
    send.textContent = 'Send to Jesus';
    actions.appendChild(send);

    box.appendChild(label);
    box.appendChild(ta);
    box.appendChild(actions);

    send.addEventListener('click', async () => {
      const text = ta.value.trim();
      if (!text) return;
      clickSound();
      send.disabled = true;
      try { await savePrayer(text); } catch (e) {}
      const ack = document.createElement('div');
      ack.className = 'jz-ack';
      ack.textContent = ACKNOWLEDGMENTS[Math.floor(Math.random() * ACKNOWLEDGMENTS.length)];
      box.innerHTML = '';
      box.appendChild(ack);
    });
    return box;
  }

  // ---------- scroll overlay chrome ----------

  let savedOverflow = null;
  function lockScroll(lock) {
    const el = document.documentElement;
    if (lock) {
      if (savedOverflow === null) savedOverflow = el.style.overflow || '';
      el.style.overflow = 'hidden';
    } else if (savedOverflow !== null) {
      el.style.overflow = savedOverflow;
      savedOverflow = null;
    }
  }

  function buildScrollOverlay() {
    const overlay = document.createElement('div');
    overlay.className = 'jz-overlay';
    const scrollwrap = document.createElement('div');
    scrollwrap.className = 'jz-scrollwrap';
    const rodTop = document.createElement('i');
    rodTop.className = 'jz-rod jz-rod-top';
    const rodBottom = document.createElement('i');
    rodBottom.className = 'jz-rod jz-rod-bottom';
    const scroll = document.createElement('div');
    scroll.className = 'jz-scroll';
    scrollwrap.appendChild(rodTop);
    scrollwrap.appendChild(scroll);
    scrollwrap.appendChild(rodBottom);
    overlay.appendChild(scrollwrap);
    return { overlay, scroll };
  }

  function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function bigJesusImg() {
    const img = el('img', 'jz-big-img');
    img.alt = 'Jesus';
    // Sites with a tight img-src (Reddit allows only redditstatic.com) can
    // refuse our own artwork; a scroll without the portrait beats a broken icon.
    img.addEventListener('error', () => img.remove());
    img.src = chrome.runtime.getURL('assets/jesus.png');
    return img;
  }

  // ---------- the love overlay (reminder scroll) ----------

  function showLoveOverlay() {
    return new Promise((resolve) => {
      if (overlayShowing) return resolve();
      overlayShowing = true;
      const { shadow } = ensureJesus();
      const { overlay, scroll } = buildScrollOverlay();

      scroll.appendChild(bigJesusImg());
      scroll.appendChild(el('h1', 'jz-title', 'Jesus Loves You'));
      scroll.appendChild(el('hr', 'jz-divider'));
      scroll.appendChild(el('p', 'jz-word',
        'My child, you have spent a long time on ' + HOST + ' today. ' +
        'Whatever you are looking for here, know that you are already loved beyond measure. ' +
        'Lay down your burden — give your power to Jesus, and you will find rest.'));
      const s = JESUSFY_SCRIPTURES[0];
      scroll.appendChild(el('p', 'jz-verse', '“' + s.text + '” — ' + s.ref));
      const passes = el('p', 'jz-passes');
      scroll.appendChild(passes);
      renderBypassLine(passes);
      scroll.appendChild(el('hr', 'jz-divider'));
      scroll.appendChild(buildPrayerBox());

      const count = el('div', 'jz-count');
      const actions = el('div', 'jz-msg-actions');
      const cont = el('button', 'jz-btn', 'Continue');
      cont.type = 'button';
      cont.disabled = true;
      actions.appendChild(cont);
      scroll.appendChild(count);
      scroll.appendChild(actions);

      let remaining = CONTINUE_WAIT_SECONDS;
      count.textContent = 'You can continue in ' + remaining + '…';
      const tick = setInterval(() => {
        remaining -= 1;
        if (remaining > 0) {
          count.textContent = 'You can continue in ' + remaining + '…';
        } else {
          clearInterval(tick);
          count.textContent = 'The way is open.';
          cont.disabled = false;
        }
      }, 1000);

      cont.addEventListener('click', () => {
        clickSound();
        overlay.remove();
        lockScroll(false);
        overlayShowing = false;
        stampOverlayClosed();
        scheduleOverlayRepeat();
        resolve();
      }, { once: true });

      shadow.appendChild(overlay);
      lockScroll(true);
      const ta = scroll.querySelector('.jz-textarea');
      if (ta) setTimeout(() => { try { ta.focus(); } catch (e) {} }, 80);
    });
  }

  // How often this scroll has been walked past on this site.
  async function renderBypassLine(node) {
    let st = {};
    try {
      const data = await sget(['promptState']);
      st = (data.promptState || {})[HOST] || {};
    } catch (e) { return; }
    const total = Number(st.bypassCount) || 0;
    const today = st.bypassDate === dayKey() ? (Number(st.bypassToday) || 0) : 0;
    node.textContent = '';
    if (!total) {
      node.textContent = 'This is the first time this scroll has found you on ' + HOST + '.';
      return;
    }
    const times = el('b', null, total + (total === 1 ? ' time' : ' times'));
    node.appendChild(document.createTextNode('You have walked past this scroll '));
    node.appendChild(times);
    node.appendChild(document.createTextNode(
      ' on ' + HOST + (today ? ' — ' + today + ' today.' : '.')));
  }

  // ---------- the returning scroll ----------

  async function stampOverlayClosed() {
    try {
      const data = await sget(['promptState']);
      const ps = data.promptState || {};
      const st = ps[HOST] || {};
      const today = dayKey();
      st.lastOverlayAt = Date.now();
      st.lastOverlayDate = today;
      // Pressing Continue is a bypass, and the scroll remembers every one.
      st.bypassCount = (Number(st.bypassCount) || 0) + 1;
      st.bypassToday = (st.bypassDate === today ? (Number(st.bypassToday) || 0) : 0) + 1;
      st.bypassDate = today;
      ps[HOST] = st;
      await sset({ promptState: ps });
    } catch (e) {}
  }

  // The scroll returns overlayRepeatMinutes after Continue, for as long as
  // the user stays on a reminder site (Every-visit mode only).
  function scheduleOverlayRepeat(delayMs) {
    if (overlayRepeatTimer) { clearTimeout(overlayRepeatTimer); overlayRepeatTimer = null; }
    const mins = Number(settings.overlayRepeatMinutes);
    if (!mins || mins <= 0) return;
    if (settings.overlayFrequency !== 'always' || !isReminderSite() || pageBlocked) return;
    const wait = Math.max(5000, delayMs === undefined ? mins * 60 * 1000 : delayMs);
    overlayRepeatTimer = setTimeout(async () => {
      overlayRepeatTimer = null;
      if (pageBlocked) return;
      if (promptShowing || overlayShowing || document.visibilityState !== 'visible') {
        scheduleOverlayRepeat(30 * 1000); // not a good moment — try again soon
        return;
      }
      await showLoveOverlay(); // its Continue button schedules the next return
    }, wait);
  }

  // ---------- the hard block (adult sites) ----------

  function stopMediaEl(m) {
    try {
      m.pause();
      m.muted = true;
      m.removeAttribute('autoplay');
      m.currentTime = 0;
    } catch (e) {}
  }

  function blockPage() {
    if (pageBlocked) return;
    pageBlocked = true;
    console.info('[Jesusfy] Blocking ' + HOST + '.');
    removeJesus(true);
    removeTimer();

    // We used to window.stop() the page here, then patch around the fact that
    // an aborted parse often never produces a <body> (the parser gives up
    // mid-<head> on sites with a big one), leaving render-blocking stylesheets
    // in flight and our overlay stuck in a document that never painted — a
    // blank page with no message. Letting the page load normally and only
    // then injecting the overlay sidesteps that race entirely.
    if (document.readyState === 'complete') {
      showBlockOverlay();
    } else {
      window.addEventListener('load', showBlockOverlay, { once: true });
    }

    // Give video/audio a second — long enough not to race the page's own
    // setup, short enough that nothing plays for long behind the overlay —
    // then cut off anything playing and keep it off from then on.
    setTimeout(() => {
      try { document.querySelectorAll('video, audio').forEach(stopMediaEl); } catch (e) {}
      document.addEventListener('play', (e) => {
        const t = e.target;
        if (t && (t.tagName === 'VIDEO' || t.tagName === 'AUDIO')) stopMediaEl(t);
      }, true);
    }, 1000);
  }

  // A <dialog>, not a plain positioned div — some sites (Reddit among them)
  // ship CSS that puts their own UI in a stacking context our overlay can
  // never out-z-index from inside the normal document tree. showModal()
  // promotes the dialog to the browser's top layer instead, which always
  // paints above regular content regardless of any of that.
  function buildBlockOverlay() {
    const overlay = document.createElement('dialog');
    overlay.className = 'jz-overlay';
    const scrollwrap = document.createElement('div');
    scrollwrap.className = 'jz-scrollwrap';
    const rodTop = document.createElement('i');
    rodTop.className = 'jz-rod jz-rod-top';
    const rodBottom = document.createElement('i');
    rodBottom.className = 'jz-rod jz-rod-bottom';
    const scroll = document.createElement('div');
    scroll.className = 'jz-scroll';
    scrollwrap.appendChild(rodTop);
    scrollwrap.appendChild(scroll);
    scrollwrap.appendChild(rodBottom);
    overlay.appendChild(scrollwrap);
    // Escape closing the dialog is native <dialog> behaviour; a hard block
    // isn't something to Esc past.
    overlay.addEventListener('cancel', (e) => e.preventDefault());
    return { overlay, scroll };
  }

  function showBlockOverlay() {
    const root = document.createElement('jesusfy-block');
    root.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
    const shadow = root.attachShadow({ mode: 'open' });
    applyStyles(shadow);
    guardKeys(shadow);

    const { overlay, scroll } = buildBlockOverlay();
    overlay.style.background = 'rgba(9,5,2,0.99)';

    scroll.appendChild(bigJesusImg());
    scroll.appendChild(el('h1', 'jz-title', 'Turn Back, Beloved Child'));
    scroll.appendChild(el('hr', 'jz-divider'));
    scroll.appendChild(el('p', 'jz-word',
      'This place would dim the light inside you. Jesus loves you far too much ' +
      'to watch you wander here. You are stronger than this moment — ' +
      'give your struggle to Him, and be free.'));
    const s = JESUSFY_SCRIPTURES[1] || JESUSFY_SCRIPTURES[0];
    scroll.appendChild(el('p', 'jz-verse', '“' + s.text + '” — ' + s.ref));
    scroll.appendChild(el('hr', 'jz-divider'));
    scroll.appendChild(buildPrayerBox());

    const actions = el('div', 'jz-msg-actions');
    actions.style.marginTop = '16px';
    const leave = el('button', 'jz-btn', 'Deliver me from temptation');
    leave.type = 'button';
    leave.addEventListener('click', () => {
      try { location.replace('https://www.bible.com/'); }
      catch (e) { location.href = 'https://www.bible.com/'; }
    });
    actions.appendChild(leave);
    scroll.appendChild(actions);

    shadow.appendChild(overlay);
    document.documentElement.appendChild(root);
    try { overlay.showModal(); } catch (e) {}
    lockScroll(true);
    const ta = scroll.querySelector('.jz-textarea');
    if (ta) setTimeout(() => { try { ta.focus(); } catch (e) {} }, 80);

    // Some sites (SPAs especially) re-render large chunks of the document
    // after load; keep the overlay in place — and in the top layer — if
    // that ever knocks it loose (removing a dialog from the document closes
    // it, so it needs both re-attaching and re-opening).
    const ensureAttached = () => {
      if (!root.isConnected) document.documentElement.appendChild(root);
      if (!overlay.open) { try { overlay.showModal(); } catch (e) {} }
    };
    try {
      new MutationObserver(ensureAttached).observe(document.documentElement, { childList: true });
    } catch (e) {}
    setInterval(ensureAttached, 1500);
  }

  // ---------- scriptures ----------

  function startScriptures() {
    if (scriptureTimer) return;
    const minutes = Math.max(0.2, Number(settings.scriptureIntervalMinutes) || 2);
    scriptureTimer = setInterval(() => {
      if (document.visibilityState === 'visible') speakScripture();
      else scripturePending = true;
    }, minutes * 60 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && scripturePending) {
        scripturePending = false;
        speakScripture();
      }
    });
  }

  async function speakScripture() {
    if (promptShowing || overlayShowing) return;
    if (!JESUSFY_SCRIPTURES.length) return;
    let idx = 0;
    try {
      const data = await sget(['scriptureIdx']);
      idx = (Number(data.scriptureIdx) || 0) % JESUSFY_SCRIPTURES.length;
      await sset({ scriptureIdx: idx + 1 });
    } catch (e) {}
    const s = JESUSFY_SCRIPTURES[idx];
    showBubbleText('“' + s.text + '”', s.ref, BUBBLE_LINGER_MS);
  }

  // ---------- the intervention ----------

  async function runPromptFlow() {
    promptShowing = true;
    const first = await askInBubble(
      'Hey, looks like ur using this website for often, is this an issue for you?',
      ['Yes', 'No']
    );
    if (first !== 'Yes') {
      await markAnswered('no');
      showBubbleText('No worries. I will be nearby if you need me.', null, 6000);
      promptShowing = false;
      setTimeout(() => { if (!isReminderSite() && !promptShowing && !overlayShowing) removeJesus(); }, 6500);
      return;
    }

    const second = await askInBubble(
      'Should we start reminding you about me on this website?',
      ['Yes', 'No']
    );
    if (second !== 'Yes') {
      await markAnswered('no-reminders');
      showBubbleText('That is okay. Take care, and remember that you are loved.', null, 6000);
      promptShowing = false;
      setTimeout(() => { if (!isReminderSite() && !promptShowing && !overlayShowing) removeJesus(); }, 6500);
      return;
    }

    // Add this site to the reminder list.
    try {
      const data = await sget(['settings', 'promptState']);
      settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
      if (!settings.reminderSites.includes(HOST)) settings.reminderSites.push(HOST);
      const ps = data.promptState || {};
      const st = ps[HOST] || {};
      st.answer = 'reminders';
      st.lastAnsweredDate = dayKey();
      st.lastOverlayDate = dayKey();
      st.lastOverlayAt = Date.now();
      ps[HOST] = st;
      await sset({ settings, promptState: ps });
    } catch (e) {}

    ui && ui.bubble.classList.add('jz-hidden');
    promptShowing = false;
    await showLoveOverlay();
    showBubbleText('I am with you always. Walk on.', null, 8000);
    startScriptures();
  }

  async function markAnswered(answer) {
    try {
      const data = await sget(['promptState']);
      const ps = data.promptState || {};
      const st = ps[HOST] || {};
      st.lastAnsweredDate = dayKey();
      st.answer = answer;
      ps[HOST] = st;
      await sset({ promptState: ps });
    } catch (e) {}
  }

  async function evaluate(todaySeconds) {
    if (promptShowing || overlayShowing || paused) return;
    if (isReminderSite()) return;
    if (todaySeconds < Math.max(1, Number(settings.thresholdMinutes) || 1) * 60) return;

    // Only an actual answer silences the prompt for the day — never a failed
    // attempt to show it (that used to suppress it until tomorrow).
    const data = await sget(['promptState']);
    const st = (data.promptState || {})[HOST] || {};
    if (st.lastAnsweredDate === dayKey()) return;
    console.info('[Jesusfy] Daily limit reached on ' + HOST + ' — asking.');
    runPromptFlow();
  }

  // ---------- time tracking ----------

  function startHeartbeat() {
    setInterval(async () => {
      if (pageBlocked || paused) return;
      if (document.visibilityState !== 'visible') return;
      try {
        const data = await sget(['usage', 'sessions']);

        // Keep the visit alive while the page is on screen, so in-site
        // navigation is never mistaken for a fresh arrival.
        const sessions = data.sessions || {};
        const now = Date.now();
        for (const h of Object.keys(sessions)) {
          if (now - sessions[h] > 2 * 24 * 60 * 60 * 1000) delete sessions[h];
        }
        sessions[HOST] = now;

        // Time only counts while the window is actually focused.
        if (!document.hasFocus()) {
          await sset({ sessions });
          updateTimer((((data.usage || {})[dayKey()] || {})[HOST]) || 0);
          return;
        }

        const today = dayKey();
        const usage = data.usage || {};
        const days = Object.keys(usage).sort();
        while (days.length > USAGE_KEEP_DAYS) delete usage[days.shift()];
        const dayUsage = usage[today] = usage[today] || {};
        dayUsage[HOST] = (dayUsage[HOST] || 0) + HEARTBEAT_SECONDS;
        await sset({ usage, sessions });
        updateTimer(dayUsage[HOST]);
        console.debug('[Jesusfy] ' + HOST + ': ' + dayUsage[HOST] + 's today (limit ' +
          Math.max(1, Number(settings.thresholdMinutes) || 1) * 60 + 's)');
        await evaluate(dayUsage[HOST]);
      } catch (e) {
        // Extension was reloaded mid-flight; this page's script sleeps in peace.
      }
    }, HEARTBEAT_SECONDS * 1000);
  }

  // ---------- reminder-site arrival ----------

  async function onReminderSiteLoad() {
    ensureJesus();
    startScriptures();

    const freq = settings.overlayFrequency;
    if (freq === 'never') return;
    try {
      const data = await sget(['promptState', 'sessions']);
      const sessions = data.sessions || {};
      const lastSeen = Number(sessions[HOST]) || 0;
      const sameVisit = Date.now() - lastSeen < VISIT_GAP_MINUTES * 60 * 1000;
      sessions[HOST] = Date.now();

      // A deliberate refresh reopens the scroll; a link click does not.
      const nav = (performance.getEntriesByType &&
        performance.getEntriesByType('navigation')[0]) || null;
      const wasReload = !!nav && nav.type === 'reload';

      const ps = data.promptState || {};
      const st = ps[HOST] || {};
      const today = dayKey();
      const show = freq === 'daily'
        ? st.lastOverlayDate !== today
        : (!sameVisit || wasReload); // 'always' = fresh visits and refreshes
      if (!show) {
        await sset({ sessions });
        // Resume the returning-scroll countdown across in-site navigation.
        const mins = Number(settings.overlayRepeatMinutes);
        if (mins > 0) {
          const lastAt = Number(st.lastOverlayAt) || 0;
          const remaining = lastAt ? (lastAt + mins * 60 * 1000 - Date.now()) : undefined;
          scheduleOverlayRepeat(remaining);
        }
        return;
      }

      st.lastOverlayDate = today;
      st.lastOverlayAt = Date.now();
      ps[HOST] = st;
      await sset({ promptState: ps, sessions });
    } catch (e) { return; }
    await showLoveOverlay();
  }

  // ---------- main ----------

  function isBlockedNow() {
    if (isLocalHost(HOST)) return false; // never shield your own dev servers
    return (settings.blockAdult && jesusfyIsAdultHost(HOST)) ||
      matchesList(HOST, settings.customBlocked);
  }

  // The site was untracked (or ignored) from the popup while this tab was
  // open: he leaves at once, and nothing more is recorded here.
  function goQuiet(reason) {
    if (paused) return;
    paused = true;
    console.info('[Jesusfy] ' + HOST + ' is ' + reason + ' — standing down.');
    if (scriptureTimer) { clearInterval(scriptureTimer); scriptureTimer = null; }
    if (overlayRepeatTimer) { clearTimeout(overlayRepeatTimer); overlayRepeatTimer = null; }
    clearBubbleTimer();
    removeTimer();
    removeJesus();
  }

  // If the site's time today is already past the limit, ask right away
  // instead of waiting for the first heartbeat.
  async function evaluateNow() {
    try {
      const data = await sget(['usage']);
      const todaySeconds = ((data.usage || {})[dayKey()] || {})[HOST] || 0;
      updateTimer(todaySeconds);
      if (todaySeconds > 0) await evaluate(todaySeconds);
    } catch (e) {}
  }

  async function main() {
    try {
      const data = await sget(['settings']);
      settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
    } catch (e) { return; }

    // One-time: early installs saved the old once-a-day default; the product
    // default is now a scroll on every fresh visit.
    if (!settings.freqMigrated) {
      if (settings.overlayFrequency === 'daily') settings.overlayFrequency = 'always';
      settings.freqMigrated = true;
      try { await sset({ settings }); } catch (e) {}
    }

    // Let the popup ask how things stand here, and summon Jesus on demand.
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'jesusfy-status') {
        sendResponse({
          alive: true,
          host: HOST,
          version: (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '?',
          blocked: pageBlocked,
          enabled: !!settings.enabled,
          ignored: isIgnoredHost(),
          alwaysIgnored: isLocalHost(HOST),
          reminder: isReminderSite()
        });
      } else if (msg.type === 'jesusfy-summon') {
        if (!pageBlocked && !paused && !promptShowing && !overlayShowing) runPromptFlow();
        sendResponse({ ok: true });
      }
    });

    // React to settings saved from the popup — including blocking this very
    // tab the moment the site is added to a block list.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;

      // The saved spot was cleared: back to the corner he started in.
      if (changes.jesusPos) {
        const pos = changes.jesusPos.newValue;
        if (pos && typeof pos.x === 'number') setPos(pos.x, pos.y);
        else resetPosition();
      }

      if (!changes.settings) return;
      settings = Object.assign({}, DEFAULT_SETTINGS, changes.settings.newValue || {});
      if (isBlockedNow()) blockPage();
      if (isIgnoredHost()) goQuiet('on the ignored list');
      if (!settings.showTimer) removeTimer();
      if (timerUi) applyTimerPosition(timerUi.chip);
      if (ui) ui.img.style.width = jesusWidthPx() + 'px';
      if (overlayRepeatTimer) scheduleOverlayRepeat(); // pick up new interval
    });

    // Keep him and his bubble on screen when the window changes shape.
    window.addEventListener('resize', () => {
      if (!ui) return;
      const left = parseFloat(ui.wrap.style.left);
      if (Number.isFinite(left)) setPos(left, parseFloat(ui.wrap.style.top) || 0);
      else layoutBubble();
    });

    if (isBlockedNow()) { blockPage(); return; }

    const version = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '?';
    if (!settings.enabled) {
      console.info('[Jesusfy] v' + version + ' — disabled in settings, resting.');
      return;
    }
    if (isLocalHost(HOST)) {
      paused = true;
      console.info('[Jesusfy] v' + version + ' — ' + HOST +
        ' is your own machine, always left alone.');
      return;
    }
    if (matchesList(HOST, settings.ignoredSites)) {
      paused = true;
      console.info('[Jesusfy] v' + version + ' — ' + HOST + ' is on the ignored list.');
      return;
    }

    console.info('[Jesusfy] v' + version + ' watching ' + HOST +
      ' (limit ' + settings.thresholdMinutes + ' min/day).');
    await whenBodyReady();
    startHeartbeat();
    if (isReminderSite()) { await onReminderSiteLoad(); return; }
    await evaluateNow();
  }

  main();
})();

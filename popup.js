// Jesusfy popup — settings and records, all from chrome.storage.local.

const DEFAULT_SETTINGS = {
  enabled: true,
  thresholdMinutes: 1,
  scriptureIntervalMinutes: 2,
  overlayFrequency: 'always',
  overlayRepeatMinutes: 10,
  blockAdult: true,
  showTimer: true,
  sounds: true,
  jesusSize: 'medium',
  timerPosition: 'bottom-left',
  customBlocked: [],
  ignoredSites: [],
  reminderSites: []
};

const $ = (id) => document.getElementById(id);
let settings = Object.assign({}, DEFAULT_SETTINGS);
// While an Untrack button is waiting for its confirming click, the live
// refresh holds off so the question does not vanish mid-thought.
let armedUntracks = 0;

function dayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

// Mirrors the content script: your own machine is never watched.
function isLocalHost(host) {
  return host === 'localhost' || host.endsWith('.localhost') ||
    host === '0.0.0.0' || host === '::1' || host === '[::1]' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function normalizeHost(raw) {
  let h = String(raw || '').trim().toLowerCase();
  h = h.replace(/^[a-z]+:\/\//, '').split('/')[0].split(':')[0].replace(/^www\./, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? h : '';
}

async function saveSettings() {
  await chrome.storage.local.set({ settings });
}

function emptyItem(text) {
  const li = document.createElement('li');
  li.className = 'empty';
  li.textContent = text;
  return li;
}

function renderSiteList(ulId, list, onRemove, opts) {
  const o = opts || {};
  const ul = $(ulId);
  ul.innerHTML = '';

  if (o.pinned) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.className = 'site';
    span.textContent = o.pinned;
    const note = document.createElement('span');
    note.className = 'badge';
    note.textContent = 'always';
    li.appendChild(span);
    li.appendChild(note);
    ul.appendChild(li);
  }

  if (!list.length) {
    if (!o.pinned) ul.appendChild(emptyItem('— none —'));
    return;
  }
  for (const site of list) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.className = 'site';
    span.textContent = site;
    li.appendChild(span);

    const badge = o.badgeFor ? o.badgeFor(site) : '';
    if (badge) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = badge;
      if (o.badgeTitle) b.title = o.badgeTitle;
      li.appendChild(b);
    }

    const btn = document.createElement('button');
    btn.className = 'remove';
    btn.textContent = 'Remove';
    btn.addEventListener('click', () => onRemove(site));
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

async function renderLists() {
  const data = await chrome.storage.local.get(['promptState']);
  const promptState = data.promptState || {};

  renderSiteList('reminder-list', settings.reminderSites, async (site) => {
    settings.reminderSites = settings.reminderSites.filter((s) => s !== site);
    await saveSettings();
    renderLists();
  }, {
    badgeFor: (site) => {
      const n = Number((promptState[site] || {}).bypassCount) || 0;
      return n ? n + '×' : '';
    },
    badgeTitle: 'Times you have walked past his scroll here'
  });

  renderSiteList('blocked-list', settings.customBlocked, async (site) => {
    settings.customBlocked = settings.customBlocked.filter((s) => s !== site);
    await saveSettings();
    renderLists();
  });

  renderSiteList('ignored-list', settings.ignoredSites, async (site) => {
    settings.ignoredSites = settings.ignoredSites.filter((s) => s !== site);
    await saveSettings();
    renderLists();
  }, { pinned: 'localhost · 127.0.0.1' });
}

// Forget a site entirely: its recorded time goes, and it joins the ignored
// list so nothing is written for it again.
async function untrackSite(site) {
  const data = await chrome.storage.local.get(['usage', 'promptState', 'sessions']);
  const usage = data.usage || {};
  for (const day of Object.keys(usage)) {
    delete usage[day][site];
    if (!Object.keys(usage[day]).length) delete usage[day];
  }
  const promptState = data.promptState || {};
  delete promptState[site];
  const sessions = data.sessions || {};
  delete sessions[site];

  settings.reminderSites = settings.reminderSites.filter((s) => s !== site);
  if (!isLocalHost(site) && !settings.ignoredSites.includes(site)) {
    settings.ignoredSites.push(site);
  }
  await chrome.storage.local.set({ usage, promptState, sessions, settings });
}

async function renderUsage() {
  const data = await chrome.storage.local.get(['usage']);
  const today = (data.usage || {})[dayKey()] || {};
  const totalSecs = Object.values(today).reduce((a, b) => a + (Number(b) || 0), 0);
  $('usage-total').textContent = (totalSecs / 3600).toFixed(1) + ' hrs';
  const entries = Object.entries(today).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const ul = $('usage-list');
  ul.innerHTML = '';
  if (!entries.length) {
    ul.appendChild(emptyItem('Nothing tracked yet today.'));
    return;
  }
  const limit = Math.max(1, Number(settings.thresholdMinutes) || 1);
  for (const [site, seconds] of entries) {
    const mins = Math.round(seconds / 60);
    const li = document.createElement('li');
    const s = document.createElement('span');
    s.className = 'site';
    s.textContent = site;
    const m = document.createElement('span');
    m.className = 'mins' + (mins >= limit ? ' over' : '');
    m.textContent = mins + ' min';
    li.appendChild(s);
    li.appendChild(m);
    li.appendChild(untrackButton(site));
    ul.appendChild(li);
  }
}

// Deleting recorded time cannot be undone, so the button asks first.
function untrackButton(site) {
  const btn = document.createElement('button');
  btn.className = 'remove';
  btn.textContent = 'Untrack';
  btn.title = 'Forget ' + site + ' — delete its recorded time and ignore it from now on';
  let armed = null;
  btn.addEventListener('click', async () => {
    if (!armed) {
      btn.textContent = 'Sure?';
      btn.classList.add('armed');
      armedUntracks += 1;
      armed = setTimeout(() => {
        armed = null;
        armedUntracks -= 1;
        btn.textContent = 'Untrack';
        btn.classList.remove('armed');
      }, 4000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    armedUntracks -= 1;
    btn.disabled = true;
    await untrackSite(site);
    renderUsage();
    renderLists();
    renderCurrentTab();
  });
  return btn;
}

async function activeTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch (e) { return null; }
}

async function renderCurrentTab() {
  const status = $('current-status');
  const summon = $('summon');
  const tab = await activeTab();
  if (!tab || !/^https?:/i.test(tab.url || '')) {
    status.textContent = 'Jesus only walks http(s) websites — open one to see his status.';
    summon.disabled = true;
    return;
  }
  let resp = null;
  try { resp = await chrome.tabs.sendMessage(tab.id, { type: 'jesusfy-status' }); } catch (e) {}
  if (!resp) {
    let host = '';
    try { host = new URL(tab.url).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) {}
    if (host && isLocalHost(host)) {
      status.textContent = host + ' — your own machine. Jesus always leaves it alone: ' +
        'no timer, no tracking, no scrolls.';
      summon.disabled = true;
      return;
    }
    status.textContent = 'Jesusfy is not running in this tab yet. Refresh the page ' +
      '(needed once after the extension is installed or reloaded).';
    summon.disabled = true;
    return;
  }
  summon.disabled = !!(resp.blocked || !resp.enabled || resp.ignored);

  const data = await chrome.storage.local.get(['usage', 'promptState']);
  const secs = ((data.usage || {})[dayKey()] || {})[resp.host] || 0;
  const st = ((data.promptState || {})[resp.host]) || {};
  const limit = Math.max(1, Number(settings.thresholdMinutes) || 1);
  const answerText = {
    'no': 'not an issue', 'no-reminders': 'no reminders', 'reminders': 'yes, remind me'
  }[st.answer] || st.answer;

  if (resp.alwaysIgnored) {
    status.textContent = resp.host + ' — your own machine. Jesus always leaves it alone: ' +
      'no timer, no tracking, no scrolls.';
    return;
  }

  const passes = Number(st.bypassCount) || 0;
  const passText = passes
    ? ' You have walked past his scroll here ' + passes + (passes === 1 ? ' time.' : ' times.')
    : '';

  let state;
  if (resp.blocked) state = 'Blocked by the shield.';
  else if (!resp.enabled) state = 'The companion is disabled in settings below.';
  else if (resp.ignored) state = 'On the ignored list — he leaves this site alone.';
  else if (resp.reminder) state = 'A reminder site — Jesus lives here and shares scripture.';
  else if (st.lastAnsweredDate === dayKey()) {
    state = 'You already answered him here today (“' + answerText + '”) — he asks once a day. ' +
      'Use the button above to call him back.';
  } else if (secs >= limit * 60) {
    state = 'Over the limit — he should be asking right now. If he is not, refresh the page.';
  } else {
    state = Math.max(1, Math.ceil((limit * 60 - secs) / 60)) + ' more min of browsing before he appears.';
  }
  status.textContent = resp.host + ' — ' + Math.round(secs / 60) + ' min today (limit ' +
    limit + ' min). ' + state + passText;
}

async function checkIncognito() {
  try {
    const allowed = await chrome.extension.isAllowedIncognitoAccess();
    $('incognito-note').hidden = allowed;
  } catch (e) { /* keep the notice hidden if the check is unavailable */ }
}

async function renderPrayers() {
  const data = await chrome.storage.local.get(['prayers']);
  const prayers = (data.prayers || []).slice(-20).reverse();
  const ul = $('prayer-list');
  ul.innerHTML = '';
  if (!prayers.length) {
    ul.appendChild(emptyItem('The journal is empty.'));
    return;
  }
  for (const p of prayers) {
    const li = document.createElement('li');
    const meta = document.createElement('span');
    meta.className = 'prayer-meta';
    const when = new Date(p.when);
    meta.textContent = (isNaN(when) ? '' : when.toLocaleString() + ' — ') + (p.site || '');
    const text = document.createElement('span');
    text.className = 'prayer-text';
    text.textContent = p.text;
    li.appendChild(meta);
    li.appendChild(text);
    ul.appendChild(li);
  }
}

function bindSettingsInputs() {
  $('enabled').checked = settings.enabled;
  $('threshold').value = settings.thresholdMinutes;
  $('interval').value = settings.scriptureIntervalMinutes;
  $('overlayFrequency').value = settings.overlayFrequency;
  $('overlayRepeat').value = Number.isFinite(Number(settings.overlayRepeatMinutes))
    ? Number(settings.overlayRepeatMinutes) : 10;
  $('blockAdult').checked = settings.blockAdult;
  $('showTimer').checked = settings.showTimer !== false;
  $('sounds').checked = settings.sounds !== false;
  $('jesusSize').value = settings.jesusSize || 'medium';
  $('timerPosition').value = settings.timerPosition || 'bottom-left';

  $('enabled').addEventListener('change', async (e) => {
    settings.enabled = e.target.checked;
    await saveSettings();
  });
  $('threshold').addEventListener('change', async (e) => {
    const v = Math.min(600, Math.max(1, Number(e.target.value) || 1));
    e.target.value = v;
    settings.thresholdMinutes = v;
    await saveSettings();
    renderUsage();
  });
  $('interval').addEventListener('change', async (e) => {
    const v = Math.min(120, Math.max(1, Number(e.target.value) || 2));
    e.target.value = v;
    settings.scriptureIntervalMinutes = v;
    await saveSettings();
  });
  $('overlayFrequency').addEventListener('change', async (e) => {
    settings.overlayFrequency = e.target.value;
    await saveSettings();
  });
  $('overlayRepeat').addEventListener('change', async (e) => {
    const v = Math.min(240, Math.max(0, Number(e.target.value) || 0));
    e.target.value = v;
    settings.overlayRepeatMinutes = v;
    await saveSettings();
  });
  $('blockAdult').addEventListener('change', async (e) => {
    settings.blockAdult = e.target.checked;
    await saveSettings();
  });
  $('showTimer').addEventListener('change', async (e) => {
    settings.showTimer = e.target.checked;
    await saveSettings();
  });
  $('sounds').addEventListener('change', async (e) => {
    settings.sounds = e.target.checked;
    await saveSettings();
  });
  $('jesusSize').addEventListener('change', async (e) => {
    settings.jesusSize = e.target.value;
    await saveSettings();
  });
  $('timerPosition').addEventListener('change', async (e) => {
    settings.timerPosition = e.target.value;
    await saveSettings();
  });
}

function bindAdders() {
  const add = (inputId, listKey) => async () => {
    const host = normalizeHost($(inputId).value);
    if (!host) {
      // Needs a real domain like example.com — flash the field red.
      $(inputId).style.borderColor = '#9c3c34';
      setTimeout(() => { $(inputId).style.borderColor = ''; }, 1200);
      return;
    }
    if (!settings[listKey].includes(host)) settings[listKey].push(host);
    $(inputId).value = '';
    await saveSettings();
    renderLists();
  };
  $('blocked-add').addEventListener('click', add('blocked-input', 'customBlocked'));
  $('ignored-add').addEventListener('click', add('ignored-input', 'ignoredSites'));
  $('blocked-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('blocked-add').click();
  });
  $('ignored-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('ignored-add').click();
  });
}

function bindActions() {
  $('reset-position').addEventListener('click', async (e) => {
    await chrome.storage.local.remove('jesusPos');
    const btn = e.target;
    btn.textContent = 'He is back in his corner ✝';
    setTimeout(() => { btn.textContent = 'Send Jesus back to his corner'; }, 2000);
  });
  $('prayers-clear').addEventListener('click', async () => {
    await chrome.storage.local.set({ prayers: [] });
    renderPrayers();
  });
  $('incognito-open').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
  });
  $('summon').addEventListener('click', async () => {
    const tab = await activeTab();
    if (!tab) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'jesusfy-summon' });
      window.close();
    } catch (e) {
      $('current-status').textContent =
        'Jesusfy is not running in this tab yet. Refresh the page first.';
    }
  });
}

async function main() {
  const data = await chrome.storage.local.get(['settings']);
  settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
  bindSettingsInputs();
  bindAdders();
  bindActions();
  renderLists();
  checkIncognito();
  await renderCurrentTab();
  await renderUsage();
  await renderPrayers();
  // Keep the live panels fresh while the popup stays open.
  setInterval(() => {
    if (armedUntracks) return; // don't redraw a pending "Sure?"
    renderUsage();
    renderCurrentTab();
  }, 5000);
}

main();

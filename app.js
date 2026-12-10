// Exam Week Planner — Full-Stack Frontend Client connected to /api/* (Node.js + SQLite)

const $ = (s, root = document) => root.querySelector(s);
const E = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = n => String(n).padStart(2, '0');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function toLocalDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function isValidDateStr(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
function parseLocalDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}
function addDays(dateStr, delta) {
  const dt = parseLocalDate(dateStr);
  dt.setDate(dt.getDate() + delta);
  return toLocalDateStr(dt);
}
function diffDays(a, b) {
  return Math.round((parseLocalDate(a).getTime() - parseLocalDate(b).getTime()) / 86400000);
}
function formatDateNice(dateStr) {
  if (!isValidDateStr(dateStr)) return '';
  const dt = parseLocalDate(dateStr);
  const today = toLocalDateStr();
  const base = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const d = diffDays(dateStr, today);
  if (d === 0) return `${base} (Today)`;
  if (d === 1) return `${base} (Tomorrow)`;
  if (d === -1) return `${base} (Yesterday)`;
  return base;
}
function weekdayIdx(dateStr) {
  return parseLocalDate(dateStr).getDay();
}
function isValidTimeStr(s) {
  if (typeof s !== 'string' || !/^\d{2}:\d{2}$/.test(s)) return false;
  const [h, m] = s.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}
const p = s => {
  if (!isValidTimeStr(s)) return 0;
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};
const f = m => {
  const n = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(n / 60))}:${pad2(n % 60)}`;
};
const nowM = () => {
  const d = new Date();
  return Math.round((d.getHours() * 60 + d.getMinutes()) / 5) * 5;
};
function eventTimestampMs(dateStr, minOfDay) {
  const dt = parseLocalDate(dateStr);
  dt.setMinutes(minOfDay, 0, 0);
  return dt.getTime();
}
function fmtMins(m) {
  const r = Math.max(0, Math.round(m));
  if (r < 60) return `${r}m`;
  const h = Math.floor(r / 60), mm = r % 60;
  return mm ? `${h}h ${mm}m` : `${h}h`;
}

// ---------- UI + Backend Sync State ----------
let S = null;
let UI = {
  view: 'welcome',
  planMode: 'daily',
  selectedDate: toLocalDateStr(),
  taskFilter: 'all',
  editingTaskId: null,
  editingExamId: null,
  err: '',
  loading: true,
  syncStatus: 'Connecting…',
  syncOk: true
};

const PALETTES = [
  { id: 'indigo', name: 'Nordic Indigo', dot: '#3b4cca', desc: 'Crisp default studio theme' },
  { id: 'sage', name: 'Forest Sage', dot: '#246352', desc: 'Calm academic green' },
  { id: 'ocean', name: 'Ocean Focus', dot: '#0d6a87', desc: 'Deep coastal teal' },
  { id: 'sunset', name: 'Warm Sunset', dot: '#b84928', desc: 'Cozy terracotta clay' },
  { id: 'berry', name: 'Midnight Berry', dot: '#7c3a85', desc: 'Rich plum & rose' }
];

function applyTheme() {
  if (!S) return;
  const root = document.documentElement;
  if (S.theme === 'light' || S.theme === 'dark') root.setAttribute('data-theme', S.theme);
  else root.removeAttribute('data-theme');
  if (S.palette && S.palette !== 'indigo') root.setAttribute('data-palette', S.palette);
  else root.removeAttribute('data-palette');
  if (S.density === 'compact') root.setAttribute('data-density', 'compact');
  else root.removeAttribute('data-density');
  if (S.largeText) root.setAttribute('data-text', 'large');
  else root.removeAttribute('data-text');
}

async function api(method, url, body) {
  UI.syncStatus = 'Saving…';
  updateSyncPill();
  try {
    const opts = { method, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      UI.syncStatus = 'Validation error';
      UI.syncOk = false;
      updateSyncPill();
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    UI.syncStatus = 'Synced · SQLite';
    UI.syncOk = true;
    updateSyncPill();
    return data;
  } catch (err) {
    if (err.name === 'TypeError') {
      UI.syncStatus = 'Backend offline';
      UI.syncOk = false;
      updateSyncPill();
    }
    throw err;
  }
}

function updateSyncPill() {
  const el = $('#sync-pill');
  if (!el) return;
  el.textContent = (UI.syncOk ? '● ' : '⚠ ') + UI.syncStatus;
  el.className = `sync-pill ${UI.syncOk ? '' : 'err'}`;
}

async function bootstrap() {
  try {
    S = await api('GET', '/api/state');
    UI.syncStatus = 'Synced · SQLite';
    UI.syncOk = true;
    UI.loading = false;
    UI.view = S.items.length ? 'plan' : (S.tasks.length || S.exams.length ? 'tasks' : 'welcome');
    applyTheme();
    render();
    startReminderLoop();
  } catch (err) {
    UI.loading = false;
    UI.err = 'Could not reach the backend server. Make sure `npm start` is running.';
    renderErrorScreen();
  }
}

function renderErrorScreen() {
  $('#topbar').innerHTML = `<div class="topbar-in"><div class="brand"><div class="brand-mark">E</div><div><div class="brand-title">Exam Week Planner</div><div class="brand-sub">Backend connection issue</div></div></div></div>`;
  $('#app').innerHTML = `<div class="card danger"><h2>Server not reachable</h2><p>${E(UI.err)}</p><button class="pri" data-action="retry-boot">Retry connection</button></div>`;
}

// ---------- Toast & Celebration ----------
let toastTimer = null;
function toast(msg) {
  const el = $('#t');
  if (!el) return;
  el.textContent = msg;
  el.className = 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 2800);
}

function celebrate(msg) {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    toast(msg);
    return;
  }
  const b = document.createElement('div');
  b.className = 'burst';
  b.textContent = msg;
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 1600);
}

// ---------- Modal Helpers ----------
let modalCleanup = null;
function openModal(title, bodyHtml, onClose) {
  const m = $('#m');
  m.innerHTML = `<div class="modal-card"><div class="flex-between"><h2 id="modal-title" style="margin:0">${E(title)}</h2><button class="s ghost" data-action="close-modal" aria-label="Close dialog">✕</button></div><div style="margin-top:10px">${bodyHtml}</div></div>`;
  m.classList.add('open');
  modalCleanup = onClose || null;
  const focusable = m.querySelector('button,input,select');
  if (focusable) focusable.focus();
}
function closeModal() {
  const m = $('#m');
  m.classList.remove('open');
  m.innerHTML = '';
  if (modalCleanup) { modalCleanup(); modalCleanup = null; }
}
function confirmAction(title, message, confirmLabel, onConfirm) {
  openModal(title, `
    <p>${E(message)}</p>
    <div class="flex-row" style="justify-content:flex-end;margin-top:14px">
      <button data-action="close-modal">Cancel</button>
      <button class="dng" id="confirm-yes">${E(confirmLabel || 'Confirm')}</button>
    </div>
  `);
  $('#confirm-yes').onclick = () => { closeModal(); onConfirm(); };
}

// ---------- Priority, Schedule & Progress Helpers ----------
function sleepM() {
  let s = p(S.settings.sleep);
  const st = p(S.settings.start);
  return s <= st ? s + 1440 : s;
}
function blockDoneMins(taskId) {
  return S.items.filter(i => i.type === 'study' && i.tid === taskId && i.st === 'done').reduce((s, i) => s + i.dur, 0);
}
function completedMinsForTask(task) {
  const byBlocks = blockDoneMins(task.id);
  return task.done ? Math.max(task.mins, byBlocks) : Math.min(task.mins, byBlocks);
}
function rem(task) {
  if (task.done) return 0;
  return Math.max(0, task.mins - blockDoneMins(task.id));
}
function isTaskFinished(task) {
  return !!task.done || rem(task) <= 0;
}
function effectiveDeadlineForTask(task) {
  const today = toLocalDateStr();
  let best = null;
  if (isValidDateStr(task.deadlineDate)) {
    best = { date: task.deadlineDate, time: task.deadlineTime || '23:59', source: task.kind === 'assignment' ? 'Due' : 'Deadline' };
  }
  const subj = (task.subject || '').trim().toLowerCase();
  if (subj) {
    const matching = S.exams.filter(ex => ex.subject.trim().toLowerCase() === subj).sort((a, b) => a.date.localeCompare(b.date));
    const up = matching.find(ex => ex.date >= today) || matching[matching.length - 1];
    if (up && (!best || up.date < best.date)) best = { date: up.date, time: up.time || '09:00', source: 'Exam' };
  }
  return best;
}
function computePriority(task) {
  const today = toLocalDateStr();
  const dl = effectiveDeadlineForTask(task);
  let score = 0;
  const reasons = [];

  if (task.manualPriority === 'pin') { score += 10000; reasons.push('Pinned first (manual)'); }
  else if (task.manualPriority === 'boost') { score += 260; reasons.push('Boosted manually'); }
  else if (task.manualPriority === 'lower') { score -= 220; reasons.push('Lowered manually'); }

  if (dl) {
    const days = diffDays(dl.date, today);
    const dlMs = eventTimestampMs(dl.date, p(dl.time));
    const isPastTimeToday = days === 0 && dl.time && Date.now() > dlMs;
    if (days < 0 || isPastTimeToday) {
      score += 1200;
      reasons.unshift(days < 0 ? `Overdue (${formatDateNice(dl.date).replace(/ \(.*\)/, '')})` : `Overdue today (${dl.time})`);
    } else if (days === 0) { score += 920; reasons.unshift(`${dl.source} today`); }
    else if (days === 1) { score += 680; reasons.unshift(`${dl.source} tomorrow`); }
    else if (days <= 3) { score += 440; reasons.unshift(`${dl.source} in ${days} days`); }
    else if (days <= 7) { score += 220; reasons.unshift(`${dl.source} in ${days} days`); }
    else { score += 60; reasons.unshift(`${dl.source} ${formatDateNice(dl.date)}`); }
  }
  if (task.importance === 'high') { score += 180; if (!reasons.length || reasons.length < 2) reasons.push('High importance'); }
  else if (task.importance === 'medium') score += 80;
  else score += 10;

  if (task.difficulty === 'hard') { score += 95; reasons.push('Hard topic'); }
  else if (task.difficulty === 'medium') score += 40;

  let tier = 'low', tierLabel = 'Low';
  if (score >= 850 || task.manualPriority === 'pin') { tier = 'urgent'; tierLabel = 'Urgent'; }
  else if (score >= 420) { tier = 'high'; tierLabel = 'High'; }
  else if (score >= 160) { tier = 'med'; tierLabel = 'Medium'; }
  return { score, tier, tierLabel, reason: reasons.slice(0, 2).join(' · ') || 'Standard priority', deadline: dl };
}
function getAllSubjects() {
  const set = new Set();
  S.exams.forEach(e => { if (e.subject) set.add(e.subject.trim()); });
  S.tasks.forEach(t => { if (t.subject) set.add(t.subject.trim()); });
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}
function getUnavailableForDate(dateStr) {
  const wd = weekdayIdx(dateStr);
  const st = p(S.settings.start);
  return (S.settings.unavailable || [])
    .filter(u => !u.days || !u.days.length || u.days.includes(wd))
    .map(u => {
      let a = p(u.start), b = p(u.end);
      if (b <= a) b += 1440;
      if (a < st && b < st && sleepM() > 1440) { a += 1440; b += 1440; }
      return { id: u.id, label: u.label, start: a, end: b };
    });
}

// ---------- Interactive Theme Studio ----------
function openThemeStudio() {
  const modes = [['auto', 'Auto (System)'], ['light', 'Light'], ['dark', 'Dark']];
  openModal('Interactive Theme Studio', `
    <p class="mu">Customize your planner's mood and readability — saved directly to the backend database.</p>
    <div style="margin:10px 0">
      <div style="font-weight:650;font-size:13.5px;margin-bottom:6px">Color mode</div>
      <div class="seg" role="group" aria-label="Color mode">
        ${modes.map(([id, lbl]) => `<button class="${S.theme === id ? 'on' : ''}" data-action="set-theme" data-val="${id}">${lbl}</button>`).join('')}
      </div>
    </div>
    <div style="margin:12px 0">
      <div style="font-weight:650;font-size:13.5px;margin-bottom:4px">Accent mood</div>
      <div class="swatch-grid">
        ${PALETTES.map(pl => `
          <button class="swatch ${S.palette === pl.id ? 'on' : ''}" data-action="set-palette" data-val="${pl.id}">
            <span class="swatch-dot" style="background:${pl.dot}"></span>
            <span>${E(pl.name)}<br><span class="mu" style="font-size:11.5px;font-weight:400">${E(pl.desc)}</span></span>
          </button>
        `).join('')}
      </div>
    </div>
    <div class="g2" style="margin-top:10px">
      <div>
        <div style="font-weight:650;font-size:13.5px;margin-bottom:6px">Card spacing</div>
        <div class="seg" role="group" aria-label="Card spacing">
          <button class="${S.density === 'cozy' ? 'on' : ''}" data-action="set-density" data-val="cozy">Cozy</button>
          <button class="${S.density === 'compact' ? 'on' : ''}" data-action="set-density" data-val="compact">Compact</button>
        </div>
      </div>
      <div>
        <div style="font-weight:650;font-size:13.5px;margin-bottom:6px">Text size</div>
        <div class="seg" role="group" aria-label="Text size">
          <button class="${!S.largeText ? 'on' : ''}" data-action="set-text-size" data-val="0">Standard</button>
          <button class="${S.largeText ? 'on' : ''}" data-action="set-text-size" data-val="1">Large</button>
        </div>
      </div>
    </div>
    <div class="flex-row" style="justify-content:flex-end;margin-top:14px">
      <button class="pri" data-action="close-modal">Done</button>
    </div>
  `);
}

// ---------- Reminders & Alarms ----------
let reminderTimer = null;
let audioCtx = null;
let activeAlerts = [];

const hasNotificationAPI = () => typeof window !== 'undefined' && 'Notification' in window;
const notifPermission = () => {
  if (!hasNotificationAPI()) return 'unsupported';
  try { return Notification.permission; } catch { return 'unsupported'; }
};
function unlockAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch {}
}
function playChime() {
  if (!S?.reminders?.sound || S.reminders.muted) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') return;
    const now = audioCtx.currentTime;
    [523.25, 659.25].forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.14);
      gain.gain.setValueAtTime(0.001, now + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.08, now + i * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.36);
    });
  } catch {}
}

function collectUpcomingReminderCandidates() {
  if (!S) return [];
  const today = toLocalDateStr();
  const tomorrow = addDays(today, 1);
  const cands = [];
  const lt = S.reminders.leadTimes;
  const types = S.reminders.types;

  S.items.filter(i => (i.date === today || i.date === tomorrow) && i.st === 'todo').forEach(item => {
    if (!['study', 'meal', 'break'].includes(item.type) || !types[item.type]) return;
    const lead = lt[item.type] ?? 0;
    const eventMs = eventTimestampMs(item.date, item.t);
    const triggerMs = eventMs - lead * 60000;
    const key = `item:${item.id}:${item.date}:${item.t}:${lead}`;
    const typeLabel = item.type === 'study' ? 'Study block' : item.type === 'meal' ? 'Meal' : 'Break';
    cands.push({
      key, kind: item.type, itemId: item.id,
      title: lead > 0 ? `${typeLabel} in ${lead} min: ${item.label}` : `${typeLabel} now: ${item.label}`,
      body: item.subject ? `${item.subject} · ${f(item.t)}${item.dur ? ` (${item.dur}m)` : ''}` : `${f(item.t)}${item.dur ? ` (${item.dur}m)` : ''}`,
      eventMs, triggerMs
    });
  });

  if (types.deadline) {
    const lead = lt.deadline ?? 60;
    S.tasks.filter(t => !isTaskFinished(t) && isValidDateStr(t.deadlineDate)).forEach(t => {
      const eventMs = eventTimestampMs(t.deadlineDate, p(t.deadlineTime || '23:59'));
      const triggerMs = eventMs - lead * 60000;
      const key = `taskdl:${t.id}:${t.deadlineDate}:${t.deadlineTime || '23:59'}:${lead}`;
      cands.push({
        key, kind: 'deadline',
        title: `Deadline upcoming: ${t.title}`,
        body: `${t.subject} · Due ${formatDateNice(t.deadlineDate)} ${t.deadlineTime || '23:59'}`,
        eventMs, triggerMs
      });
    });
    S.exams.forEach(ex => {
      const eventMs = eventTimestampMs(ex.date, p(ex.time || '09:00'));
      const triggerMs = eventMs - lead * 60000;
      const key = `exam:${ex.id}:${ex.date}:${ex.time || '09:00'}:${lead}`;
      cands.push({
        key, kind: 'deadline',
        title: `Exam reminder: ${ex.subject}`,
        body: `${formatDateNice(ex.date)} at ${ex.time || '09:00'}`,
        eventMs, triggerMs
      });
    });
  }
  return cands;
}

async function checkReminders() {
  if (!S || !S.reminders.enabled) { activeAlerts = []; renderAlerts(); return; }
  const now = Date.now();
  const cands = collectUpcomingReminderCandidates();
  const newlyFired = {};

  for (const c of cands) {
    if (S.reminders.dismissed[c.key]) continue;
    const snoozeUntil = S.reminders.snoozed[c.key];
    const effectiveTrigger = snoozeUntil || c.triggerMs;
    const windowEnd = Math.max(c.eventMs + 10 * 60000, effectiveTrigger + 10 * 60000);

    if (now >= effectiveTrigger && now <= windowEnd) {
      if (!S.reminders.fired[c.key]) {
        S.reminders.fired[c.key] = now;
        delete S.reminders.snoozed[c.key];
        newlyFired[c.key] = now;
        if (notifPermission() === 'granted') {
          try { new Notification(c.title, { body: c.body, tag: c.key }); } catch {}
        }
        playChime();
      }
      if (!activeAlerts.some(a => a.key === c.key)) activeAlerts.push(c);
    }
  }
  if (Object.keys(newlyFired).length) {
    try { S = await api('PUT', '/api/reminders', { fired: newlyFired }); } catch {}
  }
  renderAlerts();
}

function startReminderLoop() {
  clearInterval(reminderTimer);
  if (S?.reminders?.enabled) {
    checkReminders();
    reminderTimer = setInterval(checkReminders, 15000);
  } else {
    activeAlerts = [];
    renderAlerts();
  }
}

function renderAlerts() {
  const el = $('#alert-banner');
  if (!el) return;
  if (!activeAlerts.length) { el.innerHTML = ''; return; }
  el.innerHTML = activeAlerts.map(a => `
    <div class="alert-card" role="alert">
      <div>
        <div><span class="tag high">Reminder</span> <strong>${E(a.title)}</strong></div>
        <div class="mu" style="margin-top:2px">${E(a.body)}</div>
      </div>
      <div class="flex-row">
        ${a.itemId ? `<button class="s pri" data-action="alert-done" data-key="${E(a.key)}" data-id="${a.itemId}">Mark done</button>` : ''}
        <button class="s" data-action="alert-snooze" data-key="${E(a.key)}">Snooze 10m</button>
        ${S.reminders.sound && !S.reminders.muted ? `<button class="s" data-action="alert-mute">Mute sound</button>` : ''}
        <button class="s ghost" data-action="alert-dismiss" data-key="${E(a.key)}">Dismiss</button>
      </div>
    </div>
  `).join('');
}

// ---------- Interactive Guided Tour ----------
let tourState = { active: false, step: 0 };
const TOUR_STEPS = [
  {
    view: 'welcome',
    target: '[data-tour="welcome-hero"]',
    title: 'Welcome to your full-stack Exam Week Planner',
    body: 'Everything you enter here is saved directly to the Node.js + SQLite backend. Let’s walk through the 4 simple steps to plan your week.',
    extra: () => !S.tasks.length && !S.exams.length
      ? `<button class="s" data-action="tour-load-sample">Load sample exam week</button>`
      : ''
  },
  {
    view: 'setup',
    target: '[data-tour="setup-hours"]',
    title: 'Step 1: Set your study window & meals',
    body: 'Tell the planner when you wake up/start studying, when you sleep, and your meal times. You can also block off classes or jobs below.'
  },
  {
    view: 'tasks',
    target: '[data-tour="task-form"]',
    title: 'Step 2: Add exams, topics & assignments',
    body: 'Add upcoming exams on the left and study tasks on the right. As you type, the live Priority Preview shows why urgent or hard work moves to the top.'
  },
  {
    view: 'plan',
    target: '[data-tour="plan-controls"]',
    title: 'Step 3: Daily & 7-day timetable + Focus timer',
    body: 'Switch between Daily and 7-day Week views, move blocks across days, or start a Focus Timer on any study block. Completed work is always saved.'
  },
  {
    view: 'setup',
    target: '[data-tour="setup-reminders"]',
    title: 'Step 4: Optional while-open reminders',
    body: 'Turn reminders on to get alerts before study blocks, deadlines, meals, or breaks. Note: browser alerts only fire while this tab remains open.'
  },
  {
    view: 'progress',
    target: '[data-tour="progress-summary"]',
    title: 'Step 5: Track progress & switch themes',
    body: 'Monitor daily & weekly completion, per-subject bars, and milestones. Open 🎨 Theme anytime in the top bar to switch palettes, dark mode, or text size.'
  }
];

function clearTourHighlight() {
  document.querySelectorAll('.tour-highlight').forEach(el => el.classList.remove('tour-highlight'));
}
function renderTour() {
  clearTourHighlight();
  const box = $('#tour-box');
  if (!box) return;
  if (!tourState.active) { box.innerHTML = ''; return; }
  const stepIdx = clamp(tourState.step, 0, TOUR_STEPS.length - 1);
  const st = TOUR_STEPS[stepIdx];
  const targetEl = st.target ? $(st.target) : null;
  if (targetEl) {
    targetEl.classList.add('tour-highlight');
    try {
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (targetEl.scrollIntoView) targetEl.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    } catch {}
  }
  const dots = TOUR_STEPS.map((_, i) => `<span class="tour-dot ${i === stepIdx ? 'on' : ''}"></span>`).join('');
  box.innerHTML = `
    <div class="tour-dock" role="region" aria-label="Interactive tour step ${stepIdx + 1} of ${TOUR_STEPS.length}">
      <div class="flex-between">
        <span class="tag ac">Guided Tour · ${stepIdx + 1} / ${TOUR_STEPS.length}</span>
        <div class="tour-dots" aria-hidden="true">${dots}</div>
        <button class="xs ghost" data-action="tour-close">Skip</button>
      </div>
      <h3 style="margin:8px 0 4px">${E(st.title)}</h3>
      <p class="mu" style="margin:0 0 10px">${E(st.body)}</p>
      <div class="flex-between">
        <div class="flex-row">${st.extra ? st.extra() : `<button class="xs" data-action="open-theme-studio">🎨 Try Theme Studio</button>`}</div>
        <div class="flex-row">
          ${stepIdx > 0 ? `<button class="s" data-action="tour-prev">← Back</button>` : ''}
          ${stepIdx < TOUR_STEPS.length - 1
            ? `<button class="s pri" data-action="tour-next">Next →</button>`
            : `<button class="s pri" data-action="tour-close">Finish ✓</button>`}
        </div>
      </div>
    </div>
  `;
}
function goTourStep(idx) {
  tourState.active = true;
  tourState.step = clamp(idx, 0, TOUR_STEPS.length - 1);
  UI.view = TOUR_STEPS[tourState.step].view;
  UI.err = '';
  render();
}
async function closeTour() {
  tourState.active = false;
  clearTourHighlight();
  const box = $('#tour-box');
  if (box) box.innerHTML = '';
  try { S = await api('PATCH', '/api/profile', { tourSeen: true }); } catch {}
}

function renderQuickChecklist() {
  const hasHours = !!S.settings.start && !!S.settings.sleep;
  const hasExam = S.exams.length > 0;
  const hasTask = S.tasks.length > 0;
  const hasPlan = S.items.length > 0;
  if (hasExam && hasTask && hasPlan) return '';
  return `
    <div class="checklist-bar" aria-label="Quick start checklist">
      <strong style="font-size:13px">How to start:</strong>
      <button class="step-pill ${hasHours ? 'done' : ''}" data-action="go" data-view="setup">${hasHours ? '✓' : '1.'} Hours</button>
      <button class="step-pill ${hasExam ? 'done' : ''}" data-action="go" data-view="tasks">${hasExam ? '✓' : '2.'} Exams</button>
      <button class="step-pill ${hasTask ? 'done' : ''}" data-action="go" data-view="tasks">${hasTask ? '✓' : '3.'} Tasks</button>
      <button class="step-pill ${hasPlan ? 'done' : ''}" data-action="${hasTask ? 'build-plan' : 'go'}" data-view="plan">${hasPlan ? '✓' : '4.'} Generate plan</button>
    </div>
  `;
}

// ---------- Views ----------
function renderHeader() {
  const today = toLocalDateStr();
  const hasAnySetup = S.exams.length > 0 || S.tasks.length > 0 || S.items.length > 0;
  const remIcon = S.reminders.enabled ? '🔔 Reminders on' : '🔕 Reminders off';
  const curPal = PALETTES.find(x => x.id === S.palette) || PALETTES[0];

  const navItems = hasAnySetup
    ? [['plan', 'Schedule'], ['tasks', 'Tasks & Exams'], ['progress', 'Progress'], ['setup', 'Settings'], ['wrap', 'End of Day']]
    : [['welcome', 'Welcome'], ['setup', '1. Hours'], ['tasks', '2. Tasks & Exams']];

  $('#topbar').innerHTML = `
    <div class="topbar-in">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">E</div>
        <div>
          <div class="brand-title">Exam Week Planner</div>
          <div class="brand-sub">
            <span>${E(formatDateNice(today))}</span>
            <span>· ${S.exams.length} exam${S.exams.length === 1 ? '' : 's'}</span>
            <span>· ${S.tasks.filter(t => !isTaskFinished(t)).length} active</span>
            <span id="sync-pill" class="sync-pill ${UI.syncOk ? '' : 'err'}">${(UI.syncOk ? '● ' : '⚠ ') + E(UI.syncStatus)}</span>
          </div>
        </div>
      </div>
      <div class="top-actions">
        <button class="s" data-action="start-tour">? Tour</button>
        <button class="s" data-action="go" data-view="setup">${remIcon}</button>
        <button class="s" data-action="open-theme-studio">🎨 ${E(curPal.name)}</button>
      </div>
    </div>
    <nav aria-label="Primary navigation">
      ${navItems.map(([id, label]) => `<button class="${UI.view === id ? 'on' : ''}" data-action="go" data-view="${id}" ${UI.view === id ? 'aria-current="page"' : ''}>${label}</button>`).join('')}
    </nav>
  `;
}

function viewWelcome() {
  const hasPlan = S.items.length > 0 || S.tasks.length > 0 || S.exams.length > 0;
  return `
    <section class="hero" data-tour="welcome-hero">
      <span class="tag ac">Full-Stack Planner · Connected to SQLite Backend</span>
      <h1>Plan exam week clearly, step by step</h1>
      <p class="lead">Tell the planner your study hours, exams, and assignments. The backend builds a balanced daily &amp; 7-day timetable around your meals, classes, breaks, and sleep.</p>
      <div class="flex-row" style="margin-top:14px">
        ${hasPlan
          ? `<button class="pri" data-action="go" data-view="plan">Open my schedule</button>
             <button data-action="start-tour">Take 1-min tour</button>
             <button data-action="open-theme-studio">🎨 Customize theme</button>`
          : `<button class="pri" data-action="go" data-view="setup">Get started (Step 1)</button>
             <button data-action="start-tour">Take interactive tour</button>
             <button data-action="load-sample">Load sample week</button>`}
      </div>
    </section>

    <div class="g3">
      <div class="card" style="cursor:pointer" data-action="go" data-view="setup">
        <span class="tag ac">Step 1</span>
        <h3 style="margin-top:6px">Availability &amp; meals →</h3>
        <p class="mu">Set your study start/sleep hours, meals, and recurring classes so study blocks never collide with them.</p>
      </div>
      <div class="card" style="cursor:pointer" data-action="go" data-view="tasks">
        <span class="tag ac">Step 2</span>
        <h3 style="margin-top:6px">Exams &amp; tasks →</h3>
        <p class="mu">Add multiple exams, topics, and assignments. Near deadlines and hard topics are ranked automatically with clear reasons.</p>
      </div>
      <div class="card" style="cursor:pointer" data-action="open-theme-studio">
        <span class="tag ac">Personalize</span>
        <h3 style="margin-top:6px">Theme Studio →</h3>
        <p class="mu">Switch between 5 color moods, Auto/Light/Dark mode, card density, and large text anytime.</p>
      </div>
    </div>

    <div class="card soft">
      <div class="mu"><strong>How data &amp; reminders work:</strong> All settings, exams, tasks, schedules, and progress are persisted on the Node.js backend in SQLite. Browser alerts only fire while this tab remains open.</div>
    </div>
  `;
}

function viewSetup() {
  const s = S.settings;
  const perm = notifPermission();
  const permNote = perm === 'granted'
    ? 'Browser permission: Granted (browser notifications + in-app banners active while tab is open).'
    : perm === 'denied'
    ? 'Browser permission: Blocked/Denied. In-app reminder banners and optional chime still work while this tab is open.'
    : perm === 'unsupported'
    ? 'Browser Notification API is not supported here. In-app banners and optional chime still work while open.'
    : 'Browser permission: Not yet requested (asked only when you enable reminders).';
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  return `
    <h1>Settings &amp; Availability</h1>
    ${renderQuickChecklist()}
    ${UI.err ? `<div class="card danger" role="alert">${E(UI.err)}</div>` : ''}

    <div class="card" data-tour="setup-hours">
      <h2>1. Daily study hours, meals &amp; sleep</h2>
      <p class="mu">The backend scheduler reserves sleep, meals, and breaks first, then fits study blocks into your free hours.</p>
      <div class="g2">
        <label>Start studying at<input id="set-start" type="time" value="${E(s.start)}"></label>
        <label>Planned sleep time<input id="set-sleep" type="time" value="${E(s.sleep)}"></label>
      </div>
      <div class="g3">
        <label>Breakfast<input id="set-b" type="time" value="${E(s.b)}"></label>
        <label>Lunch<input id="set-l" type="time" value="${E(s.l)}"></label>
        <label>Dinner<input id="set-d" type="time" value="${E(s.d)}"></label>
      </div>
      <div class="g3">
        <label>Max study block
          <select id="set-block">${[25,40,50,60,75].map(v => `<option value="${v}" ${s.blockMax===v?'selected':''}>${v} min</option>`).join('')}</select>
        </label>
        <label>Short break
          <select id="set-break">${[5,10,15,20].map(v => `<option value="${v}" ${s.breakMins===v?'selected':''}>${v} min</option>`).join('')}</select>
        </label>
        <label>Water reminder
          <select id="set-water">${[[60,'Every 60 min'],[90,'Every 90 min'],[120,'Every 2 hours'],[0,'Off']].map(([v,l]) => `<option value="${v}" ${s.waterInterval===v?'selected':''}>${l}</option>`).join('')}</select>
        </label>
      </div>
      <div class="flex-row" style="margin-top:10px">
        <button class="pri" data-action="save-settings">Save &amp; go to Step 2 (Tasks)</button>
        ${S.tasks.length ? `<button data-action="save-and-build">Save &amp; regenerate schedule</button>` : ''}
      </div>
    </div>

    <div class="card">
      <h2>2. Unavailable hours (classes, work, commute)</h2>
      <p class="mu">Add recurring time blocks when you cannot study.</p>
      <div class="g3">
        <label>Label<input id="un-lbl" placeholder="e.g. Morning lecture"></label>
        <label>From<input id="un-start" type="time" value="10:00"></label>
        <label>To<input id="un-end" type="time" value="12:00"></label>
      </div>
      <div class="flex-row" style="margin:6px 0 10px">
        <span class="mu" style="font-weight:600">Days:</span>
        ${dayNames.map((dn, i) => `<label class="inline-check" style="margin:0 6px 0 0"><input type="checkbox" class="un-day" value="${i}" ${i>=1&&i<=5?'checked':''}>${dn}</label>`).join('')}
      </div>
      <button data-action="add-unavail">Add unavailable block</button>
      ${s.unavailable.length ? `
        <div style="margin-top:10px">
          ${s.unavailable.map(u => `
            <div class="flex-between card soft" style="padding:9px 12px;margin:6px 0">
              <div><strong>${E(u.label)}</strong> · <span class="mu">${E(u.start)}–${E(u.end)} (${u.days.length===7?'Every day':u.days.map(i=>dayNames[i]).join(', ')})</span></div>
              <button class="xs dng" data-action="del-unavail" data-id="${u.id}">Remove</button>
            </div>
          `).join('')}
        </div>
      ` : '<p class="mu" style="margin-top:8px">No unavailable windows added yet.</p>'}
    </div>

    <div class="card" data-tour="setup-reminders">
      <h2>3. Reminders &amp; Alarms</h2>
      <p class="mu">${E(permNote)}</p>
      <div class="card warn" style="margin:8px 0">
        <strong>Browser limitation:</strong> Browser notifications and timers only fire reliably while this page stays open. They cannot alert you if the tab or browser is closed, your device is asleep, or background tabs are suspended.
      </div>
      <div class="flex-row" style="margin:10px 0">
        <button class="${S.reminders.enabled ? 'pri' : ''}" data-action="toggle-reminders" data-val="${S.reminders.enabled ? '0' : '1'}">
          ${S.reminders.enabled ? '🔔 Reminders Enabled (Click to turn off)' : '🔕 Enable Reminders'}
        </button>
        <button data-action="test-reminder">Test alert now</button>
        <label class="inline-check" style="margin-left:6px">
          <input type="checkbox" id="rem-sound" data-action="toggle-sound" ${S.reminders.sound && !S.reminders.muted ? 'checked' : ''}>
          Play chime sound (after user click)
        </label>
      </div>
      <div class="g2">
        <label class="inline-check"><input type="checkbox" id="rt-study" ${S.reminders.types.study?'checked':''}> Study block reminders</label>
        <label>Minutes before study block
          <select id="rl-study">${[0,5,10,15,30].map(v=>`<option value="${v}" ${S.reminders.leadTimes.study===v?'selected':''}>${v===0?'At start time':v+' min before'}</option>`).join('')}</select>
        </label>
        <label class="inline-check"><input type="checkbox" id="rt-deadline" ${S.reminders.types.deadline?'checked':''}> Exam &amp; assignment deadline reminders</label>
        <label>Minutes before deadline
          <select id="rl-deadline">${[15,30,60,120,1440].map(v=>`<option value="${v}" ${S.reminders.leadTimes.deadline===v?'selected':''}>${v===1440?'1 day before':v+' min before'}</option>`).join('')}</select>
        </label>
        <label class="inline-check"><input type="checkbox" id="rt-meal" ${S.reminders.types.meal?'checked':''}> Meal reminders</label>
        <label>Minutes before meal
          <select id="rl-meal">${[0,5,10,15].map(v=>`<option value="${v}" ${S.reminders.leadTimes.meal===v?'selected':''}>${v===0?'At meal time':v+' min before'}</option>`).join('')}</select>
        </label>
        <label class="inline-check"><input type="checkbox" id="rt-break" ${S.reminders.types.break?'checked':''}> Break reminders</label>
        <label>Minutes before break
          <select id="rl-break">${[0,5,10].map(v=>`<option value="${v}" ${S.reminders.leadTimes.break===v?'selected':''}>${v===0?'At break time':v+' min before'}</option>`).join('')}</select>
        </label>
      </div>
      <button class="s" style="margin-top:8px" data-action="save-reminders">Save reminder preferences</button>
    </div>

    <div class="card soft flex-between">
      <div><strong>Theme &amp; Data</strong><div class="mu">Customize colors or reset the SQLite database.</div></div>
      <div class="flex-row">
        <button class="s" data-action="open-theme-studio">🎨 Theme Studio</button>
        <button class="s" data-action="start-tour">? Replay Tour</button>
        <button class="s dng" data-action="reset-all">Reset all data</button>
      </div>
    </div>
  `;
}

function viewTasks() {
  const today = toLocalDateStr();
  const subjects = getAllSubjects();
  const datalist = `<datalist id="subj-list">${subjects.map(s => `<option value="${E(s)}">`).join('')}</datalist>`;

  const examsSorted = S.exams.slice().sort((a, b) => a.date.localeCompare(b.date));
  const editingExam = UI.editingExamId ? S.exams.find(e => e.id === UI.editingExamId) : null;

  const allPrioritized = S.tasks.map(t => ({ t, pr: computePriority(t), rem: rem(t), done: isTaskFinished(t) }))
    .sort((a, b) => Number(a.done) - Number(b.done) || b.pr.score - a.pr.score || a.t.id - b.t.id);

  const filtered = allPrioritized.filter(({ t, done }) => {
    if (UI.taskFilter === 'topic') return t.kind === 'topic' && !done;
    if (UI.taskFilter === 'assignment') return t.kind === 'assignment' && !done;
    if (UI.taskFilter === 'done') return done;
    return true;
  });

  const editingTask = UI.editingTaskId ? S.tasks.find(t => t.id === UI.editingTaskId) : null;
  const fTask = editingTask || { kind: 'topic', subject: subjects[0] || '', title: '', mins: 60, difficulty: 'medium', importance: 'medium', deadlineDate: '', deadlineTime: '', manualPriority: 'auto', pinnedDate: '' };

  return `
    ${datalist}
    ${renderQuickChecklist()}
    <div class="flex-between">
      <div>
        <h1>Exams, Topics &amp; Assignments</h1>
        <p class="mu">Add your exams and tasks below. The planner ranks them automatically and explains why each item has its priority.</p>
      </div>
      <div class="flex-row">
        ${!S.tasks.length && !S.exams.length ? `<button data-action="load-sample">Load sample week</button>` : ''}
        ${S.tasks.length ? `<button class="pri" data-action="build-plan">${S.items.length ? 'Update schedule' : 'Generate daily &amp; weekly plan'}</button>` : ''}
      </div>
    </div>

    ${UI.err ? `<div class="card danger" role="alert">${E(UI.err)}</div>` : ''}

    <div class="g2" data-tour="task-form">
      <div class="card">
        <h2>${editingExam ? 'Edit exam' : 'A. Upcoming exams'}</h2>
        <p class="mu">Adding an exam automatically boosts study topics with the same subject as the exam approaches.</p>
        <div class="g2">
          <label>Subject<input id="ex-sub" list="subj-list" value="${E(editingExam ? editingExam.subject : '')}" placeholder="e.g. Algorithms"></label>
          <label>Exam date<input id="ex-date" type="date" value="${E(editingExam ? editingExam.date : addDays(today, 3))}"></label>
        </div>
        <label>Exam time (optional)<input id="ex-time" type="time" value="${E(editingExam ? editingExam.time : '09:00')}"></label>
        <div class="flex-row" style="margin-top:8px">
          <button class="pri s" data-action="save-exam">${editingExam ? 'Save exam' : 'Add exam'}</button>
          ${editingExam ? `<button class="s" data-action="cancel-exam-edit">Cancel</button>` : ''}
        </div>
        ${examsSorted.length ? `
          <div style="margin-top:12px">
            ${examsSorted.map(ex => {
              const days = diffDays(ex.date, today);
              const badge = days < 0 ? 'Past' : days === 0 ? 'Today!' : days === 1 ? 'Tomorrow' : `In ${days} days`;
              const cls = days <= 1 && days >= 0 ? 'urgent' : days <= 3 && days >= 0 ? 'high' : 'ac';
              return `
                <div class="flex-between card soft" style="padding:9px 12px;margin:6px 0">
                  <div>
                    <strong>${E(ex.subject)}</strong> <span class="tag ${cls}">${E(badge)}</span>
                    <div class="mu">${E(formatDateNice(ex.date))} at ${E(ex.time)}</div>
                  </div>
                  <div class="flex-row">
                    <button class="xs" data-action="edit-exam" data-id="${ex.id}">Edit</button>
                    <button class="xs dng" data-action="del-exam" data-id="${ex.id}">Delete</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : `<p class="mu" style="margin-top:10px">No exams added yet.</p>`}
      </div>

      <div class="card">
        <h2>${editingTask ? 'Edit task' : 'B. Add study topic or assignment'}</h2>
        <div class="seg" role="group" aria-label="Task kind" style="margin-bottom:8px">
          <button type="button" id="kind-topic" class="${fTask.kind === 'topic' ? 'on' : ''}" data-action="set-form-kind" data-kind="topic">Study Topic</button>
          <button type="button" id="kind-assign" class="${fTask.kind === 'assignment' ? 'on' : ''}" data-action="set-form-kind" data-kind="assignment">Assignment</button>
        </div>
        <input type="hidden" id="tf-kind" value="${E(fTask.kind)}">
        <div class="g2">
          <label>Title<input id="tf-title" value="${E(fTask.title)}" placeholder="e.g. Dynamic Programming"></label>
          <label>Subject<input id="tf-sub" list="subj-list" value="${E(fTask.subject)}" placeholder="e.g. Algorithms"></label>
        </div>
        <div class="g3">
          <label>Minutes needed<input id="tf-mins" type="number" min="10" max="600" step="5" value="${fTask.mins}"></label>
          <label>Difficulty
            <select id="tf-diff">
              <option value="easy" ${fTask.difficulty==='easy'?'selected':''}>Easy</option>
              <option value="medium" ${fTask.difficulty==='medium'?'selected':''}>Medium</option>
              <option value="hard" ${fTask.difficulty==='hard'?'selected':''}>Hard</option>
            </select>
          </label>
          <label>Importance
            <select id="tf-imp">
              <option value="low" ${fTask.importance==='low'?'selected':''}>Low</option>
              <option value="medium" ${fTask.importance==='medium'?'selected':''}>Medium</option>
              <option value="high" ${fTask.importance==='high'?'selected':''}>High</option>
            </select>
          </label>
        </div>
        <div class="g2">
          <label><span id="dl-lbl">${fTask.kind === 'assignment' ? 'Due date' : 'Deadline (optional)'}</span><input id="tf-dl-date" type="date" value="${E(fTask.deadlineDate)}"></label>
          <label>Due time (optional)<input id="tf-dl-time" type="time" value="${E(fTask.deadlineTime)}"></label>
        </div>
        <div class="g2">
          <label>Manual priority
            <select id="tf-man">
              <option value="auto" ${fTask.manualPriority==='auto'?'selected':''}>Auto (Recommended)</option>
              <option value="pin" ${fTask.manualPriority==='pin'?'selected':''}>Pin first</option>
              <option value="boost" ${fTask.manualPriority==='boost'?'selected':''}>Boost higher</option>
              <option value="lower" ${fTask.manualPriority==='lower'?'selected':''}>Lower priority</option>
            </select>
          </label>
          <label>Start on day (optional)<input id="tf-pin-date" type="date" value="${E(fTask.pinnedDate)}"></label>
        </div>
        <div id="tf-preview" class="helper-box"></div>
        <div class="flex-row" style="margin-top:10px">
          <button class="pri" data-action="save-task">${editingTask ? 'Save changes' : 'Add to planner'}</button>
          ${editingTask ? `<button data-action="cancel-task-edit">Cancel edit</button>` : ''}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="flex-between">
        <h2 style="margin:0">Prioritized queue (${S.tasks.length})</h2>
        <div class="seg" role="group" aria-label="Filter tasks">
          ${[['all','All'],['topic','Topics'],['assignment','Assignments'],['done','Completed']].map(([k,l]) =>
            `<button class="${UI.taskFilter===k?'on':''}" data-action="filter-tasks" data-filter="${k}">${l}</button>`
          ).join('')}
        </div>
      </div>
      ${filtered.length ? filtered.map(({ t, pr, rem: remMins, done }) => {
        const doneMins = completedMinsForTask(t);
        const pct = t.mins ? Math.min(100, Math.round(doneMins / t.mins * 100)) : 0;
        return `
          <div class="card soft ${done ? 'is-done' : ''}" style="margin:10px 0">
            <div class="flex-between">
              <div class="flex-row">
                <span class="tag ${t.kind === 'assignment' ? 'high' : 'ac'}">${t.kind === 'assignment' ? 'Assignment' : 'Topic'}</span>
                <span class="tag ${pr.tier}">${E(pr.tierLabel)}</span>
                <span class="tag">${E(t.subject)}</span>
                <strong style="${done ? 'text-decoration:line-through' : ''}">${E(t.title)}</strong>
              </div>
              <div class="mu">${done ? `Finished (${t.mins}m)` : `${remMins}m left of ${t.mins}m`} · ${E(t.difficulty)}</div>
            </div>
            <div class="mu" style="margin-top:5px">
              Why prioritized: <strong>${E(pr.reason)}</strong>
              ${t.pinnedDate ? ` · Scheduled from ${E(formatDateNice(t.pinnedDate))}` : ''}
            </div>
            <div class="bar" style="margin:7px 0"><i style="width:${pct}%"></i></div>
            <div class="flex-row">
              ${done
                ? `<button class="xs" data-action="task-undo" data-id="${t.id}">Reopen</button>`
                : `<button class="xs pri" data-action="task-finish" data-id="${t.id}">Mark finished</button>
                   <button class="xs" data-action="task-more" data-id="${t.id}">+15m</button>
                   <button class="xs" data-action="task-boost" data-id="${t.id}">↑ Priority</button>
                   <button class="xs" data-action="task-lower" data-id="${t.id}">↓ Lower</button>
                   <button class="xs" data-action="task-tomorrow" data-id="${t.id}">Move to tomorrow</button>`}
              <button class="xs" data-action="edit-task" data-id="${t.id}">Edit</button>
              <button class="xs dng" data-action="del-task" data-id="${t.id}">Delete</button>
            </div>
          </div>
        `;
      }).join('') : `<p class="mu" style="margin-top:10px">${S.tasks.length ? 'No tasks match this filter.' : 'No tasks yet. Add one above or click Load sample week.'}</p>`}
    </div>
  `;
}

function viewPlan() {
  const today = toLocalDateStr();
  if (!isValidDateStr(UI.selectedDate)) UI.selectedDate = today;

  if (!S.items.length && !S.tasks.length) {
    return `
      <h1>Your Study Schedule</h1>
      <div class="card">
        <h2>No schedule built yet</h2>
        <p class="mu">Add at least one study topic or assignment (or load our sample week) to generate your daily and 7-day timetable.</p>
        <div class="flex-row" style="margin-top:10px">
          <button class="pri" data-action="go" data-view="tasks">Add topics &amp; assignments</button>
          <button data-action="load-sample">Load sample week</button>
        </div>
      </div>
    `;
  }

  const headerControls = `
    ${renderQuickChecklist()}
    <div class="flex-between" style="margin-bottom:8px" data-tour="plan-controls">
      <div>
        <h1 style="margin-bottom:2px">${UI.planMode === 'daily' ? `Plan for ${E(formatDateNice(UI.selectedDate))}` : '7-Day Study Plan'}</h1>
        <div class="mu">Recommended plan from backend — move blocks, run a Focus Timer, or edit anytime.</div>
      </div>
      <div class="flex-row">
        <div class="seg" role="group" aria-label="Timetable view mode">
          <button class="${UI.planMode === 'daily' ? 'on' : ''}" data-action="set-plan-mode" data-mode="daily">Daily</button>
          <button class="${UI.planMode === 'weekly' ? 'on' : ''}" data-action="set-plan-mode" data-mode="weekly">Week (7 days)</button>
        </div>
        <button class="s pri" data-action="build-plan">Regenerate plan</button>
      </div>
    </div>
    <div class="flex-row mu" style="font-size:12.5px;margin-bottom:8px">
      <span>Priority colors:</span>
      <span class="tag urgent">Urgent</span>
      <span class="tag high">High</span>
      <span class="tag med">Medium</span>
      <span class="tag low">Low</span>
    </div>
    ${S.stale ? `<div class="card warn flex-between"><span>Your tasks, exams, or settings changed. Regenerate to update pending blocks (completed work is kept).</span><button class="s pri" data-action="build-plan">Update schedule</button></div>` : ''}
  `;

  const unscheduledHtml = S.unscheduled.length ? `
    <div class="card warn">
      <h3>Unscheduled / overflow work (${S.unscheduled.length})</h3>
      <p class="mu">These tasks still have remaining minutes that did not fit without overlapping sleep, meals, or unavailable hours:</p>
      ${S.unscheduled.map(u => `
        <div class="flex-between card soft" style="padding:9px 12px;margin:6px 0">
          <div>
            <strong>${E(u.title)}</strong> <span class="tag">${E(u.subject)}</span> <span class="tag high">${u.remainingMins}m overflow</span>
            <div class="mu">${E(u.reason)}</div>
          </div>
          <div class="flex-row">
            <button class="xs" data-action="task-tomorrow" data-id="${u.tid}">Pin tomorrow</button>
            <button class="xs" data-action="edit-task-jump" data-id="${u.tid}">Edit task</button>
            <button class="xs" data-action="extend-evening">Extend stop time +30m</button>
          </div>
        </div>
      `).join('')}
    </div>
  ` : '';

  if (UI.planMode === 'weekly') {
    const startD = isValidDateStr(S.weekStart) ? S.weekStart : today;
    const days = Array.from({ length: 7 }, (_, i) => addDays(startD, i));
    const weekGrid = days.map(dStr => {
      const dayItems = S.items.filter(i => i.date === dStr);
      const studyItems = dayItems.filter(i => i.type === 'study');
      const doneStudy = studyItems.filter(i => i.st === 'done').reduce((s, i) => s + i.dur, 0);
      const totStudy = studyItems.filter(i => i.st !== 'skip').reduce((s, i) => s + i.dur, 0);
      const pct = totStudy ? Math.round(doneStudy / totStudy * 100) : 0;
      const examsOnDay = S.exams.filter(ex => ex.date === dStr);
      const dueOnDay = S.tasks.filter(t => !isTaskFinished(t) && t.deadlineDate === dStr);

      return `
        <div class="day-col ${dStr === today ? 'is-today' : ''}">
          <div class="day-col-head">
            <div class="flex-between">
              <strong style="font-size:14px">${E(formatDateNice(dStr))}</strong>
              <button class="xs ghost" data-action="open-day" data-date="${dStr}">Focus</button>
            </div>
            <div class="mu" style="font-size:12px">${totStudy ? `${fmtMins(doneStudy)} / ${fmtMins(totStudy)} (${pct}%)` : 'No study blocks'}</div>
            <div class="bar" style="height:5px;margin-top:4px"><i style="width:${pct}%"></i></div>
            ${examsOnDay.map(ex => `<div style="margin-top:4px"><span class="tag urgent">Exam: ${E(ex.subject)}</span></div>`).join('')}
            ${dueOnDay.map(t => `<div style="margin-top:4px"><span class="tag high">Due: ${E(t.title)}</span></div>`).join('')}
          </div>
          ${studyItems.length ? studyItems.map(item => {
            const taskObj = item.tid ? S.tasks.find(t => t.id === item.tid) : null;
            const prTier = taskObj ? computePriority(taskObj).tier : 'med';
            return `
              <div class="day-mini-block ${item.st === 'done' ? 'is-done' : ''} ${prTier === 'urgent' ? 'is-urgent' : ''}">
                <div class="flex-between">
                  <span style="font-weight:700">${f(item.t)} · ${item.dur}m</span>
                  <span class="tag">${E(item.subject || 'Study')}</span>
                </div>
                <div>${E(item.label)}</div>
                <div class="flex-row" style="margin-top:2px">
                  ${item.st === 'todo'
                    ? `<button class="xs pri" data-action="item-done" data-id="${item.id}">Done</button>
                       <button class="xs" data-action="item-move-modal" data-id="${item.id}">Move</button>`
                    : `<button class="xs" data-action="item-undo" data-id="${item.id}">Undo</button>`}
                </div>
              </div>
            `;
          }).join('') : `<div class="mu" style="font-size:12.5px">No study blocks on this day.</div>`}
        </div>
      `;
    }).join('');

    return `
      ${headerControls}
      <div class="flex-between card soft" style="padding:9px 12px">
        <button class="s" data-action="shift-week" data-delta="-7">← Previous week</button>
        <strong>${E(formatDateNice(days[0]))} – ${E(formatDateNice(days[6]))}</strong>
        <div class="flex-row">
          <button class="s" data-action="shift-week" data-delta="0">This week</button>
          <button class="s" data-action="shift-week" data-delta="7">Next week →</button>
        </div>
      </div>
      ${unscheduledHtml}
      <div class="week-grid">${weekGrid}</div>
    `;
  }

  // Daily mode
  const dStr = UI.selectedDate;
  const dayItems = S.items.filter(i => i.date === dStr).sort((a, b) => a.t - b.t || a.id - b.id);
  const unavail = getUnavailableForDate(dStr);
  const timeline = dayItems.map(i => ({ kind: 'item', t: i.t, item: i }))
    .concat(unavail.map(u => ({ kind: 'unavail', t: u.start, u })))
    .sort((a, b) => a.t - b.t);

  const countPair = type => [
    dayItems.filter(i => i.type === type && i.st === 'done').length,
    dayItems.filter(i => i.type === type && i.st !== 'skip').length
  ];
  const studyItems = dayItems.filter(i => i.type === 'study');
  const studyDoneM = studyItems.filter(i => i.st === 'done').reduce((s, i) => s + i.dur, 0);
  const studyPlanM = studyItems.filter(i => i.st !== 'skip').reduce((s, i) => s + i.dur, 0);
  const nextUp = dayItems.find(i => i.st === 'todo' && i.type !== 'sleep');

  const kpis = [
    ['Study mins', `${studyDoneM} / ${studyPlanM}m`, studyPlanM ? studyDoneM / studyPlanM * 100 : 0],
    ['Meals', ...(() => { const [a, b] = countPair('meal'); return [`${a} of ${b}`, b ? a / b * 100 : 0]; })()],
    ['Water', ...(() => { const [a, b] = countPair('water'); return [`${a} of ${b}`, b ? a / b * 100 : 0]; })()],
    ['Breaks', ...(() => { const [a, b] = countPair('break'); return [`${a} of ${b}`, b ? a / b * 100 : 0]; })()]
  ];

  const upcomingExams = S.exams.filter(ex => ex.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const examBanner = upcomingExams.length
    ? upcomingExams.slice(0, 3).map(ex => {
        const d = diffDays(ex.date, today);
        return `<span class="tag ${d <= 1 ? 'urgent' : 'ac'}">${E(ex.subject)}: ${d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `in ${d}d`}</span>`;
      }).join(' ')
    : `<span class="mu">No upcoming exams set</span>`;

  return `
    ${headerControls}
    <div class="flex-between card soft" style="padding:9px 12px">
      <div class="flex-row">
        <button class="s" data-action="shift-day" data-delta="-1">← Prev day</button>
        <button class="s" data-action="shift-day" data-delta="0">Today</button>
        <button class="s" data-action="shift-day" data-delta="1">Next day →</button>
      </div>
      <div class="flex-row">${examBanner}</div>
    </div>

    <div class="g4">
      ${kpis.map(([lbl, val, pct]) => `
        <div class="card" style="margin:4px 0;padding:11px">
          <div class="flex-between"><span class="mu">${lbl}</span><strong>${val}</strong></div>
          <div class="bar" style="margin-top:6px"><i style="width:${clamp(pct, 0, 100)}%"></i></div>
        </div>
      `).join('')}
    </div>

    ${nextUp ? `
      <div class="card next flex-between">
        <div>
          <span class="tag ac">Next up</span>
          <strong style="margin-left:6px">${f(nextUp.t)} · ${E(nextUp.label)}</strong>
          ${nextUp.subject ? `<span class="tag" style="margin-left:4px">${E(nextUp.subject)}</span>` : ''}
          ${nextUp.reason ? `<div class="mu" style="margin-top:3px">${E(nextUp.reason)}</div>` : ''}
        </div>
        ${nextUp.type === 'study' ? `<div class="flex-row"><button class="s" data-action="start-focus" data-id="${nextUp.id}">▶ Focus</button><button class="s pri" data-action="item-done" data-id="${nextUp.id}">Done</button></div>` : ''}
      </div>
    ` : `<div class="card soft">Everything scheduled for ${E(formatDateNice(dStr))} is handled. ${dStr === today ? `<button class="s pri" data-action="go" data-view="wrap" style="margin-left:6px">Open End-of-Day review</button>` : ''}</div>`}

    ${unscheduledHtml}

    <h2>${E(formatDateNice(dStr))} timetable</h2>
    ${timeline.length ? timeline.map(entry => {
      if (entry.kind === 'unavail') {
        const u = entry.u;
        return `
          <div class="card sched-item is-blocked">
            <div class="sched-tm">${f(u.start)}<small>${u.end - u.start} min</small></div>
            <div><span class="tag">Unavailable</span> <strong class="item-title">${E(u.label)}</strong> <span class="mu">(${f(u.start)}–${f(u.end)})</span></div>
          </div>
        `;
      }
      const i = entry.item;
      const doneOrSkip = i.st === 'done' || i.st === 'skip';
      const typeNames = { study: 'Study', meal: 'Meal', water: 'Water', break: 'Break', wind: 'Wrap-up', sleep: 'Sleep' };
      const taskObj = i.tid ? S.tasks.find(t => t.id === i.tid) : null;
      const tierCls = taskObj ? computePriority(taskObj).tier : 'ac';

      let actions = '';
      if (doneOrSkip) {
        actions = `<span class="tag done-pill">${i.st === 'done' ? 'Done' : 'Skipped'}</span> <button class="xs" data-action="item-undo" data-id="${i.id}">Undo</button>`;
      } else if (i.type === 'study') {
        actions = `
          <button class="xs pri" data-action="item-done" data-id="${i.id}">Done</button>
          <button class="xs" data-action="start-focus" data-id="${i.id}">▶ Focus</button>
          <button class="xs" data-action="item-more" data-id="${i.id}">+15 min</button>
          <button class="xs" data-action="item-move-modal" data-id="${i.id}">Move day</button>
          <button class="xs" data-action="item-skip" data-id="${i.id}">Skip</button>
        `;
      } else if (i.type === 'meal') {
        actions = `<button class="xs pri" data-action="item-done" data-id="${i.id}">I ate</button><button class="xs" data-action="item-later" data-id="${i.id}">Later (+30m)</button><button class="xs" data-action="item-skip" data-id="${i.id}">Skip today</button>`;
      } else if (i.type === 'water') {
        actions = `<button class="xs pri" data-action="item-done" data-id="${i.id}">I drank water</button><button class="xs" data-action="item-snooze" data-id="${i.id}">Remind in 15m</button><button class="xs" data-action="item-skip" data-id="${i.id}">Dismiss</button>`;
      } else if (i.type === 'break') {
        actions = `<button class="xs pri" data-action="start-break" data-id="${i.id}">Start break timer</button><button class="xs" data-action="item-skip" data-id="${i.id}">Skip</button>`;
      } else if (i.type === 'wind') {
        actions = `<button class="xs pri" data-action="go" data-view="wrap">Open end-of-day review</button>`;
      }

      return `
        <div class="card sched-item type-${i.type} ${doneOrSkip ? 'is-done' : ''}">
          <div class="sched-tm">${f(i.t)}${i.dur ? `<small>${i.dur} min</small>` : ''}</div>
          <div>
            <div class="flex-row">
              <span class="tag ${i.type === 'study' ? tierCls : 'ac'}">${typeNames[i.type]}</span>
              ${i.subject ? `<span class="tag">${E(i.subject)}</span>` : ''}
              <strong class="item-title">${E(i.label)}</strong>
            </div>
            ${i.reason && i.type === 'study' ? `<div class="mu" style="margin-top:3px">${E(i.reason)}</div>` : ''}
            ${actions ? `<div class="flex-row" style="margin-top:8px">${actions}</div>` : ''}
          </div>
        </div>
      `;
    }).join('') : `<div class="card"><p class="mu">No items scheduled for ${E(formatDateNice(dStr))}. Click <strong>Regenerate plan</strong> above to schedule this week.</p></div>`}

    <details class="card soft">
      <summary style="cursor:pointer;font-weight:650">Change today’s plan (running behind or less time)</summary>
      <div class="g2" style="margin-top:10px">
        <label>Replan from<input id="rf" type="time" value="${f(Math.max(nowM(), p(S.settings.start)))}"></label>
        <label>Stop studying at<input id="rs" type="time" value="${f(sleepM() - 30)}"></label>
      </div>
      <p class="mu">Completed blocks, skipped items, meals, and sleep stay intact.</p>
      <button class="pri s" data-action="replan-today">Update plan</button>
    </details>
  `;
}

function viewProgress() {
  const today = toLocalDateStr();
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(S.weekStart || today, i));
  const weekSet = new Set(weekDays);

  const todayStudy = S.items.filter(i => i.date === today && i.type === 'study');
  const todayDoneM = todayStudy.filter(i => i.st === 'done').reduce((s, i) => s + i.dur, 0);
  const todayPlanM = todayStudy.filter(i => i.st !== 'skip').reduce((s, i) => s + i.dur, 0);
  const todayPct = todayPlanM ? Math.round(todayDoneM / todayPlanM * 100) : 0;

  const weekStudy = S.items.filter(i => weekSet.has(i.date) && i.type === 'study');
  const weekDoneM = weekStudy.filter(i => i.st === 'done').reduce((s, i) => s + i.dur, 0);
  const weekPlanM = weekStudy.filter(i => i.st !== 'skip').reduce((s, i) => s + i.dur, 0);
  const weekPct = weekPlanM ? Math.round(weekDoneM / weekPlanM * 100) : 0;

  const totalTaskDoneM = S.tasks.reduce((s, t) => s + completedMinsForTask(t), 0);
  const totalTaskRemM = S.tasks.reduce((s, t) => s + rem(t), 0);
  const totalTaskAllM = totalTaskDoneM + totalTaskRemM;
  const tasksFinished = S.tasks.filter(isTaskFinished).length;

  const subjMap = new Map();
  getAllSubjects().forEach(sub => subjMap.set(sub, { sub, doneM: 0, remM: 0, doneCount: 0, totalCount: 0 }));
  S.tasks.forEach(t => {
    const key = t.subject || 'General';
    if (!subjMap.has(key)) subjMap.set(key, { sub: key, doneM: 0, remM: 0, doneCount: 0, totalCount: 0 });
    const rec = subjMap.get(key);
    rec.doneM += completedMinsForTask(t);
    rec.remM += rem(t);
    rec.totalCount += 1;
    if (isTaskFinished(t)) rec.doneCount += 1;
  });
  const subjRows = Array.from(subjMap.values());

  let streak = 0;
  let cursor = S.activityDates.includes(today) ? today : addDays(today, -1);
  while (S.activityDates.includes(cursor)) { streak++; cursor = addDays(cursor, -1); }
  const activeThisWeek = weekDays.filter(d => S.activityDates.includes(d)).length;

  const totalDoneMinsAll = S.items.filter(i => i.type === 'study' && i.st === 'done').reduce((s, i) => s + i.dur, 0);
  const milestones = [
    { id: 'first_block', label: 'First study block completed', ok: S.items.some(i => i.type === 'study' && i.st === 'done') },
    { id: 'hour_1', label: '60+ minutes studied', ok: totalDoneMinsAll >= 60 },
    { id: 'first_task', label: 'First task finished', ok: tasksFinished >= 1 },
    { id: 'hours_5', label: '5 hours studied', ok: totalDoneMinsAll >= 300 },
    { id: 'days_3', label: '3 active study days', ok: S.activityDates.length >= 3 }
  ];

  const dayData = weekDays.map(d => {
    const items = S.items.filter(i => i.date === d && i.type === 'study');
    const done = items.filter(i => i.st === 'done').reduce((s, i) => s + i.dur, 0);
    const plan = items.filter(i => i.st !== 'skip').reduce((s, i) => s + i.dur, 0);
    const lbl = parseLocalDate(d).toLocaleDateString(undefined, { weekday: 'short' });
    return { d, done, plan, lbl };
  });
  const maxChartM = Math.max(60, ...dayData.map(x => Math.max(x.done, x.plan)));

  return `
    <h1>Study Progress &amp; Momentum</h1>
    <p class="mu">Calculated from your SQLite-persisted schedule and tasks. Missed days never penalize you — every session counts.</p>

    <div class="g4" data-tour="progress-summary">
      <div class="card">
        <div class="mu">Today’s completion</div>
        <h2 style="margin:4px 0">${todayPct}%</h2>
        <div class="mu">${fmtMins(todayDoneM)} done of ${fmtMins(todayPlanM)}</div>
        <div class="bar" style="margin-top:6px"><i style="width:${todayPct}%"></i></div>
      </div>
      <div class="card">
        <div class="mu">7-day completion</div>
        <h2 style="margin:4px 0">${weekPct}%</h2>
        <div class="mu">${fmtMins(weekDoneM)} done of ${fmtMins(weekPlanM)}</div>
        <div class="bar" style="margin-top:6px"><i style="width:${weekPct}%"></i></div>
      </div>
      <div class="card">
        <div class="mu">Remaining workload</div>
        <h2 style="margin:4px 0">${fmtMins(totalTaskRemM)}</h2>
        <div class="mu">${tasksFinished} of ${S.tasks.length} tasks finished</div>
        <div class="bar warm" style="margin-top:6px"><i style="width:${totalTaskAllM ? Math.round(totalTaskDoneM/totalTaskAllM*100) : 0}%"></i></div>
      </div>
      <div class="card">
        <div class="mu">Steady momentum</div>
        <h2 style="margin:4px 0">${streak > 0 ? `${streak} day${streak>1?'s':''}` : `${activeThisWeek} active`}</h2>
        <div class="mu">${streak > 0 ? 'Current gentle streak' : 'Complete a block today to start'}</div>
      </div>
    </div>

    <div class="card">
      <div class="flex-between">
        <h2 style="margin:0">Weekly study chart</h2>
        <span class="mu">Solid bar = completed · Light track = planned</span>
      </div>
      <div class="chart-bars" role="img" aria-label="7-day study minutes chart">
        ${dayData.map(x => {
          const pH = Math.round((x.plan / maxChartM) * 100);
          const dH = Math.round((x.done / maxChartM) * 100);
          return `
            <div class="chart-col">
              <div class="chart-track" title="${E(formatDateNice(x.d))}: ${x.done}m done / ${x.plan}m planned">
                <div class="chart-plan" style="height:${pH}%"></div>
                <div class="chart-done" style="height:${dH}%"></div>
              </div>
              <div class="chart-lbl"><strong>${E(x.lbl)}</strong><br>${x.done}m</div>
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div class="g2">
      <div class="card">
        <h2>By subject</h2>
        ${subjRows.length ? subjRows.map(r => {
          const tot = r.doneM + r.remM;
          const pct = tot ? Math.round(r.doneM / tot * 100) : 0;
          return `
            <div style="margin:10px 0">
              <div class="flex-between">
                <strong>${E(r.sub)}</strong>
                <span class="mu">${fmtMins(r.doneM)} done · ${fmtMins(r.remM)} left (${r.doneCount}/${r.totalCount})</span>
              </div>
              <div class="bar" style="margin-top:5px"><i style="width:${pct}%"></i></div>
            </div>
          `;
        }).join('') : `<p class="mu">Add tasks or exams to see per-subject progress.</p>`}
      </div>

      <div class="card">
        <h2>Milestones</h2>
        <p class="mu">Small wins along the way:</p>
        ${milestones.map(m => `
          <div class="flex-between card soft" style="padding:8px 11px;margin:6px 0">
            <span>${m.ok ? '✓' : '○'} ${E(m.label)}</span>
            <span class="tag ${m.ok ? 'ac' : ''}">${m.ok ? 'Unlocked' : 'In progress'}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function viewWrap() {
  const active = S.tasks.filter(t => !isTaskFinished(t)).sort((a, b) => computePriority(b).score - computePriority(a).score);
  return `
    <h1>End-of-day review</h1>
    <p class="mu">Stopping on time protects tomorrow’s focus. Pick what goes first tomorrow and let the backend update your week.</p>
    ${active.length ? `
      <div class="card">
        <h2>Still in progress (${active.length})</h2>
        ${active.map(t => `<div class="flex-between" style="padding:4px 0"><span>${E(t.title)} <span class="tag">${E(t.subject)}</span></span><span class="mu">${rem(t)}m left</span></div>`).join('')}
        <label style="margin-top:12px">What will you tackle first tomorrow?
          <select id="wrap-first">
            ${active.map(t => `<option value="${t.id}">${E(t.title)} (${E(t.subject)} · ${rem(t)}m)</option>`).join('')}
          </select>
        </label>
      </div>
    ` : `<div class="card next"><strong>All current tasks are finished!</strong> Amazing work wrapping up today.</div>`}

    <div class="card">
      <label>Planned sleep time for tonight<input id="wrap-sleep" type="time" value="${E(S.settings.sleep)}"></label>
      <p class="mu">Tomorrow’s breakfast is scheduled for ${E(S.settings.b)}.</p>
      <label class="inline-check">
        <input type="checkbox" id="wrap-water" data-action="toggle-water-ready" ${S.waterReady ? 'checked' : ''}>
        Water bottle ready for the morning
      </label>
    </div>

    <div class="flex-row">
      <button class="pri" data-action="plan-tomorrow">Plan tomorrow</button>
      <button data-action="go" data-view="plan">Back to schedule</button>
    </div>
  `;
}

function updateTaskPriorityPreview() {
  const box = $('#tf-preview');
  if (!box || !S) return;
  const mockTask = {
    id: 0,
    kind: $('#tf-kind') ? $('#tf-kind').value : 'topic',
    subject: $('#tf-sub') ? $('#tf-sub').value.trim() : '',
    title: ($('#tf-title') ? $('#tf-title').value.trim() : '') || 'Preview',
    mins: $('#tf-mins') ? +$('#tf-mins').value || 60 : 60,
    difficulty: $('#tf-diff') ? $('#tf-diff').value : 'medium',
    importance: $('#tf-imp') ? $('#tf-imp').value : 'medium',
    deadlineDate: $('#tf-dl-date') ? $('#tf-dl-date').value : '',
    deadlineTime: $('#tf-dl-time') ? $('#tf-dl-time').value : '',
    manualPriority: $('#tf-man') ? $('#tf-man').value : 'auto'
  };
  const pr = computePriority(mockTask);
  box.innerHTML = `<strong>Priority preview:</strong> <span class="tag ${pr.tier}">${E(pr.tierLabel)}</span> <span>${E(pr.reason)}</span>`;
}

function render() {
  if (!S) return;
  applyTheme();
  renderHeader();
  renderAlerts();
  const views = { welcome: viewWelcome, setup: viewSetup, tasks: viewTasks, plan: viewPlan, progress: viewProgress, wrap: viewWrap };
  $('#app').innerHTML = (views[UI.view] || viewWelcome)();
  if (UI.view === 'tasks') updateTaskPriorityPreview();
  renderTour();
}

// ---------- Timers (Focus + Break) ----------
let breakTimer = null;
let focusTimer = null;
let focusSecs = 0;

function startStudyModal(itemId) {
  const it = S.items.find(x => x.id === itemId);
  if (!it) return;
  focusSecs = (it.dur || 25) * 60;
  const mm = Math.floor(focusSecs / 60), ss = pad2(focusSecs % 60);
  openModal('Focus study session', `
    <div class="flex-row" style="justify-content:center">
      ${it.subject ? `<span class="tag ac">${E(it.subject)}</span>` : ''}
      <span class="tag">${it.dur} min block</span>
    </div>
    <h3 style="text-align:center;margin:10px 0 4px">${E(it.label)}</h3>
    ${it.reason ? `<p class="mu" style="text-align:center;margin:0">${E(it.reason)}</p>` : ''}
    <div id="focus-clock" style="font-size:48px;font-weight:800;text-align:center;margin:14px 0;font-variant-numeric:tabular-nums">${mm}:${ss}</div>
    <div class="flex-row" style="justify-content:center">
      <button id="focus-pause-btn" data-action="focus-toggle">⏸ Pause</button>
      <button data-action="focus-add5">+5 min</button>
      <button class="pri" data-action="focus-complete" data-id="${it.id}">Complete block ✓</button>
    </div>
  `, () => clearInterval(focusTimer));

  clearInterval(focusTimer);
  focusTimer = setInterval(() => {
    if (!$('#m').classList.contains('open')) { clearInterval(focusTimer); return; }
    const pb = $('#focus-pause-btn');
    if (pb && pb.dataset.paused === '1') return;
    focusSecs = Math.max(0, focusSecs - 1);
    const clk = $('#focus-clock');
    if (clk) clk.textContent = `${Math.floor(focusSecs / 60)}:${pad2(focusSecs % 60)}`;
    if (focusSecs === 0) { clearInterval(focusTimer); playChime(); toast('Study block timer finished!'); }
  }, 1000);
}

function startBreakModal(itemId) {
  let secs = (S.settings.breakMins || 10) * 60;
  const ideas = ['Short walk', 'Stretch shoulders', 'Drink water', 'Rest your eyes', 'Slow breathing'];
  openModal('Break time', `
    <p class="mu">Step away from your notes for a few minutes.</p>
    <div class="flex-row" style="justify-content:center;margin:8px 0">${ideas.map(x => `<span class="tag ac">${x}</span>`).join('')}</div>
    <div id="break-clock" style="font-size:44px;font-weight:800;text-align:center;margin:12px 0;font-variant-numeric:tabular-nums">${Math.floor(secs / 60)}:${pad2(secs % 60)}</div>
    <div class="flex-row" style="justify-content:center">
      <button class="pri" data-action="finish-break" data-id="${itemId}">Finish break &amp; return</button>
    </div>
  `, () => clearInterval(breakTimer));
  clearInterval(breakTimer);
  breakTimer = setInterval(() => {
    secs = Math.max(0, secs - 1);
    if (!$('#m').classList.contains('open')) { clearInterval(breakTimer); return; }
    const clk = $('#break-clock');
    if (clk) clk.textContent = `${Math.floor(secs / 60)}:${pad2(secs % 60)}`;
    if (secs === 0) clearInterval(breakTimer);
  }, 1000);
}

// ---------- Action Handler ----------
async function handleAction(btn) {
  const act = btn.dataset.action;
  const id = btn.dataset.id ? +btn.dataset.id : null;
  const today = toLocalDateStr();

  try {
    if (act === 'retry-boot') { await bootstrap(); return; }
    if (act === 'go') { UI.view = btn.dataset.view; UI.err = ''; render(); return; }
    if (act === 'close-modal') { closeModal(); return; }
    if (act === 'open-theme-studio') { openThemeStudio(); return; }

    // Theme Studio actions (persisted to SQLite)
    if (act === 'set-theme') { S = await api('PATCH', '/api/profile', { theme: btn.dataset.val }); applyTheme(); openThemeStudio(); renderHeader(); return; }
    if (act === 'set-palette') { S = await api('PATCH', '/api/profile', { palette: btn.dataset.val }); applyTheme(); openThemeStudio(); renderHeader(); return; }
    if (act === 'set-density') { S = await api('PATCH', '/api/profile', { density: btn.dataset.val }); applyTheme(); openThemeStudio(); return; }
    if (act === 'set-text-size') { S = await api('PATCH', '/api/profile', { largeText: btn.dataset.val === '1' }); applyTheme(); openThemeStudio(); return; }

    // Tour actions
    if (act === 'start-tour') { closeModal(); goTourStep(0); return; }
    if (act === 'tour-next') { goTourStep(tourState.step + 1); return; }
    if (act === 'tour-prev') { goTourStep(tourState.step - 1); return; }
    if (act === 'tour-close') { await closeTour(); return; }
    if (act === 'tour-load-sample') {
      S = await api('POST', '/api/sample');
      UI.selectedDate = today;
      toast('Sample exam week loaded');
      goTourStep(3);
      return;
    }

    // Focus timer actions
    if (act === 'start-focus') { startStudyModal(id); return; }
    if (act === 'focus-toggle') {
      const pFlag = btn.dataset.paused === '1';
      btn.dataset.paused = pFlag ? '0' : '1';
      btn.textContent = pFlag ? '⏸ Pause' : '▶ Resume';
      return;
    }
    if (act === 'focus-add5') {
      focusSecs += 300;
      const clk = $('#focus-clock');
      if (clk) clk.textContent = `${Math.floor(focusSecs / 60)}:${pad2(focusSecs % 60)}`;
      toast('Added 5 minutes to timer');
      return;
    }
    if (act === 'focus-complete') {
      clearInterval(focusTimer);
      closeModal();
      S = await api('PATCH', `/api/items/${id}`, { action: 'done' });
      toast('Focus session completed!');
      render();
      return;
    }

    if (act === 'load-sample') {
      S = await api('POST', '/api/sample');
      UI.selectedDate = today;
      UI.view = 'plan';
      UI.err = '';
      toast('Sample exam week loaded and scheduled');
      render();
      checkReminders();
      return;
    }

    // Settings
    if (act === 'save-settings' || act === 'save-and-build') {
      const payload = {
        start: $('#set-start').value,
        sleep: $('#set-sleep').value,
        b: $('#set-b').value,
        l: $('#set-l').value,
        d: $('#set-d').value,
        blockMax: +$('#set-block').value || 50,
        breakMins: +$('#set-break').value || 10,
        waterInterval: +$('#set-water').value
      };
      S = await api('PUT', '/api/settings', payload);
      UI.err = '';
      if (act === 'save-and-build') {
        S = await api('POST', '/api/schedule/generate', { startDate: today, fromNow: false });
        UI.view = 'plan';
        toast('Settings saved & schedule regenerated');
      } else {
        UI.view = 'tasks';
        toast('Availability saved');
      }
      render();
      checkReminders();
      return;
    }

    if (act === 'add-unavail') {
      const lbl = ($('#un-lbl').value || '').trim() || 'Unavailable';
      const st = $('#un-start').value;
      const en = $('#un-end').value;
      const days = Array.from(document.querySelectorAll('.un-day:checked')).map(c => +c.value);
      if (!isValidTimeStr(st) || !isValidTimeStr(en)) { UI.err = 'Please enter valid start and end times.'; render(); return; }
      if (p(en) === p(st)) { UI.err = 'Unavailable start and end times cannot be identical.'; render(); return; }
      if (!days.length) { UI.err = 'Select at least one day.'; render(); return; }
      const nextUnavail = (S.settings.unavailable || []).concat([{ id: Date.now(), label: lbl, start: st, end: en, days }]);
      S = await api('PUT', '/api/settings', { unavailable: nextUnavail });
      UI.err = '';
      toast('Unavailable window added');
      render();
      return;
    }

    if (act === 'del-unavail') {
      const nextUnavail = (S.settings.unavailable || []).filter(u => u.id !== id);
      S = await api('PUT', '/api/settings', { unavailable: nextUnavail });
      render();
      return;
    }

    // Reminders
    if (act === 'toggle-reminders') {
      unlockAudio();
      const enable = btn.dataset.val === '1';
      if (enable && hasNotificationAPI() && notifPermission() === 'default') {
        try {
          const res = Notification.requestPermission();
          if (res && typeof res.then === 'function') res.then(() => { render(); startReminderLoop(); }).catch(() => {});
        } catch {}
      }
      S = await api('PUT', '/api/reminders', { enabled: enable, muted: enable ? false : S.reminders.muted });
      if (!enable) activeAlerts = [];
      toast(enable ? 'Reminders enabled while this tab stays open' : 'Reminders turned off');
      startReminderLoop();
      render();
      return;
    }

    if (act === 'toggle-sound') {
      unlockAudio();
      const checked = btn.checked;
      S = await api('PUT', '/api/reminders', { sound: checked, muted: !checked });
      return;
    }

    if (act === 'save-reminders') {
      unlockAudio();
      S = await api('PUT', '/api/reminders', {
        types: { study: $('#rt-study').checked, deadline: $('#rt-deadline').checked, meal: $('#rt-meal').checked, break: $('#rt-break').checked },
        leadTimes: { study: +$('#rl-study').value, deadline: +$('#rl-deadline').value, meal: +$('#rl-meal').value, break: +$('#rl-break').value }
      });
      toast('Reminder preferences saved');
      checkReminders();
      return;
    }

    if (act === 'test-reminder') {
      unlockAudio();
      const alertObj = {
        key: 'test:' + Date.now(), kind: 'study',
        title: 'Sample reminder: Study block starts soon',
        body: 'In-app and browser alerts appear like this while the tab stays open.',
        eventMs: Date.now() + 600000
      };
      activeAlerts.push(alertObj);
      if (S.reminders.enabled && notifPermission() === 'granted') {
        try { new Notification(alertObj.title, { body: alertObj.body, tag: 'ewp-test' }); } catch {}
      }
      playChime();
      renderAlerts();
      return;
    }

    if (act === 'reset-all') {
      confirmAction('Reset all planner data?', 'This clears all exams, tasks, schedules, and progress from the SQLite database.', 'Reset everything', async () => {
        S = await api('POST', '/api/reset');
        activeAlerts = [];
        UI.view = 'welcome';
        UI.err = '';
        applyTheme();
        startReminderLoop();
        render();
        toast('Database reset');
      });
      return;
    }

    // Exams CRUD
    if (act === 'save-exam') {
      const payload = { subject: $('#ex-sub').value, date: $('#ex-date').value, time: $('#ex-time').value || '09:00' };
      if (UI.editingExamId) {
        S = await api('PUT', `/api/exams/${UI.editingExamId}`, payload);
        UI.editingExamId = null;
        toast('Exam updated');
      } else {
        const res = await api('POST', '/api/exams', payload);
        S = res.state;
        toast('Exam added');
      }
      UI.err = '';
      render();
      checkReminders();
      return;
    }
    if (act === 'edit-exam') { UI.editingExamId = id; UI.err = ''; render(); return; }
    if (act === 'cancel-exam-edit') { UI.editingExamId = null; UI.err = ''; render(); return; }
    if (act === 'del-exam') {
      const ex = S.exams.find(e => e.id === id);
      confirmAction('Delete exam?', `Remove "${ex ? ex.subject : 'exam'}"?`, 'Delete exam', async () => {
        S = await api('DELETE', `/api/exams/${id}`);
        if (UI.editingExamId === id) UI.editingExamId = null;
        render();
        toast('Exam removed');
      });
      return;
    }

    // Tasks CRUD
    if (act === 'set-form-kind') {
      const k = btn.dataset.kind;
      $('#tf-kind').value = k;
      $('#kind-topic').classList.toggle('on', k === 'topic');
      $('#kind-assign').classList.toggle('on', k === 'assignment');
      $('#dl-lbl').textContent = k === 'assignment' ? 'Due date' : 'Deadline (optional)';
      updateTaskPriorityPreview();
      return;
    }
    if (act === 'save-task') {
      const payload = {
        kind: $('#tf-kind').value,
        title: $('#tf-title').value,
        subject: $('#tf-sub').value,
        mins: +$('#tf-mins').value,
        difficulty: $('#tf-diff').value,
        importance: $('#tf-imp').value,
        deadlineDate: $('#tf-dl-date').value,
        deadlineTime: $('#tf-dl-time').value,
        manualPriority: $('#tf-man').value,
        pinnedDate: $('#tf-pin-date').value
      };
      if (UI.editingTaskId) {
        S = await api('PUT', `/api/tasks/${UI.editingTaskId}`, payload);
        UI.editingTaskId = null;
        toast('Task updated');
      } else {
        const res = await api('POST', '/api/tasks', payload);
        S = res.state;
        toast(payload.kind === 'assignment' ? 'Assignment added' : 'Topic added');
      }
      UI.err = '';
      render();
      checkReminders();
      return;
    }
    if (act === 'edit-task') { UI.editingTaskId = id; UI.err = ''; render(); return; }
    if (act === 'edit-task-jump') { UI.editingTaskId = id; UI.view = 'tasks'; UI.err = ''; render(); return; }
    if (act === 'cancel-task-edit') { UI.editingTaskId = null; UI.err = ''; render(); return; }
    if (act === 'filter-tasks') { UI.taskFilter = btn.dataset.filter; render(); return; }
    if (act === 'task-finish') {
      const t = S.tasks.find(x => x.id === id);
      S = await api('PUT', `/api/tasks/${id}`, { done: true });
      celebrate(`Finished: ${t ? t.title : 'Task'}!`);
      render();
      return;
    }
    if (act === 'task-undo') { S = await api('PUT', `/api/tasks/${id}`, { done: false }); toast('Task reopened'); render(); return; }
    if (act === 'task-more') {
      const t = S.tasks.find(x => x.id === id);
      if (t) { S = await api('PUT', `/api/tasks/${id}`, { mins: clamp(t.mins + 15, 10, 600), done: false }); toast('Added 15 minutes'); }
      render();
      return;
    }
    if (act === 'task-boost') {
      const t = S.tasks.find(x => x.id === id);
      if (t) {
        const nextP = t.manualPriority === 'lower' ? 'auto' : t.manualPriority === 'auto' ? 'boost' : 'pin';
        S = await api('PUT', `/api/tasks/${id}`, { manualPriority: nextP });
        toast('Priority raised');
      }
      render();
      return;
    }
    if (act === 'task-lower') {
      const t = S.tasks.find(x => x.id === id);
      if (t) {
        const nextP = t.manualPriority === 'pin' ? 'boost' : t.manualPriority === 'boost' ? 'auto' : 'lower';
        S = await api('PUT', `/api/tasks/${id}`, { manualPriority: nextP });
        toast('Priority lowered');
      }
      render();
      return;
    }
    if (act === 'task-tomorrow') {
      S = await api('PUT', `/api/tasks/${id}`, { pinnedDate: addDays(today, 1) });
      if (S.items.length) S = await api('POST', '/api/schedule/generate', { startDate: today, fromNow: true });
      toast('Moved to tomorrow');
      render();
      return;
    }
    if (act === 'del-task') {
      const t = S.tasks.find(x => x.id === id);
      confirmAction('Delete task?', `Delete "${t ? t.title : 'task'}" from the planner?`, 'Delete task', async () => {
        S = await api('DELETE', `/api/tasks/${id}`);
        if (UI.editingTaskId === id) UI.editingTaskId = null;
        render();
        toast('Task deleted');
      });
      return;
    }

    // Schedule & Timetable
    if (act === 'build-plan') {
      const hasDoneToday = S.items.some(i => i.date === today && i.st === 'done');
      S = await api('POST', '/api/schedule/generate', { startDate: today, fromNow: hasDoneToday });
      UI.selectedDate = today;
      UI.view = 'plan';
      toast('Daily and 7-day plan updated');
      render();
      checkReminders();
      return;
    }
    if (act === 'set-plan-mode') { UI.planMode = btn.dataset.mode; render(); return; }
    if (act === 'open-day') { UI.selectedDate = btn.dataset.date; UI.planMode = 'daily'; render(); return; }
    if (act === 'shift-day') {
      const delta = +btn.dataset.delta;
      UI.selectedDate = delta === 0 ? today : addDays(UI.selectedDate || today, delta);
      render();
      return;
    }
    if (act === 'shift-week') {
      const delta = +btn.dataset.delta;
      const nextStart = delta === 0 ? today : addDays(S.weekStart || today, delta);
      S = await api('POST', '/api/schedule/generate', { startDate: nextStart, fromNow: nextStart === today && S.items.some(i => i.date === today && i.st === 'done') });
      render();
      return;
    }
    if (act === 'extend-evening') {
      const nextSleep = f(p(S.settings.sleep) + 30);
      await api('PUT', '/api/settings', { sleep: nextSleep });
      S = await api('POST', '/api/schedule/generate', { startDate: today, fromNow: S.items.some(i => i.date === today && i.st === 'done') });
      toast('Extended evening study stop time by 30 min');
      render();
      return;
    }
    if (act === 'replan-today') {
      const rf = $('#rf').value, rs = $('#rs').value;
      if (!isValidTimeStr(rf) || !isValidTimeStr(rs)) { toast('Please enter valid times'); return; }
      let a = p(rf), b = p(rs);
      if (b <= a) b += 1440;
      if (b - a < 30) { toast('Leave at least 30 minutes between start and stop times'); return; }
      S = await api('POST', '/api/schedule/generate', { startDate: UI.selectedDate, replanFrom: a, replanEnd: b });
      toast('Plan updated');
      render();
      checkReminders();
      return;
    }

    // Timetable Items
    if (act === 'item-done' || act === 'item-undo' || act === 'item-skip' || act === 'item-later' || act === 'item-snooze') {
      const mapAct = { 'item-done': 'done', 'item-undo': 'undo', 'item-skip': 'skip', 'item-later': 'later', 'item-snooze': 'snooze' };
      const prevTask = S.items.find(x => x.id === id);
      S = await api('PATCH', `/api/items/${id}`, { action: mapAct[act] });
      if (act === 'item-done') {
        activeAlerts = activeAlerts.filter(a => a.itemId !== id);
        if (prevTask?.type === 'study') {
          const t = S.tasks.find(x => x.id === prevTask.tid);
          if (t && isTaskFinished(t)) celebrate(`Task complete: ${t.title}!`);
          else toast('Study block completed!');
        } else toast('Logged!');
      } else if (act === 'item-later') toast('Moved 30 minutes later');
      else if (act === 'item-snooze') toast('Snoozed 15 minutes');
      else toast(act === 'item-undo' ? 'Marked to-do again' : 'Skipped');
      render();
      checkReminders();
      return;
    }
    if (act === 'item-more') {
      const it = S.items.find(x => x.id === id);
      if (it?.tid) {
        const t = S.tasks.find(x => x.id === it.tid);
        if (t) { S = await api('PUT', `/api/tasks/${t.id}`, { mins: clamp(t.mins + 15, 10, 600), done: false }); toast('Added 15 min — click Update schedule when ready'); }
      }
      render();
      return;
    }
    if (act === 'item-move-modal') {
      const it = S.items.find(x => x.id === id);
      if (!it) return;
      const days = Array.from({ length: 7 }, (_, i) => addDays(S.weekStart || today, i));
      openModal('Move study block to another day', `
        <p>Move <strong>${E(it.label)}</strong> (${it.dur}m) from ${E(formatDateNice(it.date))} to:</p>
        <div class="g2" style="margin-top:10px">
          ${days.map(d => `<button class="${d === it.date ? 'pri' : ''}" data-action="item-move-to" data-id="${it.id}" data-date="${d}">${E(formatDateNice(d))}</button>`).join('')}
        </div>
      `);
      return;
    }
    if (act === 'item-move-to') {
      const dest = btn.dataset.date;
      closeModal();
      S = await api('PATCH', `/api/items/${id}`, { action: 'move', destDate: dest });
      toast(`Moved to ${formatDateNice(dest)}`);
      render();
      checkReminders();
      return;
    }
    if (act === 'start-break') { startBreakModal(id); return; }
    if (act === 'finish-break') {
      clearInterval(breakTimer);
      closeModal();
      S = await api('PATCH', `/api/items/${id}`, { action: 'done' });
      toast('Welcome back!');
      render();
      return;
    }

    // Wrap
    if (act === 'toggle-water-ready') { S = await api('PATCH', '/api/profile', { waterReady: !!btn.checked }); return; }
    if (act === 'plan-tomorrow') {
      const ws = $('#wrap-sleep').value;
      const wf = $('#wrap-first');
      S = await api('POST', '/api/wrap/plan-tomorrow', { sleep: ws, firstTaskId: wf ? +wf.value : null });
      UI.selectedDate = addDays(today, 1);
      UI.view = 'plan';
      UI.planMode = 'daily';
      toast('Tomorrow is planned');
      render();
      return;
    }

    // Alert banner
    if (act === 'alert-dismiss') {
      const k = btn.dataset.key;
      activeAlerts = activeAlerts.filter(a => a.key !== k);
      renderAlerts();
      S = await api('PUT', '/api/reminders', { dismissed: { [k]: true } });
      return;
    }
    if (act === 'alert-snooze') {
      const k = btn.dataset.key;
      activeAlerts = activeAlerts.filter(a => a.key !== k);
      renderAlerts();
      S = await api('PUT', '/api/reminders', { snoozed: { [k]: Date.now() + 10 * 60000 }, clearFiredKeys: [k] });
      toast('Snoozed for 10 minutes');
      return;
    }
    if (act === 'alert-mute') {
      S = await api('PUT', '/api/reminders', { muted: true });
      renderAlerts();
      toast('Reminder sound muted');
      return;
    }
    if (act === 'alert-done') {
      const k = btn.dataset.key;
      activeAlerts = activeAlerts.filter(a => a.key !== k);
      await api('PUT', '/api/reminders', { dismissed: { [k]: true } });
      S = await api('PATCH', `/api/items/${id}`, { action: 'done' });
      render();
      return;
    }
  } catch (err) {
    UI.err = err.message || 'Something went wrong';
    render();
  }
}

document.addEventListener('click', ev => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) {
    if (ev.target === $('#m')) closeModal();
    return;
  }
  if (btn.tagName === 'INPUT' && btn.type === 'checkbox') return;
  handleAction(btn);
});
document.addEventListener('change', ev => {
  const el = ev.target.closest('[data-action]');
  if (el && el.tagName === 'INPUT' && el.type === 'checkbox') handleAction(el);
  if (UI.view === 'tasks') updateTaskPriorityPreview();
});
document.addEventListener('input', () => {
  if (UI.view === 'tasks') updateTaskPriorityPreview();
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') {
    if ($('#m').classList.contains('open')) closeModal();
    else if (tourState.active) closeTour();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) checkReminders();
});
window.addEventListener('focus', () => checkReminders());

bootstrap();

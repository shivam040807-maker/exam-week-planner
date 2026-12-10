import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  toLocalDateStr,
  addDays,
  isValidDateStr,
  isValidTimeStr,
  clamp,
  p,
  sleepM,
  generateWeekSchedule,
  subtractIntervals,
  getUnavailableForDate,
  blockDoneMins,
  rem
} from './plannerEngine.js';

export function defaultSettings() {
  return {
    start: '09:00',
    sleep: '23:30',
    b: '08:30',
    l: '13:00',
    d: '20:00',
    blockMax: 50,
    breakMins: 10,
    waterInterval: 90,
    unavailable: []
  };
}

export function defaultReminders() {
  return {
    enabled: false,
    sound: true,
    muted: false,
    leadTimes: { study: 10, deadline: 60, meal: 10, break: 0 },
    types: { study: true, deadline: true, meal: true, break: true },
    fired: {},
    snoozed: {},
    dismissed: {}
  };
}

export function createDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject TEXT NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL DEFAULT '09:00'
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'topic',
      subject TEXT NOT NULL DEFAULT 'General',
      title TEXT NOT NULL,
      mins INTEGER NOT NULL DEFAULT 60,
      difficulty TEXT NOT NULL DEFAULT 'medium',
      importance TEXT NOT NULL DEFAULT 'medium',
      deadline_date TEXT NOT NULL DEFAULT '',
      deadline_time TEXT NOT NULL DEFAULT '',
      manual_priority TEXT NOT NULL DEFAULT 'auto',
      pinned_date TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS schedule_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      t INTEGER NOT NULL,
      dur INTEGER NOT NULL DEFAULT 0,
      type TEXT NOT NULL,
      st TEXT NOT NULL DEFAULT 'todo',
      tid INTEGER,
      k TEXT,
      label TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (tid) REFERENCES tasks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS unscheduled_tasks (
      tid INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      subject TEXT NOT NULL,
      remaining_mins INTEGER NOT NULL,
      deadline_date TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_dates (
      date TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS milestones (
      id TEXT PRIMARY KEY
    );
  `);

  const getMeta = (key, fallback) => {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    if (!row) return fallback;
    try { return JSON.parse(row.value); } catch { return fallback; }
  };

  const setMeta = (key, val) => {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(val));
  };

  // Seed initial meta keys if fresh
  const today = toLocalDateStr();
  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('profile')) {
    setMeta('profile', {
      theme: 'auto',
      palette: 'indigo',
      density: 'cozy',
      largeText: false,
      tourSeen: false,
      day: 1,
      weekStart: today,
      stale: false,
      waterReady: false
    });
  }
  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('settings')) {
    setMeta('settings', defaultSettings());
  }
  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('reminders')) {
    setMeta('reminders', defaultReminders());
  }

  function getState() {
    const profile = Object.assign({
      theme: 'auto',
      palette: 'indigo',
      density: 'cozy',
      largeText: false,
      tourSeen: false,
      day: 1,
      weekStart: today,
      stale: false,
      waterReady: false
    }, getMeta('profile', {}));

    const settings = Object.assign(defaultSettings(), getMeta('settings', {}));
    const reminders = Object.assign(defaultReminders(), getMeta('reminders', {}));

    const exams = db.prepare('SELECT id, subject, date, time FROM exams ORDER BY date ASC, id ASC').all();
    const tasks = db.prepare(`
      SELECT id, kind, subject, title, mins, difficulty, importance,
             deadline_date AS deadlineDate, deadline_time AS deadlineTime,
             manual_priority AS manualPriority, pinned_date AS pinnedDate, done
      FROM tasks ORDER BY id ASC
    `).all().map(t => ({ ...t, done: !!t.done }));

    const items = db.prepare(`
      SELECT id, date, t, dur, type, st, tid, k, label, subject, reason
      FROM schedule_items ORDER BY date ASC, t ASC, id ASC
    `).all();

    const unscheduled = db.prepare(`
      SELECT tid, title, subject, remaining_mins AS remainingMins, deadline_date AS deadlineDate, reason
      FROM unscheduled_tasks ORDER BY tid ASC
    `).all();

    const activityDates = db.prepare('SELECT date FROM activity_dates ORDER BY date ASC').all().map(r => r.date);
    const milestonesUnlocked = db.prepare('SELECT id FROM milestones ORDER BY id ASC').all().map(r => r.id);

    return {
      version: 2,
      ...profile,
      settings,
      reminders,
      exams,
      tasks,
      items,
      unscheduled,
      activityDates,
      milestonesUnlocked
    };
  }

  function updateProfile(patch) {
    const cur = getMeta('profile', {});
    const next = Object.assign({}, cur, patch);
    setMeta('profile', next);
    return next;
  }

  function saveSettings(payload) {
    const cur = Object.assign(defaultSettings(), getMeta('settings', {}));
    const next = { ...cur };

    if (payload.start !== undefined || payload.sleep !== undefined || payload.b !== undefined || payload.l !== undefined || payload.d !== undefined) {
      const start = payload.start ?? cur.start;
      const sleep = payload.sleep ?? cur.sleep;
      const b = payload.b ?? cur.b;
      const l = payload.l ?? cur.l;
      const d = payload.d ?? cur.d;
      if (!isValidTimeStr(start) || !isValidTimeStr(sleep) || !isValidTimeStr(b) || !isValidTimeStr(l) || !isValidTimeStr(d)) {
        return { error: 'Please fill in valid times for study start, sleep, and all meals.' };
      }
      let sl = p(sleep), st = p(start);
      if (sl <= st) sl += 1440;
      if (sl - st < 240) return { error: 'Study start and sleep time must be at least 4 hours apart.' };
      if (sl - st > 1200) return { error: 'Study start and sleep time leave more than 20 hours awake.' };
      Object.assign(next, { start, sleep, b, l, d });
    }
    if (payload.blockMax !== undefined) next.blockMax = clamp(Math.round(+payload.blockMax || 50), 20, 90);
    if (payload.breakMins !== undefined) next.breakMins = clamp(Math.round(+payload.breakMins || 10), 5, 30);
    if (payload.waterInterval !== undefined) next.waterInterval = [0, 60, 90, 120].includes(+payload.waterInterval) ? +payload.waterInterval : 90;
    if (Array.isArray(payload.unavailable)) {
      next.unavailable = payload.unavailable
        .filter(u => u && isValidTimeStr(u.start) && isValidTimeStr(u.end) && p(u.start) !== p(u.end))
        .map((u, idx) => ({
          id: Number.isFinite(+u.id) && +u.id > 0 ? +u.id : Date.now() + idx,
          label: String(u.label || 'Unavailable').trim().slice(0, 80) || 'Unavailable',
          start: u.start,
          end: u.end,
          days: Array.isArray(u.days) && u.days.length ? u.days.filter(x => Number.isInteger(x) && x >= 0 && x <= 6) : [0, 1, 2, 3, 4, 5, 6]
        }));
    }

    setMeta('settings', next);
    const hasItems = db.prepare('SELECT 1 FROM schedule_items LIMIT 1').get();
    if (hasItems && payload.markStale !== false) updateProfile({ stale: true });
    return { settings: next };
  }

  function addExam({ subject, date, time }) {
    const sub = String(subject || '').trim().slice(0, 80);
    const tm = isValidTimeStr(time) ? time : '09:00';
    if (!sub) return { error: 'Please enter the exam subject.' };
    if (!isValidDateStr(date)) return { error: 'Please choose a valid exam date.' };
    if (date < toLocalDateStr()) return { error: 'That exam date has already passed. Choose today or a future date.' };

    const info = db.prepare('INSERT INTO exams (subject, date, time) VALUES (?, ?, ?)').run(sub, date, tm);
    if (db.prepare('SELECT 1 FROM schedule_items LIMIT 1').get()) updateProfile({ stale: true });
    return { id: Number(info.lastInsertRowid) };
  }

  function updateExam(id, { subject, date, time }) {
    const existing = db.prepare('SELECT * FROM exams WHERE id = ?').get(id);
    if (!existing) return { notFound: true };
    const sub = String(subject ?? existing.subject).trim().slice(0, 80);
    const dt = date ?? existing.date;
    const tm = isValidTimeStr(time) ? time : existing.time;
    if (!sub) return { error: 'Please enter the exam subject.' };
    if (!isValidDateStr(dt)) return { error: 'Please choose a valid exam date.' };
    db.prepare('UPDATE exams SET subject = ?, date = ?, time = ? WHERE id = ?').run(sub, dt, tm, id);
    if (db.prepare('SELECT 1 FROM schedule_items LIMIT 1').get()) updateProfile({ stale: true });
    return { ok: true };
  }

  function deleteExam(id) {
    const res = db.prepare('DELETE FROM exams WHERE id = ?').run(id);
    if (!res.changes) return { notFound: true };
    if (db.prepare('SELECT 1 FROM schedule_items LIMIT 1').get()) updateProfile({ stale: true });
    return { ok: true };
  }

  function addTask(payload) {
    const kind = payload.kind === 'assignment' ? 'assignment' : 'topic';
    const title = String(payload.title || '').trim().slice(0, 120);
    const subject = String(payload.subject || 'General').trim().slice(0, 80) || 'General';
    const mins = Math.round(+payload.mins);
    const difficulty = ['easy', 'medium', 'hard'].includes(payload.difficulty) ? payload.difficulty : 'medium';
    const importance = ['low', 'medium', 'high'].includes(payload.importance) ? payload.importance : 'medium';
    const deadlineDate = payload.deadlineDate || '';
    const deadlineTime = payload.deadlineTime || '';
    const manualPriority = ['auto', 'pin', 'boost', 'lower'].includes(payload.manualPriority) ? payload.manualPriority : 'auto';
    const pinnedDate = payload.pinnedDate || '';

    if (!title) return { error: 'Please enter a title for the topic or assignment.' };
    if (!(mins >= 10 && mins <= 600)) return { error: 'Estimated minutes must be between 10 and 600.' };
    if (kind === 'assignment' && !isValidDateStr(deadlineDate)) return { error: 'Please choose a valid due date for the assignment.' };
    if (deadlineDate && !isValidDateStr(deadlineDate)) return { error: 'Please enter a valid deadline date.' };
    if (deadlineTime && !deadlineDate) return { error: 'Please choose a deadline date when setting a due time.' };
    if (deadlineTime && !isValidTimeStr(deadlineTime)) return { error: 'Please enter a valid due time.' };
    if (pinnedDate && !isValidDateStr(pinnedDate)) return { error: 'Please enter a valid preferred day.' };

    const info = db.prepare(`
      INSERT INTO tasks (kind, subject, title, mins, difficulty, importance, deadline_date, deadline_time, manual_priority, pinned_date, done)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(kind, subject, title, mins, difficulty, importance, deadlineDate, deadlineTime, manualPriority, pinnedDate);

    if (db.prepare('SELECT 1 FROM schedule_items LIMIT 1').get()) updateProfile({ stale: true });
    return { id: Number(info.lastInsertRowid) };
  }

  function updateTask(id, payload) {
    const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (!existing) return { notFound: true };

    const kind = payload.kind !== undefined ? (payload.kind === 'assignment' ? 'assignment' : 'topic') : existing.kind;
    const title = payload.title !== undefined ? String(payload.title || '').trim().slice(0, 120) : existing.title;
    const subject = payload.subject !== undefined ? (String(payload.subject || 'General').trim().slice(0, 80) || 'General') : existing.subject;
    const mins = payload.mins !== undefined ? Math.round(+payload.mins) : existing.mins;
    const difficulty = ['easy', 'medium', 'hard'].includes(payload.difficulty) ? payload.difficulty : existing.difficulty;
    const importance = ['low', 'medium', 'high'].includes(payload.importance) ? payload.importance : existing.importance;
    const deadlineDate = payload.deadlineDate !== undefined ? payload.deadlineDate : existing.deadline_date;
    const deadlineTime = payload.deadlineTime !== undefined ? payload.deadlineTime : existing.deadline_time;
    const manualPriority = ['auto', 'pin', 'boost', 'lower'].includes(payload.manualPriority) ? payload.manualPriority : existing.manual_priority;
    const pinnedDate = payload.pinnedDate !== undefined ? payload.pinnedDate : existing.pinned_date;
    let done = payload.done !== undefined ? !!payload.done : !!existing.done;

    if (!title) return { error: 'Please enter a title for the topic or assignment.' };
    if (!(mins >= 10 && mins <= 600)) return { error: 'Estimated minutes must be between 10 and 600.' };
    if (kind === 'assignment' && !isValidDateStr(deadlineDate)) return { error: 'Please choose a valid due date for the assignment.' };
    if (deadlineDate && !isValidDateStr(deadlineDate)) return { error: 'Please enter a valid deadline date.' };
    if (deadlineTime && !deadlineDate) return { error: 'Please choose a deadline date when setting a due time.' };
    if (pinnedDate && !isValidDateStr(pinnedDate)) return { error: 'Please enter a valid preferred day.' };

    const items = db.prepare('SELECT * FROM schedule_items WHERE tid = ? AND type = ? AND st = ?').all(id, 'study', 'done');
    const doneMins = items.reduce((s, i) => s + i.dur, 0);
    if (payload.mins !== undefined && done && doneMins < mins && payload.done !== true) {
      done = false;
    }

    db.prepare('BEGIN').run();
    try {
      db.prepare(`
        UPDATE tasks
        SET kind = ?, subject = ?, title = ?, mins = ?, difficulty = ?, importance = ?,
            deadline_date = ?, deadline_time = ?, manual_priority = ?, pinned_date = ?, done = ?
        WHERE id = ?
      `).run(kind, subject, title, mins, difficulty, importance, deadlineDate, deadlineTime, manualPriority, pinnedDate, done ? 1 : 0, id);

      if (done) {
        db.prepare("DELETE FROM schedule_items WHERE tid = ? AND st = 'todo'").run(id);
        recordActivityToday();
        syncMilestones();
      }
      if (db.prepare('SELECT 1 FROM schedule_items LIMIT 1').get()) updateProfile({ stale: true });
      db.prepare('COMMIT').run();
    } catch (err) {
      db.prepare('ROLLBACK').run();
      throw err;
    }
    return { ok: true };
  }

  function deleteTask(id) {
    const res = db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    if (!res.changes) return { notFound: true };
    db.prepare('DELETE FROM unscheduled_tasks WHERE tid = ?').run(id);
    if (db.prepare('SELECT 1 FROM schedule_items LIMIT 1').get()) updateProfile({ stale: true });
    return { ok: true };
  }

  function recordActivityToday() {
    db.prepare('INSERT OR IGNORE INTO activity_dates (date) VALUES (?)').run(toLocalDateStr());
  }

  function syncMilestones() {
    const st = getState();
    const totalDoneMins = st.items.filter(i => i.type === 'study' && i.st === 'done').reduce((s, i) => s + i.dur, 0);
    const doneTasks = st.tasks.filter(t => t.done || rem(st.items, t) <= 0).length;
    const checks = [
      ['first_block', st.items.some(i => i.type === 'study' && i.st === 'done')],
      ['hour_1', totalDoneMins >= 60],
      ['first_task', doneTasks >= 1],
      ['hours_5', totalDoneMins >= 300],
      ['days_3', st.activityDates.length >= 3]
    ];
    for (const [id, ok] of checks) {
      if (ok) db.prepare('INSERT OR IGNORE INTO milestones (id) VALUES (?)').run(id);
    }
  }

  function regenerateSchedule(options = {}) {
    const state = getState();
    const res = generateWeekSchedule(state, options);
    const keepIds = new Set(res.kept.map(i => i.id));

    db.prepare('BEGIN').run();
    try {
      // Delete only items NOT in res.kept (i.e. old todo items inside the regenerated 7-day window)
      const allIds = db.prepare('SELECT id FROM schedule_items').all().map(r => r.id);
      const delStmt = db.prepare('DELETE FROM schedule_items WHERE id = ?');
      for (const id of allIds) {
        if (!keepIds.has(id)) delStmt.run(id);
      }

      const insItem = db.prepare(`
        INSERT INTO schedule_items (date, t, dur, type, st, tid, k, label, subject, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of res.generated) {
        insItem.run(item.date, item.t, item.dur, item.type, item.st, item.tid ?? null, item.k ?? null, item.label, item.subject || '', item.reason || '');
      }

      db.prepare('DELETE FROM unscheduled_tasks').run();
      const insUn = db.prepare(`
        INSERT INTO unscheduled_tasks (tid, title, subject, remaining_mins, deadline_date, reason)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const u of res.unscheduled) {
        insUn.run(u.tid, u.title, u.subject, u.remainingMins, u.deadlineDate || '', u.reason);
      }

      updateProfile({ weekStart: res.weekStart, stale: false });
      db.prepare('COMMIT').run();
    } catch (err) {
      db.prepare('ROLLBACK').run();
      throw err;
    }
    return getState();
  }

  function updateItem(id, actionPayload) {
    const item = db.prepare('SELECT * FROM schedule_items WHERE id = ?').get(id);
    if (!item) return { notFound: true };

    const { action, destDate } = actionPayload;
    db.prepare('BEGIN').run();
    try {
      if (action === 'done') {
        db.prepare("UPDATE schedule_items SET st = 'done' WHERE id = ?").run(id);
        if (item.type === 'study' && item.tid) {
          recordActivityToday();
          const stNow = getState();
          const task = stNow.tasks.find(t => t.id === item.tid);
          if (task && rem(stNow.items, task) <= 0) {
            db.prepare('UPDATE tasks SET done = 1 WHERE id = ?').run(task.id);
          }
          syncMilestones();
        }
      } else if (action === 'undo') {
        db.prepare("UPDATE schedule_items SET st = 'todo' WHERE id = ?").run(id);
        if (item.type === 'study' && item.tid) {
          const allItems = db.prepare('SELECT * FROM schedule_items').all();
          const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(item.tid);
          if (task && task.done && blockDoneMins(allItems, task.id) < task.mins) {
            db.prepare('UPDATE tasks SET done = 0 WHERE id = ?').run(task.id);
          }
        }
      } else if (action === 'skip') {
        db.prepare("UPDATE schedule_items SET st = 'skip' WHERE id = ?").run(id);
        if (item.type === 'study') updateProfile({ stale: true });
      } else if (action === 'later' || action === 'snooze') {
        const delta = action === 'later' ? 30 : 15;
        db.prepare('UPDATE schedule_items SET t = ? WHERE id = ?').run(item.t + delta, id);
      } else if (action === 'move') {
        if (!isValidDateStr(destDate)) {
          db.prepare('ROLLBACK').run();
          return { error: 'Please choose a valid destination date.' };
        }
        const stNow = getState();
        if (item.tid) {
          db.prepare('UPDATE tasks SET pinned_date = ? WHERE id = ?').run(destDate, item.tid);
        }
        const dayStudy = stNow.items.filter(x => x.date === destDate && x.type !== 'sleep' && x.id !== id);
        const occupied = dayStudy.filter(x => x.dur > 0).map(x => [x.t, x.t + x.dur]);
        getUnavailableForDate(stNow.settings, destDate).forEach(u => occupied.push([u.start, u.end]));
        const gaps = subtractIntervals([[p(stNow.settings.start), sleepM(stNow.settings) - 30]], occupied);
        const fit = gaps.find(([gs, ge]) => ge - gs >= item.dur);
        if (fit) {
          db.prepare('UPDATE schedule_items SET date = ?, t = ? WHERE id = ?').run(destDate, fit[0], id);
        } else {
          db.prepare('COMMIT').run();
          return { state: regenerateSchedule({ startDate: stNow.weekStart || toLocalDateStr(), fromNow: true }), replanned: true };
        }
      } else {
        db.prepare('ROLLBACK').run();
        return { error: 'Unknown item action.' };
      }
      db.prepare('COMMIT').run();
    } catch (err) {
      db.prepare('ROLLBACK').run();
      throw err;
    }
    return { state: getState() };
  }

  function loadSample() {
    const today = toLocalDateStr();
    db.prepare('BEGIN').run();
    try {
      db.prepare('DELETE FROM schedule_items').run();
      db.prepare('DELETE FROM unscheduled_tasks').run();
      db.prepare('DELETE FROM tasks').run();
      db.prepare('DELETE FROM exams').run();

      const insEx = db.prepare('INSERT INTO exams (subject, date, time) VALUES (?, ?, ?)');
      insEx.run('Computer Networks', addDays(today, 2), '09:30');
      insEx.run('Linear Algebra', addDays(today, 5), '14:00');

      const insTask = db.prepare(`
        INSERT INTO tasks (kind, subject, title, mins, difficulty, importance, deadline_date, deadline_time, manual_priority, pinned_date, done)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'auto', '', 0)
      `);
      insTask.run('assignment', 'Computer Networks', 'Routing Lab Write-up', 75, 'medium', 'high', addDays(today, 1), '18:00');
      insTask.run('topic', 'Computer Networks', 'TCP Congestion Control & Flow', 120, 'hard', 'high', addDays(today, 2), '');
      insTask.run('topic', 'Computer Networks', 'DNS & HTTP Protocol Review', 60, 'easy', 'medium', addDays(today, 2), '');
      insTask.run('topic', 'Linear Algebra', 'Eigenvalues & Diagonalization', 140, 'hard', 'high', addDays(today, 5), '');
      insTask.run('assignment', 'Linear Algebra', 'Practice Problem Set 6', 90, 'medium', 'medium', addDays(today, 4), '23:59');

      db.prepare('COMMIT').run();
    } catch (err) {
      db.prepare('ROLLBACK').run();
      throw err;
    }
    return regenerateSchedule({ startDate: today, fromNow: false });
  }

  function planTomorrow({ sleep, firstTaskId }) {
    const today = toLocalDateStr();
    const tomorrow = addDays(today, 1);
    if (isValidTimeStr(sleep)) {
      const cur = Object.assign(defaultSettings(), getMeta('settings', {}));
      cur.sleep = sleep;
      setMeta('settings', cur);
    }
    if (firstTaskId) {
      db.prepare("UPDATE tasks SET manual_priority = 'pin', pinned_date = ? WHERE id = ?").run(tomorrow, +firstTaskId);
    }
    const profile = getMeta('profile', {});
    updateProfile({ day: (profile.day || 1) + 1, weekStart: today });
    return regenerateSchedule({ startDate: today, fromNow: true });
  }

  function saveReminders(patch) {
    const cur = Object.assign(defaultReminders(), getMeta('reminders', {}));
    const next = { ...cur };
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
    if (patch.sound !== undefined) next.sound = !!patch.sound;
    if (patch.muted !== undefined) next.muted = !!patch.muted;
    if (patch.leadTimes && typeof patch.leadTimes === 'object') {
      next.leadTimes = {
        study: clamp(Math.round(+patch.leadTimes.study ?? cur.leadTimes.study), 0, 120),
        deadline: clamp(Math.round(+patch.leadTimes.deadline ?? cur.leadTimes.deadline), 0, 1440),
        meal: clamp(Math.round(+patch.leadTimes.meal ?? cur.leadTimes.meal), 0, 60),
        break: clamp(Math.round(+patch.leadTimes.break ?? cur.leadTimes.break), 0, 30)
      };
    }
    if (patch.types && typeof patch.types === 'object') {
      next.types = {
        study: patch.types.study !== false,
        deadline: patch.types.deadline !== false,
        meal: patch.types.meal !== false,
        break: patch.types.break !== false
      };
    }
    for (const key of ['fired', 'snoozed', 'dismissed']) {
      if (patch[key] && typeof patch[key] === 'object') {
        next[key] = Object.assign({}, cur[key], patch[key]);
        const keys = Object.keys(next[key]);
        if (keys.length > 200) keys.slice(0, keys.length - 150).forEach(k => delete next[key][k]);
      }
    }
    if (patch.clearFiredKeys && Array.isArray(patch.clearFiredKeys)) {
      patch.clearFiredKeys.forEach(k => delete next.fired[k]);
    }
    setMeta('reminders', next);
    return next;
  }

  function resetAll() {
    db.prepare('BEGIN').run();
    try {
      db.prepare('DELETE FROM schedule_items').run();
      db.prepare('DELETE FROM unscheduled_tasks').run();
      db.prepare('DELETE FROM tasks').run();
      db.prepare('DELETE FROM exams').run();
      db.prepare('DELETE FROM activity_dates').run();
      db.prepare('DELETE FROM milestones').run();
      setMeta('profile', {
        theme: 'auto',
        palette: 'indigo',
        density: 'cozy',
        largeText: false,
        tourSeen: false,
        day: 1,
        weekStart: toLocalDateStr(),
        stale: false,
        waterReady: false
      });
      setMeta('settings', defaultSettings());
      setMeta('reminders', defaultReminders());
      db.prepare('COMMIT').run();
    } catch (err) {
      db.prepare('ROLLBACK').run();
      throw err;
    }
    return getState();
  }

  return {
    db,
    getState,
    updateProfile,
    saveSettings,
    addExam,
    updateExam,
    deleteExam,
    addTask,
    updateTask,
    deleteTask,
    regenerateSchedule,
    updateItem,
    loadSample,
    planTomorrow,
    saveReminders,
    resetAll,
    close: () => db.close()
  };
}

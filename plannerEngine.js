// Shared validation, priority scoring, interval math, and 7-day schedule generator

export const pad2 = n => String(n).padStart(2, '0');
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function toLocalDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function isValidDateStr(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function parseLocalDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

export function addDays(dateStr, delta) {
  const dt = parseLocalDate(dateStr);
  dt.setDate(dt.getDate() + delta);
  return toLocalDateStr(dt);
}

export function diffDays(a, b) {
  return Math.round((parseLocalDate(a).getTime() - parseLocalDate(b).getTime()) / 86400000);
}

export function weekdayIdx(dateStr) {
  return parseLocalDate(dateStr).getDay();
}

export function isValidTimeStr(s) {
  if (typeof s !== 'string' || !/^\d{2}:\d{2}$/.test(s)) return false;
  const [h, m] = s.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

export function p(s) {
  if (!isValidTimeStr(s)) return 0;
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
}

export function f(m) {
  const n = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(n / 60))}:${pad2(n % 60)}`;
}

export function nowM() {
  const d = new Date();
  return Math.round((d.getHours() * 60 + d.getMinutes()) / 5) * 5;
}

export function eventTimestampMs(dateStr, minOfDay) {
  const dt = parseLocalDate(dateStr);
  dt.setMinutes(minOfDay, 0, 0);
  return dt.getTime();
}

export function formatDateShort(dateStr) {
  if (!isValidDateStr(dateStr)) return '';
  const dt = parseLocalDate(dateStr);
  const today = toLocalDateStr();
  const base = dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const d = diffDays(dateStr, today);
  if (d === 0) return `${base} (Today)`;
  if (d === 1) return `${base} (Tomorrow)`;
  if (d === -1) return `${base} (Yesterday)`;
  return base;
}

export function sleepM(settings) {
  let s = p(settings.sleep);
  const st = p(settings.start);
  return s <= st ? s + 1440 : s;
}

export function blockDoneMins(items, taskId) {
  return items
    .filter(i => i.type === 'study' && i.tid === taskId && i.st === 'done')
    .reduce((sum, i) => sum + i.dur, 0);
}

export function rem(items, task) {
  if (task.done) return 0;
  return Math.max(0, task.mins - blockDoneMins(items, task.id));
}

export function isTaskFinished(items, task) {
  return !!task.done || rem(items, task) <= 0;
}

export function effectiveDeadlineForTask(exams, task) {
  const today = toLocalDateStr();
  let best = null;
  if (isValidDateStr(task.deadlineDate)) {
    best = {
      date: task.deadlineDate,
      time: task.deadlineTime || '23:59',
      source: task.kind === 'assignment' ? 'Due' : 'Deadline'
    };
  }
  const subj = (task.subject || '').trim().toLowerCase();
  if (subj) {
    const matchingExams = exams
      .filter(ex => (ex.subject || '').trim().toLowerCase() === subj)
      .sort((a, b) => a.date.localeCompare(b.date));
    const upcoming = matchingExams.find(ex => ex.date >= today) || matchingExams[matchingExams.length - 1];
    if (upcoming && (!best || upcoming.date < best.date)) {
      best = { date: upcoming.date, time: upcoming.time || '09:00', source: 'Exam' };
    }
  }
  return best;
}

export function computePriority(exams, task) {
  const today = toLocalDateStr();
  const dl = effectiveDeadlineForTask(exams, task);
  let score = 0;
  const reasons = [];

  if (task.manualPriority === 'pin') {
    score += 10000;
    reasons.push('Pinned first (manual)');
  } else if (task.manualPriority === 'boost') {
    score += 260;
    reasons.push('Boosted manually');
  } else if (task.manualPriority === 'lower') {
    score -= 220;
    reasons.push('Lowered manually');
  }

  if (dl) {
    const days = diffDays(dl.date, today);
    const dlMs = eventTimestampMs(dl.date, p(dl.time));
    const isPastTimeToday = days === 0 && dl.time && Date.now() > dlMs;
    if (days < 0 || isPastTimeToday) {
      score += 1200;
      reasons.unshift(days < 0 ? `Overdue (${formatDateShort(dl.date).replace(/ \(.*\)/, '')})` : `Overdue today (${dl.time})`);
    } else if (days === 0) {
      score += 920;
      reasons.unshift(`${dl.source} today`);
    } else if (days === 1) {
      score += 680;
      reasons.unshift(`${dl.source} tomorrow`);
    } else if (days <= 3) {
      score += 440;
      reasons.unshift(`${dl.source} in ${days} days`);
    } else if (days <= 7) {
      score += 220;
      reasons.unshift(`${dl.source} in ${days} days`);
    } else {
      score += 60;
      reasons.unshift(`${dl.source} ${formatDateShort(dl.date)}`);
    }
  }

  if (task.importance === 'high') {
    score += 180;
    if (!reasons.length || reasons.length < 2) reasons.push('High importance');
  } else if (task.importance === 'medium') {
    score += 80;
  } else {
    score += 10;
  }

  if (task.difficulty === 'hard') {
    score += 95;
    reasons.push('Hard topic');
  } else if (task.difficulty === 'medium') {
    score += 40;
  }

  let tier = 'low', tierLabel = 'Low';
  if (score >= 850 || task.manualPriority === 'pin') { tier = 'urgent'; tierLabel = 'Urgent'; }
  else if (score >= 420) { tier = 'high'; tierLabel = 'High'; }
  else if (score >= 160) { tier = 'med'; tierLabel = 'Medium'; }

  return {
    score,
    tier,
    tierLabel,
    reason: reasons.slice(0, 2).join(' · ') || 'Standard priority',
    deadline: dl
  };
}

export function subtractIntervals(baseList, blocks) {
  const sorted = blocks.filter(b => b[1] > b[0]).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const b of sorted) {
    if (!merged.length || b[0] > merged[merged.length - 1][1]) merged.push([b[0], b[1]]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], b[1]);
  }
  let res = baseList.slice();
  for (const [bs, be] of merged) {
    const next = [];
    for (const [rs, re] of res) {
      if (be <= rs || bs >= re) next.push([rs, re]);
      else {
        if (bs > rs) next.push([rs, bs]);
        if (be < re) next.push([be, re]);
      }
    }
    res = next;
  }
  return res;
}

export function getUnavailableForDate(settings, dateStr) {
  const wd = weekdayIdx(dateStr);
  const st = p(settings.start);
  const sl = sleepM(settings);
  return (settings.unavailable || [])
    .filter(u => !u.days || !u.days.length || u.days.includes(wd))
    .map(u => {
      let a = p(u.start), b = p(u.end);
      if (b <= a) b += 1440;
      if (a < st && b < st && sl > 1440) { a += 1440; b += 1440; }
      return { id: u.id, label: u.label, start: a, end: b };
    });
}

export function generateWeekSchedule(state, options = {}) {
  const today = toLocalDateStr();
  const baseStartDate = isValidDateStr(options.startDate) ? options.startDate : (state.weekStart >= today ? state.weekStart : today);
  const days = Array.from({ length: 7 }, (_, i) => addDays(baseStartDate, i));
  const daySet = new Set(days);

  // Preserve done/skip items on all days + todo items outside this 7-day window
  const kept = state.items.filter(i => i.st === 'done' || i.st === 'skip' || !daySet.has(i.date));

  const settings = state.settings;
  const sl = sleepM(settings);
  const defaultSt = p(settings.start);
  const defaultEnd = sl - 30;
  const blockMax = settings.blockMax || 50;
  const breakMins = settings.breakMins || 10;
  const waterInt = settings.waterInterval ?? 90;

  const activeTasks = state.tasks
    .filter(t => !isTaskFinished(kept, t))
    .map(t => ({ task: t, rem: rem(kept, t), pr: computePriority(state.exams, t) }))
    .filter(x => x.rem > 0)
    .sort((a, b) => b.pr.score - a.pr.score || a.task.id - b.task.id);

  const dayMeta = {};
  const generated = [];

  days.forEach((dateStr, idx) => {
    let dayStart = defaultSt;
    let dayEnd = defaultEnd;
    if (dateStr === today) {
      if (options.replanFrom != null) dayStart = options.replanFrom;
      else if (options.fromNow) dayStart = Math.max(defaultSt, nowM());
      else dayStart = Math.min(defaultSt, p(settings.b));
      if (options.replanEnd != null) dayEnd = options.replanEnd;
    } else if (idx === 0 && options.replanFrom != null) {
      dayStart = options.replanFrom;
      if (options.replanEnd != null) dayEnd = options.replanEnd;
    }
    dayEnd = Math.max(dayStart, Math.min(sl, dayEnd));

    const keptOnDay = kept.filter(i => i.date === dateStr);
    const haveMeal = new Set(keptOnDay.filter(i => i.type === 'meal').map(i => i.k));
    const unavail = getUnavailableForDate(settings, dateStr);
    const occupied = keptOnDay.filter(i => i.dur > 0).map(i => [i.t, i.t + i.dur]);
    unavail.forEach(u => occupied.push([u.start, u.end]));

    [['b', 'Breakfast'], ['l', 'Lunch'], ['d', 'Dinner']].forEach(([k, label]) => {
      if (haveMeal.has(k)) return;
      let mt = p(settings[k]);
      if (mt < defaultSt && sl > 1440 && mt < 240) mt += 1440;
      if (mt >= sl - 15) return;
      if (dateStr === today && (options.fromNow || options.replanFrom != null) && mt + 30 <= dayStart) return;
      const conflicts = occupied.some(([os, oe]) => mt < oe && mt + 30 > os);
      if (!conflicts) {
        generated.push({ date: dateStr, type: 'meal', st: 'todo', k, label, t: mt, dur: 30, subject: '', reason: '', tid: null });
        occupied.push([mt, mt + 30]);
      }
    });

    if (!keptOnDay.some(i => i.type === 'wind')) {
      generated.push({ date: dateStr, type: 'wind', st: 'todo', label: 'Wind down: end-of-day review', t: Math.max(dayStart, dayEnd), dur: 30, subject: '', reason: '', tid: null, k: null });
    }
    if (!keptOnDay.some(i => i.type === 'sleep')) {
      generated.push({ date: dateStr, type: 'sleep', st: 'todo', label: 'Planned sleep', t: sl, dur: 0, subject: '', reason: '', tid: null, k: null });
    }

    const windowStart = options.replanFrom != null && idx === 0 ? dayStart : Math.max(dayStart, defaultSt);
    const freeGaps = subtractIntervals([[windowStart, dayEnd]], occupied).filter(([gs, ge]) => ge - gs >= 10);

    dayMeta[dateStr] = {
      dateStr,
      freeGaps,
      totalFreeMins: freeGaps.reduce((s, g) => s + (g[1] - g[0]), 0),
      placedByTask: {},
      studyPlaced: []
    };
  });

  function placeOnDay(entry, dateStr, maxMins) {
    const dm = dayMeta[dateStr];
    if (!dm || maxMins <= 0 || entry.rem <= 0) return 0;
    let budget = Math.min(maxMins, entry.rem);
    let placed = 0;

    for (let gi = 0; gi < dm.freeGaps.length && budget > 0; gi++) {
      let [gs, ge] = dm.freeGaps[gi];
      while (ge - gs >= 10 && budget > 0) {
        const want = Math.min(blockMax, budget);
        if (ge - gs < 15 && want >= 15 && budget >= 15) break;
        const dur = Math.min(want, ge - gs);
        if (dur < 10 && dur < entry.rem) break;
        const item = {
          date: dateStr,
          type: 'study',
          st: 'todo',
          tid: entry.task.id,
          k: null,
          label: entry.task.title,
          subject: entry.task.subject,
          reason: entry.pr.reason,
          t: gs,
          dur
        };
        generated.push(item);
        dm.studyPlaced.push(item);
        dm.placedByTask[entry.task.id] = (dm.placedByTask[entry.task.id] || 0) + dur;
        entry.rem -= dur;
        budget -= dur;
        placed += dur;
        gs += dur;

        if (dur >= Math.min(40, blockMax) && ge - gs >= breakMins + 15) {
          generated.push({ date: dateStr, type: 'break', st: 'todo', label: 'Short break', t: gs, dur: breakMins, subject: '', reason: '', tid: null, k: null });
          gs += breakMins;
        }
      }
      dm.freeGaps[gi] = [gs, ge];
    }
    dm.freeGaps = dm.freeGaps.filter(([gs, ge]) => ge - gs >= 10);
    return placed;
  }

  // Pass 1: Spread work cleanly across days before deadline
  for (const entry of activeTasks) {
    const t = entry.task;
    const dlDate = entry.pr.deadline ? entry.pr.deadline.date : null;
    const eligibleDays = days.filter(d => (!t.pinnedDate || d >= t.pinnedDate) && (!dlDate || d <= dlDate));
    if (!eligibleDays.length) continue;

    if (t.pinnedDate && eligibleDays.includes(t.pinnedDate)) {
      placeOnDay(entry, t.pinnedDate, entry.rem);
    }

    const isUrgent = entry.pr.tier === 'urgent' || (dlDate && diffDays(dlDate, days[0]) <= 1);
    const dailyCap = isUrgent ? entry.rem : Math.max(blockMax, Math.ceil(entry.rem / eligibleDays.length));
    for (const d of eligibleDays) {
      if (entry.rem <= 0) break;
      const already = dayMeta[d].placedByTask[t.id] || 0;
      if (already < dailyCap) placeOnDay(entry, d, dailyCap - already);
    }
  }

  // Pass 2: Fill remaining free slots
  for (const entry of activeTasks) {
    if (entry.rem <= 0) continue;
    const t = entry.task;
    const dlDate = entry.pr.deadline ? entry.pr.deadline.date : null;
    const eligibleDays = days.filter(d => (!t.pinnedDate || d >= t.pinnedDate) && (!dlDate || d <= dlDate));
    for (const d of eligibleDays) {
      if (entry.rem <= 0) break;
      placeOnDay(entry, d, entry.rem);
    }
  }

  if (waterInt > 0) {
    for (const dateStr of days) {
      const dm = dayMeta[dateStr];
      const keptWater = kept.some(i => i.date === dateStr && i.type === 'water' && i.st === 'todo');
      if (keptWater || !dm.studyPlaced.length) continue;
      dm.studyPlaced.sort((a, b) => a.t - b.t);
      let nextW = dm.studyPlaced[0].t + waterInt;
      for (const sb of dm.studyPlaced) {
        if (sb.t + sb.dur >= nextW) {
          generated.push({ date: dateStr, type: 'water', st: 'todo', label: 'Drink some water', t: sb.t + sb.dur, dur: 0, subject: '', reason: '', tid: null, k: null });
          nextW = sb.t + sb.dur + waterInt;
        }
      }
    }
  }

  const unscheduled = [];
  for (const entry of activeTasks) {
    if (entry.rem <= 0) continue;
    const t = entry.task;
    const dlDate = entry.pr.deadline ? entry.pr.deadline.date : null;
    let reason = '';
    if (dlDate && dlDate < days[0]) {
      reason = `Deadline (${formatDateShort(dlDate)}) has already passed — reschedule or mark finished.`;
    } else if (t.pinnedDate && t.pinnedDate > days[days.length - 1]) {
      reason = `Moved to ${formatDateShort(t.pinnedDate)}, which is beyond the current 7-day window.`;
    } else if (dlDate && dlDate <= days[days.length - 1]) {
      const daysUntil = days.filter(d => d <= dlDate && (!t.pinnedDate || d >= t.pinnedDate));
      const freeBefore = daysUntil.reduce((s, d) => s + (dayMeta[d]?.totalFreeMins || 0), 0);
      reason = freeBefore === 0
        ? `No free study hours available before ${formatDateShort(dlDate)} (meals, sleep, or unavailable windows fill the day).`
        : `Not enough free study time before ${formatDateShort(dlDate)} (${entry.rem}m still needed after filling higher-priority work).`;
    } else {
      const weekFree = days.reduce((s, d) => s + (dayMeta[d]?.totalFreeMins || 0), 0);
      reason = weekFree === 0
        ? 'Your study hours and unavailable blocks leave 0 free study minutes this week.'
        : `This 7-day plan is full (${entry.rem}m overflow after higher-priority tasks).`;
    }
    unscheduled.push({
      tid: t.id,
      title: t.title,
      subject: t.subject,
      remainingMins: entry.rem,
      deadlineDate: dlDate || '',
      reason
    });
  }

  return { weekStart: baseStartDate, kept, generated, unscheduled };
}

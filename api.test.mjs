import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.js';

const TEST_DB = path.join(os.tmpdir(), 'test-planner-' + Date.now() + '.db');

function createInProcessRequester(server) {
  return async (method, urlPath, body) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = urlPath;
    req.headers = { host: '127.0.0.1' };
    req.destroy = () => {};

    let statusCode = 200;
    let headers = {};
    const chunks = [];
    let resolveDone;
    const done = new Promise(r => { resolveDone = r; });

    const res = {
      writeHead(code, hdrs = {}) { statusCode = code; headers = hdrs; },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        resolveDone();
      }
    };

    server.emit('request', req, res);
    queueMicrotask(() => {
      if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
      req.emit('end');
    });

    await done;
    const text = Buffer.concat(chunks).toString('utf8');
    const isJson = String(headers['Content-Type'] || '').includes('application/json');
    return { status: statusCode, data: isJson ? JSON.parse(text) : text };
  };
}

const { server } = createAppServer({ dbPath: TEST_DB });
const request = createInProcessRequester(server);

const pad2 = n => String(n).padStart(2, '0');
const dStr = off => {
  const d = new Date();
  d.setDate(d.getDate() + off);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const today = dStr(0);
const tomorrow = dStr(1);
const in5 = dStr(5);

try {
  console.log('1. Testing frontend static serving & /api/health...');
  const htmlRes = await request('GET', '/');
  assert.equal(htmlRes.status, 200);
  assert(htmlRes.data.includes('Exam Week Planner'));

  const cssRes = await request('GET', '/styles.css');
  assert.equal(cssRes.status, 200);
  assert(cssRes.data.includes('--ac:#3b4cca'));

  const jsRes = await request('GET', '/app.js');
  assert.equal(jsRes.status, 200);
  assert(jsRes.data.includes('/api/state'));

  const health = await request('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.storage, 'sqlite');

  console.log('2. Testing settings, profile theme, and validation...');
  const badSettings = await request('PUT', '/api/settings', { start: '09:00', sleep: '10:00', b: '08:00', l: '13:00', d: '20:00' });
  assert.equal(badSettings.status, 400, 'Rejects < 4h awake window');

  const okSettings = await request('PUT', '/api/settings', { start: '09:00', sleep: '22:30', b: '08:00', l: '13:00', d: '19:30' });
  assert.equal(okSettings.status, 200);
  assert.equal(okSettings.data.settings.sleep, '22:30');

  const prof = await request('PATCH', '/api/profile', { theme: 'dark', palette: 'sunset', density: 'compact', largeText: true });
  assert.equal(prof.status, 200);
  assert.equal(prof.data.palette, 'sunset');
  assert.equal(prof.data.theme, 'dark');

  console.log('3. Testing multiple exams, tasks/assignments & priority ordering...');
  const badExam = await request('POST', '/api/exams', { subject: 'History', date: '2020-01-01' });
  assert.equal(badExam.status, 400, 'Rejects past exam date');

  assert.equal((await request('POST', '/api/exams', { subject: 'Algorithms', date: tomorrow })).status, 201);
  assert.equal((await request('POST', '/api/exams', { subject: 'Biology', date: in5 })).status, 201);

  const bioTask = await request('POST', '/api/tasks', { kind: 'topic', subject: 'Biology', title: 'Cell Membrane', mins: 90, difficulty: 'easy', importance: 'low' });
  assert.equal(bioTask.status, 201);

  const algTask = await request('POST', '/api/tasks', { kind: 'assignment', subject: 'Algorithms', title: 'DP Problem Set', mins: 80, difficulty: 'hard', importance: 'high', deadlineDate: tomorrow, deadlineTime: '17:00' });
  assert.equal(algTask.status, 201);

  console.log('4. Testing 7-day schedule generation, priority precedence, and zero overlaps...');
  const gen = await request('POST', '/api/schedule/generate', { startDate: today, fromNow: false });
  assert.equal(gen.status, 200);
  const todayStudy = gen.data.items.filter(i => i.date === today && i.type === 'study').sort((a, b) => a.t - b.t);
  assert(todayStudy.length > 0);
  assert.equal(todayStudy[0].label, 'DP Problem Set', 'Urgent Algorithms task scheduled ahead of Biology');

  for (const d of new Set(gen.data.items.map(i => i.date))) {
    const timed = gen.data.items.filter(i => i.date === d && i.dur > 0).sort((a, b) => a.t - b.t);
    for (let i = 1; i < timed.length; i++) {
      assert(timed[i].t >= timed[i - 1].t + timed[i - 1].dur, `No overlaps on ${d}`);
    }
  }

  console.log('5. Testing item completion, preservation on regenerate, move, undo & wrap...');
  const firstId = todayStudy[0].id;
  const doneRes = await request('PATCH', `/api/items/${firstId}`, { action: 'done' });
  assert.equal(doneRes.status, 200);
  assert.equal(doneRes.data.items.find(i => i.id === firstId).st, 'done');

  const regenRes = await request('POST', '/api/schedule/generate', { startDate: today, fromNow: true });
  assert.equal(regenRes.data.items.find(i => i.id === firstId).st, 'done', 'Completed block preserved on regenerate');

  const undoRes = await request('PATCH', `/api/items/${firstId}`, { action: 'undo' });
  assert.equal(undoRes.data.items.find(i => i.id === firstId).st, 'todo');

  const wrapRes = await request('POST', '/api/wrap/plan-tomorrow', { sleep: '23:00', firstTaskId: bioTask.data.id });
  assert.equal(wrapRes.status, 200);
  assert.equal(wrapRes.data.day, 2);

  console.log('6. Testing impossible schedule overflow explanation, reminders sync & SQLite persistence across restart...');
  await request('PUT', '/api/settings', {
    unavailable: [{ id: 1, label: 'All week shift', start: '09:00', end: '23:00', days: [0, 1, 2, 3, 4, 5, 6] }]
  });
  const impGen = await request('POST', '/api/schedule/generate', { startDate: today, fromNow: false });
  assert(impGen.data.unscheduled.length > 0, 'Unscheduled overflow reported with explanation');

  const remRes = await request('PUT', '/api/reminders', { enabled: true, fired: { 'test:1': Date.now() } });
  assert.equal(remRes.data.reminders.enabled, true);
  assert('test:1' in remRes.data.reminders.fired);

  // Reopen fresh server against same SQLite DB file to verify persistence!
  server.close();
  const { server: server2 } = createAppServer({ dbPath: TEST_DB });
  const req2 = createInProcessRequester(server2);
  const reloaded = await req2('GET', '/api/state');
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.data.exams.length, 2, 'Exams persisted in SQLite across restart');
  assert.equal(reloaded.data.tasks.length, 2, 'Tasks persisted in SQLite across restart');
  assert.equal(reloaded.data.palette, 'sunset', 'Theme palette persisted in SQLite across restart');
  server2.close();

  console.log('ALL FULL-STACK API & SQLITE TESTS PASSED!');
} finally {
  try { server.close(); } catch {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TEST_DB + suffix); } catch {}
  }
}

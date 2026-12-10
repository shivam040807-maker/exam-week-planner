import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');
const DEFAULT_DB_PATH = path.resolve(__dirname, '../data/planner.db');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let bytes = 0;
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 512 * 1024) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw.trim()) { resolve({}); return; }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createAppServer({ dbPath = DEFAULT_DB_PATH, publicDir = DEFAULT_PUBLIC_DIR } = {}) {
  const store = createDatabase(dbPath);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(url.pathname);
      const method = (req.method || 'GET').toUpperCase();

      // ---------- API Routes ----------
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, storage: 'sqlite', timestamp: new Date().toISOString() });
      }

      if (pathname === '/api/state' && method === 'GET') {
        return sendJson(res, 200, store.getState());
      }

      if (pathname === '/api/profile' && method === 'PATCH') {
        const body = await readJsonBody(req);
        const allowed = {};
        if (['auto', 'light', 'dark'].includes(body.theme)) allowed.theme = body.theme;
        if (['indigo', 'sage', 'ocean', 'sunset', 'berry'].includes(body.palette)) allowed.palette = body.palette;
        if (['cozy', 'compact'].includes(body.density)) allowed.density = body.density;
        if (body.largeText !== undefined) allowed.largeText = !!body.largeText;
        if (body.tourSeen !== undefined) allowed.tourSeen = !!body.tourSeen;
        if (body.waterReady !== undefined) allowed.waterReady = !!body.waterReady;
        store.updateProfile(allowed);
        return sendJson(res, 200, store.getState());
      }

      if (pathname === '/api/settings' && method === 'PUT') {
        const body = await readJsonBody(req);
        const result = store.saveSettings(body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        return sendJson(res, 200, store.getState());
      }

      if (pathname === '/api/exams' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.addExam(body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        return sendJson(res, 201, { id: result.id, state: store.getState() });
      }

      const examMatch = pathname.match(/^\/api\/exams\/(\d+)$/);
      if (examMatch) {
        const id = Number(examMatch[1]);
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const result = store.updateExam(id, body);
          if (result.notFound) return sendJson(res, 404, { error: 'Exam not found.' });
          if (result.error) return sendJson(res, 400, { error: result.error });
          return sendJson(res, 200, store.getState());
        }
        if (method === 'DELETE') {
          const result = store.deleteExam(id);
          if (result.notFound) return sendJson(res, 404, { error: 'Exam not found.' });
          return sendJson(res, 200, store.getState());
        }
      }

      if (pathname === '/api/tasks' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.addTask(body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        return sendJson(res, 201, { id: result.id, state: store.getState() });
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/(\d+)$/);
      if (taskMatch) {
        const id = Number(taskMatch[1]);
        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          const result = store.updateTask(id, body);
          if (result.notFound) return sendJson(res, 404, { error: 'Task not found.' });
          if (result.error) return sendJson(res, 400, { error: result.error });
          return sendJson(res, 200, store.getState());
        }
        if (method === 'DELETE') {
          const result = store.deleteTask(id);
          if (result.notFound) return sendJson(res, 404, { error: 'Task not found.' });
          return sendJson(res, 200, store.getState());
        }
      }

      if (pathname === '/api/schedule/generate' && method === 'POST') {
        const body = await readJsonBody(req);
        const nextState = store.regenerateSchedule(body || {});
        return sendJson(res, 200, nextState);
      }

      const itemMatch = pathname.match(/^\/api\/items\/(\d+)$/);
      if (itemMatch && method === 'PATCH') {
        const id = Number(itemMatch[1]);
        const body = await readJsonBody(req);
        const result = store.updateItem(id, body || {});
        if (result.notFound) return sendJson(res, 404, { error: 'Schedule item not found.' });
        if (result.error) return sendJson(res, 400, { error: result.error });
        return sendJson(res, 200, result.state);
      }

      if (pathname === '/api/wrap/plan-tomorrow' && method === 'POST') {
        const body = await readJsonBody(req);
        const nextState = store.planTomorrow(body || {});
        return sendJson(res, 200, nextState);
      }

      if (pathname === '/api/reminders' && method === 'PUT') {
        const body = await readJsonBody(req);
        store.saveReminders(body || {});
        return sendJson(res, 200, store.getState());
      }

      if (pathname === '/api/sample' && method === 'POST') {
        return sendJson(res, 200, store.loadSample());
      }

      if (pathname === '/api/reset' && method === 'POST') {
        return sendJson(res, 200, store.resetAll());
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'API endpoint not found.' });
      }

      // ---------- Static Frontend Files ----------
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(publicDir, relPath);
      if (!fullPath.startsWith(publicDir + path.sep) && fullPath !== path.join(publicDir, 'index.html')) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let target = fullPath;
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        target = path.join(publicDir, 'index.html');
      }
      const ext = path.extname(target).toLowerCase();
      const content = fs.readFileSync(target);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(content);
    } catch (err) {
      const status = err.status || 500;
      sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });

  server.on('close', () => {
    try { store.close(); } catch {}
  });

  return { server, store };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const PORT = Number(process.env.PORT) || 3000;
  const { server } = createAppServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Exam Week Planner running at http://127.0.0.1:${PORT}`);
  });
}

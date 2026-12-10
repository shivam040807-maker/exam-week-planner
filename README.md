# Exam Week Planner (Full-Stack)

A self-contained full-stack study planner built with **Node.js** (`node:http` + built-in `node:sqlite`) on the backend and **vanilla HTML, CSS, and ES Modules** on the frontend — zero external dependencies or build steps required.

## Quick Start

```bash
cd C:\Users\hp\.gemini\antigravity\scratch\exam-week-planner
npm start
```

Then open **http://localhost:3000** in your browser.

To run the automated backend & scheduling tests:

```bash
npm test
```

## Architecture

- `src/server.js` — Node.js HTTP server serving static frontend files (`public/`) and JSON REST API (`/api/*`)
- `src/db.js` — SQLite persistence (`data/planner.db`) via Node's built-in `node:sqlite`
- `src/plannerEngine.js` — Priority scoring, interval math, 7-day timetable generator, and date/time validation
- `public/index.html` — Semantic application shell
- `public/styles.css` — Nordic Indigo default theme + Interactive Theme Studio palettes (light/dark/auto)
- `public/app.js` — Interactive frontend connected to `/api/*`, guided tour, focus timer, and while-open reminders
- `tests/api.test.mjs` — End-to-end API and scheduling tests

## Browser Reminder Note

Browser notifications and timers only fire reliably while the planner page stays open in your browser. They cannot alert you if the tab/browser is closed or the device goes to sleep.

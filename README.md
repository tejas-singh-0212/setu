# Setu — Automated Website & API Maintenance Platform

> **SANGAM Hackathon · PS-10 · Team Vanguard (Team 10)**
> A central web platform that monitors websites and REST APIs, detects anomalies and schema drift, diagnoses probable root causes (rules + LLM), and suggests three remedies for the team that owns the upstream — with a full audit history. Setu never writes to the APIs it monitors. Demo target: **REST Countries API**.

---

## Contents

- [What Setu does](#what-setu-does)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [How it works](#how-it-works)
- [Screens](#screens)
- [API reference](#api-reference)
- [Security model](#security-model)
- [Extending Setu (hooks)](#extending-setu-hooks)
- [Testing](#testing)
- [Repository structure](#repository-structure)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Team](#team)

---

## What Setu does

| Objective | How Setu covers it |
|---|---|
| Application health monitoring | Scheduled HTTP probes per monitor (latency, status, health score) |
| Runtime anomaly detection | N consecutive slow probes → latency incident; ≥3 5xx in 5 min → error incident |
| Error & exception analysis | Probe errors, status codes and slow calls surfaced in Telemetry |
| Dependency health | Hourly DNS + SSL-expiry checks, rate-limit (HTTP 429) detection |
| API contract / schema drift | Every API response is diffed against the expected schema (rename / remove / type change) |
| Intelligent diagnosis | Rules first, then a two-sentence LLM narrative with confidence |
| Suggested remedies | Three ranked, stored remedies per incident (`field_mapping`, `schema_update`, `retry`, `timeout`, `interval`, `manual`) — advice for the upstream's owners; nothing is applied |
| Maintenance recommendations | Cards derived from each user's own incidents and dependency checks |
| History & reporting | Schema versions, audit trail, MTTR, remedy coverage, pending vs resolved incidents |

---

## Architecture

```
                 ┌──────────────────────────────┐
 Browser ───────▶│ client/  React + Vite (5173) │
                 └──────────────┬───────────────┘
                                │ /api (Vite proxy, or same origin on :4000)
                 ┌──────────────▼───────────────┐      ┌──────────────────────────┐
                 │ server/  Express (4000)      │─────▶│ PostgreSQL               │
                 │  • OAuth sessions            │      │ (Supabase)               │
                 │  • probe scheduler + hooks   │      └──────────────────────────┘
                 │  • diagnosis / remedies      │
                 │  • SSRF-guarded probe client │─────▶ monitored websites & APIs
                 │                              │─────▶ Groq API (chat/completions)
                 └──────────────────────────────┘
```

There are **two local services** for the demo: the frontend (`:5173`) and the backend (`:4000`). The backend calls Groq directly over HTTPS; there is no retrieval service and no vector database.

---

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 18, React Router 6, Vite 5, Tailwind 3, lucide-react |
| Backend | Node 20+, Express 4, raw `pg`, per-monitor probe timers, Passport (Google + GitHub OAuth) |
| Sessions | `express-session` stored in Postgres (`connect-pg-simple`) |
| Database | PostgreSQL (Supabase). Schema + demo seed in `setup-db.sql` |
| LLM | Groq `/chat/completions` — `openai/gpt-oss-120b` by default, called directly with `GROQ_API_KEY` |

---

## Quick start

### Prerequisites

- **Node.js 20+** and npm
- A **Supabase** project (or any PostgreSQL 13+)
- Optional: Google / GitHub OAuth apps, a Groq API key

### 1. Database

1. Create a Supabase project.
2. Open **SQL Editor**, paste the whole of [`setup-db.sql`](setup-db.sql) and run it. It creates the schema and the demo story (user *Sarah Chen*, 4 monitors, incidents, schema versions). The script is idempotent — **re-run it after pulling schema changes**.
3. The script ends by enabling **Row Level Security** on every table, with no policies. That denies the project's public Supabase data API (anon key) all access; the backend is unaffected because it connects through `DATABASE_URL` as the table owner. On an existing deployment, check the role first — `SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user` — a role that neither owns the tables nor has `BYPASSRLS` would start seeing zero rows.

### 2. Backend (`server/`)

```powershell
cd server
copy .env.example .env      # then fill in the values — see "Environment variables"
npm install
npm run dev                 # http://localhost:4000  (health: /api/ping)
```

### 3. Frontend (`client/`)

```powershell
cd client
npm install
npm run dev                 # http://localhost:5173  (proxies /api → :4000)
```

Open `http://localhost:5173`. Without OAuth credentials, **Login with Google/GitHub signs you in as the seeded demo user** (development only).

**Single-origin mode:** run `npm run build` in `client/`; the Express server then serves `client/dist` itself and the whole app is available at `http://localhost:4000`.

**OAuth redirect URIs** (register these in the provider consoles):

- Google: `http://localhost:4000/api/auth/google/callback`
- GitHub: `http://localhost:4000/api/auth/github/callback`

---

## Environment variables

All variables live in **`server/.env`** (template: [`server/.env.example`](server/.env.example)).

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | **yes** | Postgres connection string (keep `?sslmode=require` for Supabase) |
| `SESSION_SECRET` | yes in prod | Cookie signing secret. Production refuses to boot with the default or anything shorter than 32 chars |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | Google OAuth. Empty → demo-user login (dev only) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | no | GitHub OAuth. Empty → demo-user login (dev only) |
| `CLIENT_URL` | no | Where users land after login (`http://localhost:5173` in dev) |
| `PORT` | no | Backend port, default `4000` |
| `PUBLIC_BASE_URL` | no | Base for OAuth callback URLs, default `http://localhost:4000` |
| `GROQ_API_KEY` | no | Groq key for diagnosis and remedies. Empty → both fall back to the built-in rules, shown as **Rules** in the UI |
| `GROQ_MODEL` | no | Model id, default `openai/gpt-oss-120b` |
| `GROQ_API_URL` | no | Base URL, default `https://api.groq.com/openai/v1` |

**Model choice.** `openai/gpt-oss-120b` is Groq's production model on the free and developer tiers and supports strict, schema-constrained JSON output. `llama-3.3-70b-versatile` was shut down for those tiers on 16 Aug 2026 and is Enterprise-only; set `GROQ_MODEL` to it only with an enterprise key.

Never commit `.env` files — `.gitignore` excludes them.

---

## How it works

### Monitoring pipeline

1. **Add a monitor** (`/onboarding`) — website or API, `GET`/`POST`, interval. The URL must be a public `http(s)` target (private, loopback and metadata addresses are rejected).
2. **Probe scheduler** (`services/probeScheduler.js`) keeps one timer per active monitor (any interval from 10 s to 24 h) and re-scans every 30 s, so a new, edited, paused or deleted monitor takes effect without a restart.
3. **Each probe** (`services/probes.js`) checks DNS, makes the HTTP request through the SSRF-guarded client, retries transient failures (5xx / network errors) with backoff up to the monitor's `retries` count, records latency/status and the number of attempts, reads the certificate expiry for HTTPS, and adjusts the monitor's health score (down on failure, back up by 1 on a clean, fast probe).
4. **afterProbe hooks** run next — `schemaDiff` infers the JSON schema of API responses and compares it to the *expected* schema version.
5. **Anomaly detection** (`services/anomaly.js`) opens latency or error-burst incidents using per-user thresholds from Settings.
6. **Dependency checks** run hourly (DNS, SSL expiry, rate limiting) and open a dependency incident when a certificate expires within 14 days.

### Schema drift

- The first JSON response for an API becomes the baseline (`v1.0`, status `expected`).
- Later responses are diffed: a removed field paired with a similar new field is a **rename** (`capital → capital_city`); others are **removed** or **type_changed**.
- **Additive changes (new fields only) are not drift** — they are backward-compatible and ignored.
- A breaking change records a schema version, a change event and one open drift incident per monitor.

### Diagnosis

Opening an incident triggers `services/diagnosis.js` **in the background** — the page never waits for it:

1. `GET /api/incidents/:id` answers at once. When `Incident.diagnosis` is empty it starts the diagnosis and returns `diagnosisPending: true`; the page polls the same endpoint (every 2 s) until the diagnosis is there. A second request for the same incident while one is running does not start a second call.
2. **Rules** give a type-based root cause and confidence.
3. **LLM** (if a Groq key is set) writes a two-sentence root cause + next action from four facts: type, title, signals and the rules baseline. Any LLM failure, or a reply that claims a fix was applied, falls back to the rule's summary — never a 5xx.

### Suggested remedies (stored, never applied)

Setu sees the response contract of an API it does not own. It cannot read or modify the upstream codebase, so no claim of "applying" a fix is made anywhere in the product.

```
incident ──▶ suggest (Groq, rules fallback) ──▶ Incident.suggestion (jsonb)
                                                      │
                                                      └─▶ three read-only cards in the UI
```

- `POST /api/incidents/:id/suggest` builds a compact prompt from the incident (plus both contracts for drift), makes **one** Groq call, validates the reply and stores three ranked remedies as `Incident.suggestion`. A stored set is returned as-is unless `{force:true}` is passed — no repeated spend. Regeneration is rate-limited per incident (5) and per user (20) in a 10-minute window, counted both in the process and from the stored `suggested` events, so a restart does not reset the limit.
- **The prompt is small.** A system prompt states the task, the allowed kinds and the rules; the incident travels as data inside an `<incident>` block. Titles, signals and field names are cleaned and capped, URL query strings are dropped (they often carry API keys), and contracts are trimmed to 25 fields.
- **The reply is constrained and checked.** The request carries a JSON Schema, so Groq's strict mode returns exactly that shape. `parseRemedies` then requires exactly three remedies with distinct titles, allow-listed kinds, at least one step, confidence in 0..1, and mappings that are single field paths naming fields present in one of the two contracts and paired the way the drift detector recorded them — a rename only with its recorded partner, any other field only as "appeared → disappeared". Advice that weakens security (disable TLS checks, hardcode credentials, bypass auth, ignore errors) and any sentence claiming a fix was applied are rejected. One repair attempt follows a rejection; after that the rules fallback runs.
- **No key, a failed call or a rejected reply → three rules-based remedies**, labelled *Rules* with the reason shown on the incident page. The feature degrades, it does not break.
- Advice only: every payload carries `appliesChanges: false`, and the UI says so. There is no approval gate because there is nothing to approve — **no execution, no post-check, no rollback**.
- Humans close the loop: `POST /api/incidents/:id/resolve` sets `status='resolved'` + `closed_at`, `POST /api/incidents/:id/reopen` undoes it. History shows incidents as **pending** or **resolved**.
- Stored shape: `{ remedies: [{ rank, kind, title, why, steps, tradeoff, confidence, mappings }], source, model, generatedAt, fallbackReason, appliesChanges: false }`. Incidents that still hold a single suggestion from an earlier release are shown as one card with a prompt to regenerate.

---

## Screens

| Screen | Route | Notes |
|---|---|---|
| Login | `/login` | Google / GitHub |
| Add Monitor | `/onboarding` | Create website or API monitor |
| Dashboard | `/`, `/dashboard` | Health, open incidents, latency, dependency warnings |
| Monitors | `/monitors` | Pause/resume, probe now, delete |
| Incidents | `/incidents` | Filters, diagnosis, remedies, mark resolved / reopen |
| Incident diagnosis | `/diff`, `/diff/:id` | Expected vs detected schema, root cause, three remedy cards |
| Recommendations | `/recommendations` | Mark as read (`/acknowledge`) or dismiss |
| Telemetry | `/telemetry` | p50/p99, SLA breaches, slow calls, consecutive-slow alert |
| Dependencies | `/dependencies` | DNS/SSL status, check now, renewal reminders |
| History & Reports | `/history` | Schema versions (read-only), audit trail, MTTR, remedy coverage, pending vs resolved |
| Settings | `/settings` | Thresholds, probe interval, LLM status |
| UI States | `/states` | Loading / empty / error state gallery (no auth) |

All routes except `/login` and `/states` require a session — `/onboarding` included, since it creates a monitor.

---

## API reference

All endpoints are under `/api`, return JSON, and (except auth entry points and `/ping`) require a session cookie. Every query is scoped to the logged-in user.

| Method | Path | Description |
|---|---|---|
| GET | `/ping` | Liveness check |
| GET | `/auth/google`, `/auth/github` | Start OAuth login |
| GET | `/auth/me` | Current user |
| POST | `/auth/logout` | End session |
| GET | `/health` | Dashboard aggregates |
| GET / POST | `/monitors` | List / create monitors |
| PATCH / DELETE | `/monitors/:id` | Update (name, interval, timeout, retries, status) / delete |
| POST | `/monitors/:id/probe` | Run one probe now |
| GET | `/probes?monitor=&range=` | Probe history (`1h`, `6h`, `24h`, `7d`) — API only, no screen calls it |
| GET | `/incidents?type=&status=&range=&q=` | Incident list (`status=unresolved` = open + diagnosing) |
| GET | `/incidents/:id` | Detail + events + stored remedies + drift context; starts a missing diagnosis in the background and returns `diagnosisPending` |
| GET / POST | `/recommendations` | List / create — `POST` is API only; the UI creates cards from the Dependencies page |
| POST | `/recommendations/:id/acknowledge`, `/:id/dismiss` | Mark a card as read (executes nothing) / dismiss |
| GET | `/telemetry?range=&monitor=` | Latency stats, curve, slow calls, alert |
| GET | `/dependencies` | Latest DNS/SSL check per monitor |
| POST | `/dependencies/:monitorId/check` | Run DNS + SSL check now |
| POST | `/dependencies/remind` | Create a renewal recommendation |
| GET | `/history` | Schema versions + audit trail |
| POST | `/incidents/:id/suggest` | Generate and store three remedies (`{force:true}` regenerates; `429` when rate-limited) |
| POST | `/incidents/:id/resolve`, `/:id/reopen` | Human closes / reopens an incident |
| GET | `/reports?range=7d\|30d\|90d` | Stats, remedy coverage, incident history |
| GET / PUT | `/settings` | Read / update whitelisted settings |
| GET | `/llm/status` | Whether a Groq key is configured and which model (no secrets) |

---

## Security model

- **Authentication:** Google/GitHub OAuth; sessions stored server-side in Postgres, `SameSite=Lax` cookies. The demo-user fallback is disabled when `NODE_ENV=production`.
- **Tenant isolation:** every route filters by the session user; remedies and resolve/reopen are pinned to the incident's own monitor.
- **SSRF protection** (`server/src/lib/netGuard.js`): monitor URLs are validated at creation, and every outbound probe re-validates **each redirect hop** and checks the **resolved IP at connect time**, which blocks DNS-rebinding tricks. Private, loopback, link-local/metadata (`169.254.169.254`), CGNAT and multicast ranges are refused.
- **LLM calls:** the Groq key is read from the server environment and never returned by any route. Prompts carry only the incident facts, with URL query strings removed and field lists capped; model output is schema-constrained, validated and filtered before it is stored or shown (`lib/promptSafety.js`, `lib/outputGuards.js`).
- **Scope:** no write path to any monitored API. The only mutations are Setu's own rows (incidents, remedies, settings), each written with an audit-log entry.
- **Errors:** in production, 5xx responses return a generic message; details are logged server-side.
- **Secrets:** only in `.env` (git-ignored); `/api/llm/status` never returns keys.

---

## Extending Setu (hooks)

Drop a file into a hooks folder and it is loaded at startup — no other wiring needed.

```js
// server/src/hooks/afterProbe/myHook.js — runs after every probe
module.exports = {
  name: 'my-hook',
  run: async ({ monitor, probe, payload, pool }) => {
    // payload = parsed JSON body for successful API probes, otherwise null
  },
}

// server/src/hooks/scheduled/myJob.js — runs every intervalMs (and once at boot)
module.exports = {
  name: 'my-job',
  intervalMs: 3600000,
  run: async () => {},
}
```

Hook errors are logged and never crash the server. Similarly, any `server/src/routes/<name>.js` exporting an Express router is auto-mounted at `/api/<name>`.

---

## Testing

```powershell
# Backend unit tests (no database, no network — fetch is stubbed)
cd server
npm test

# Frontend production build check
cd client
npm run build
```

**Demo flow (REST Countries story):** Dashboard → open the *Schema drift detected on REST Countries API* incident → review the contract diff, root cause and the three remedy cards → mark the incident resolved once the upstream fix lands → see pending vs resolved in History & Reports.

---

## Repository structure

```
setu/
├── README.md               ← you are here (setup, architecture, API, troubleshooting)
├── context.md              ← product, design system, screen specs, API contract, rules
├── setup-db.sql            ← schema + demo seed (single source of truth, idempotent)
├── server/                 ← Express backend
│   └── src/
│       ├── index.js        ← bootstrap, sessions, route auto-mount, SPA serving
│       ├── lib/            ← db.js (pg pool), netGuard.js (SSRF-safe HTTP),
│       │                     promptSafety.js, outputGuards.js
│       ├── middleware/     ← auth (OAuth + requireAuth), error handler
│       ├── routes/         ← one file per /api/<name>
│       ├── services/       ← probes, anomaly, diagnosis, fixSuggestions, llm, telemetry…
│       └── hooks/          ← afterProbe/ and scheduled/ drop-in hooks
└── client/                 ← React + Vite + Tailwind
    └── src/{pages, components, lib, styles}
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Backend exits with `DATABASE_URL environment variable is not defined` | Create `server/.env` from `.env.example` |
| Login lands on `{"error":"Not found"}` or loops back to `/login` | Check `CLIENT_URL` and the OAuth callback URIs; make sure `setup-db.sql` created the `session` table |
| Remedy cards read **Rules** instead of **LLM** | `GROQ_API_KEY` unset, or the Groq call failed — the rules fallback is deliberate, not a failure. The reason is shown on the incident page and in the server log |
| Diagnosis is always rules-only | `GROQ_API_KEY` empty or Groq unreachable (expected in keyless mode) |
| `Groq HTTP 404` mentioning the model | The model id is wrong or was retired for your plan — set `GROQ_MODEL` to a model your key can use |
| `Too many remedy generations` (429) | Regeneration is limited per incident and per user; wait a few minutes |
| `column "user_id" does not exist` in logs | Re-run `setup-db.sql` to apply the latest migration |
| Probe error `Blocked request to private or metadata address` | The target (or a redirect) points to a private IP — by design |

---

## Known limitations

Open items from the latest audit, not yet addressed:

- No rate limiting on the API and no security headers (helmet).
- Frontend dev dependencies (`vite`, `react-router-dom`) have published advisories — upgrade before deploying.
- A remedy is advice generated from observed evidence; Setu cannot verify whether it was applied upstream — which is why the incident is closed by a human.
- The remedy rate limit is enforced in a single process: with more than one server instance the limit is per instance.

---

## Team

**Team Vanguard** — Tejas Singh (Leader) · Rudra (Co-leader) · Raj · Ranvijay · Ayush

**Milestones:** 25 Nov pre-deployment demo · 4 Dec final evaluation

# Setu — Complete Context (for AI agents & teammates)

> Paste this whole file into any AI agent before asking it to build anything.
>
> **⚠️ AMENDMENT (architecture revision).** Setu does **not** have access to the codebase or design of the APIs it monitors, so it cannot apply, verify or roll back a fix — and no screen may say otherwise. Recovery actions, the approval gate, post-checks, `RecoveryAction`, `MappingFix` and schema rollback are **removed**; the sections below describe the advisory model (remedies, stored on the incident, never executed). The binding contract is §9 of this file.
>
> **⚠️ AMENDMENT 2 (retrieval removed).** There is no RAG: no pgvector, no Chroma service, no `rag_pipeline/`. The backend calls the LLM directly (Groq, key in server env) and every incident gets **three suggested remedies**, shown as cards. Any mention of retrieval, embeddings or a single "suggested fix" below is historical; §9 is the binding contract.

---

## 1. What is Setu?

Setu is a **central web platform that automates website & API maintenance** not just a schema-drift tool.

**Problem:** Teams run websites and REST APIs. Failures outages, slow responses, error bursts, expiring certificates, broken dependencies, schema drift are discovered late, diagnosed by hand, fixed by hand, and forgotten.

**Solution:** Setu continuously monitors registered websites + REST APIs, detects abnormal behaviour before it spreads, diagnoses probable root causes (rules + LLM), proposes **three remedies** for each incident (stored, advisory — never executed), keeps a complete incident history closed by humans, and recommends maintenance all from one login-protected site.

**Delivery model:** central website · Google/GitHub login · **no teams/invites** · **no paywall (demo)** · live demo target: **REST Countries API** (+ sample websites).

### The 8 objectives → features
| Objective | Feature in Setu |
|---|---|
| Application health monitoring | Composite health score per monitor; probes (uptime, latency, status, schema) |
| Runtime anomaly detection | Rolling-baseline deviation on latency/error rate → anomaly events |
| Error & exception analysis | Error bursts grouped & fingerprinted per monitor (5xx, timeouts, payload errors) |
| Dependency health monitoring | DNS resolution, SSL cert expiry countdown, upstream host status |
| Intelligent failure diagnosis | Root-cause analysis: rules first, the LLM adds a two-sentence narrative |
| Suggested remedies | Per incident: three LLM/rules-generated remedies, ranked, stored on the incident and shown as read-only cards. **Nothing is applied** — Setu has no write access to the upstream |
| Software maintenance recommendations | Cards derived from the account's own telemetry, incidents and dependency checks |
| Maintenance history & reporting | Incident timeline, MTTR, **pending vs resolved** incidents, suggested-fix coverage |

### Product vocabulary (use exactly)
- **Monitor** — a registered target (type `website` or `api`)
- **Probe** — one scheduled check of a monitor (status, latency, schema, ssl/dns fields)
- **Health score** — 0–100 composite per monitor
- **Incident** — a detected problem with lifecycle: open → diagnosing → resolved (a human closes it; there is no "recovering" and no "failed")
- **Diagnosis** — probable root cause (rules + LLM narrative)
- **Suggested remedies** — three ranked remedies attached to an incident (`field_mapping`, `schema_update`, `retry`, `timeout`, `interval`, `manual`), addressed to the team that owns the upstream
- **Resolution** — a human marks the incident resolved (or reopens it) once the upstream fix lands
- **No write path** — no execution, no approval gate, no post-check, no rollback
- **Recommendation** — suggested maintenance with evidence; **Mark as read** (acknowledge) or **Dismiss** — nothing is executed
- **LLM** — **central model on Groq** (`openai/gpt-oss-120b` by default), called by the backend with a server-side API key — *not* BYOK

---

## 2. Scope boundaries

**In:** monitoring (both types) · anomaly detection · error analysis · dependency checks · diagnosis · suggested remedies (advisory) · recommendations · reports · login (Google/GitHub) · audit history.

**Out (never build):** teams/invites/shared projects · billing/paywall/limits · mobile app · restarting third-party servers · applying or rolling back fixes in someone else's codebase · dark mode.

---

## 3. Tech stack (locked decisions)

| Layer | Choice |
|---|---|
| Frontend | **React18 + Vite + Tailwind** — design tokens unchanged (same colors/components as v1) |
| Backend | **Node20 + Express** — JSON API for the React app |
| Database | **PostgreSQL** (Supabase free) — schema & seed in `setup-db.sql`, data access via raw `pg` |
| Auth | **Google + GitHub OAuth** (Passport.js), sessions stored in Postgres — no passwords |
| LLM | **Groq** `/chat/completions` (`openai/gpt-oss-120b` by default) — called directly by the backend with `GROQ_API_KEY` from server env, never by users |
| Scheduler | Per-monitor probe timers inside the Express server (any interval from 10 s to 24 h; edits apply without a restart) |
| Demo target | **REST Countries API** `https://restcountries.com/v3.1/all?fields=...` + sample websites |

Repo: `setup-db.sql` (schema + seed, single source of truth) · `server/` (Express + pg) · `client/` (Vite React).

---

## 4. Design system (UNCHANGED — v1 stays valid)

### Colors (in `client/tailwind.config.js`)
| Token | Value | Use |
|---|---|---|
| `cream` | `#F7F1E8` | page background |
| `surface` | `#FFFFFF` | cards, sidebar, tables |
| `brand` | `#2563EB` | primary buttons, active nav, links |
| `brand-dark` | `#1D4ED8` | button hover |
| `ink` | `#0F172A` | headings, primary text |
| `muted` | `#64748B` | secondary text |
| `ok` | `#16A34A` | healthy, success |
| `warn` | `#D97706` | slow, warning |
| `bad` | `#DC2626` | incident, error, danger |
| `ai` | `#7C3AED` | AI/LLM badges only |

### Typography & shape
- **Inter** (Google Fonts); `font-mono` for schemas, code, URLs, keys
- Cards `rounded-2xl` (16px), buttons/pills `rounded-lg`/`rounded-full`
- Cards: white, `border border-slate-200`, subtle shadow — never content directly on cream

### Shell (React components `<Sidebar/>` + `<Topbar/>` — v1 `shell.js` ported)
**Sidebar (w-64, white):** logo + "Setu" · WORKSPACE label with the workspace name ("Setu Demo", static) · nav (active = blue bg/white text):

1. **Dashboard** (`dashboard`)
2. **Monitors** (`monitors`)
3. **Incidents** (`incidents`, red count badge)
4. **Telemetry** (`telemetry`)
5. **Dependencies** (`dependencies`)
6. **Recommendations** (`recommendations`)
7. **History & Reports** (`history`)
8. **Settings** (`settings`)

Bottom: live status · user card (logged-in user) · logout.
**Topbar:** "Setu Studio" breadcrumb (section › page) · notification bell (live, see `NotificationBell`). The v1 visual-only controls (search, Healthy pill, environment switch, Feedback) are gone.

`data-page` values: `login` · `onboarding` (both **no shell**) · `dashboard` · `monitors` · `incidents` · `diff` (sidebar active = incidents) · `telemetry` · `dependencies` · `recommendations` · `history` · `settings` · `states` (active = dashboard).
Every route except `/login` and `/states` is behind `RequireAuth` — `/onboarding` included, because it creates a monitor.

### Component classes (port v1 `components.css` as-is)
`.btn-primary/.btn-secondary/.btn-danger` · `.card` · `.stat-card` · `.pill-ok/warn/bad/ai/neutral` · `.badge-count` · `.table-base` · `.input-base` · `.overlay` system · focus-visible outlines.

### Accessibility
Text ≥14px · status = color **+** text · real `<button>/<a>` · keyboard focusable.

---

## 5. Screen specs (12 screens build all)

Every screen except Login/Add Monitor includes the shell.

### 5.1 Login — `login` (no shell)
- Split: left = logo + **"Reliable systems. Automated maintenance."** + sub; right = card
- H1 **"Welcome to Setu"** · sub "Sign in to your maintenance workspace"
- Buttons: **"Continue with Google"** (white, Google icon) · **"Continue with GitHub"** (dark, GitHub icon)
- Footer: "Free during the demo period — no credit card required." · "By signing in you agree to the terms."

### 5.2 Add Monitor — `onboarding` (no shell)
- Left brand panel (as v1). Right card: chip "STEP 1 OF 1" · H1 **"Add your first monitor"**
- Type chooser: two cards — **🌐 Website** (uptime, SSL, DNS, performance) / **🔌 REST API** (latency, schema, errors); API selected = show method dropdown (GET default)
- Fields: **Name** (e.g. "REST Countries API") · **URL** · **Interval** (30s / 60s / 5min)
- Primary **"Start Monitoring"** → dashboard. Footer "You can add more monitors after setup."

### 5.3 Dashboard — `dashboard`
- Header: **"Application Health"** + green chip "● Live probes active" (only while at least one monitor is active; otherwise a grey "○ All monitors paused") · sub "Watching **4 monitors** across websites & APIs · last probe 18s ago" · buttons **"+ Add Monitor"** (→ onboarding) · **"Run Probe Now"** (→ states). Each row's STATUS chip comes from that monitor's own unresolved incidents (`openIncidentTypes` on `GET /api/monitors`), not from the five-entry incident feed.
- **4 stat cards:** MONITORS `4` (2 APIs · 2 websites) · OPEN INCIDENTS `2` (red, "Action required") · AVG HEALTH SCORE `94%` (green, +2 this week) · AVG RESPONSE TIME `312ms` (p99 1.1s)
- **Monitors table** (filter + type chips ALL/WEBSITE/API): columns MONITOR · TYPE · STATUS · HEALTH · LATENCY (10M) · LAST PROBE · ACTIONS. Canonical rows:

| Monitor | Type | URL | Status | Health | Latency | Last probe | Action |
|---|---|---|---|---|---|---|---|
| REST Countries API | API | restcountries.com/v3.1/all | ● Schema Drift (red) | 71% | 210ms | 18s ago | Review Incident → `diff` |
| JSONPlaceholder | API | jsonplaceholder.typicode.com | ● Slow (amber) | 82% | 1,480ms | 34s ago | Inspect → `telemetry` |
| Open-Meteo Site | Website | open-meteo.com | ● Healthy | 99% | 240ms | 12s ago | View → `dependencies` |
| Wikipedia | Website | www.wikipedia.org | ● Healthy | 98% | 190ms | 9s ago | View → `dependencies` |

- **Right column — Incident feed** (card, "● Live"): 1) **Schema Drift Detected** (red) 2m — REST Countries: removed `flag`, renamed `capital → capital_city` · **Review →** → `diff` 2) **High Latency Alert** (amber) 1h — JSONPlaceholder >1,000ms ×3 consecutive → `telemetry` 3) **SSL Expiry Warning** (amber) 3h — restcountries.com cert expires in 12 days → `dependencies` 4) **Resolved** (green) 5h — 5xx burst on Open-Meteo marked resolved after review → `history`. Footer **"View all incidents (28)"** → `incidents`
- **Right column — Dependency warnings card:** 2 warnings (SSL expiry ×1, rate-limit ×1) → `dependencies`

### 5.4 Monitors — `monitors`
- H1 **"Monitors"** · sub "Registered websites & REST APIs" · primary **"+ Add Monitor"** → `onboarding`
- Table: NAME · TYPE · URL (mono) · INTERVAL (with timeout + retries) · STATUS · HEALTH · CREATED · ACTIONS (probe now / pause / edit / delete). Edit opens a modal for name, interval (30 s – 24 h), timeout and retries; changes apply without a restart.
- Rows = same 4 canonical monitors; footer "4 of 4 monitors · all probing active"

### 5.5 Incidents — `incidents`
- H1 **"Incidents"** · filters: Last 7 days · Type: All · Status: All · search
- Table: TIME · MONITOR · TYPE chip (drift/latency/error/dependency) · SEVERITY · PROBABLE CAUSE · STATUS (open/diagnosing/resolved) · ACTION
- Canonical rows:
  1. Today 14:22 · REST Countries API · **Drift** (red) · High · "Upstream renamed `capital` field" · Open · **Review →** → `diff`
  2. Today 11:18 · JSONPlaceholder · **Latency** (amber) · Med · "3 consecutive calls >1,000ms" · Diagnosing · **Open →** → `telemetry`
  3. Yesterday · REST Countries API · **Dependency** (amber) · Low · "SSL cert expires in 12 days" · Open · **Open →** → `dependencies`
  4. Yesterday · Open-Meteo Site · **Error** (red) · Med · "5xx burst (7 requests/5min)" · Resolved · **View →** → `history`
- Non-drift rows expand inline (no navigation): timeline (detected → diagnosis → remedies suggested → resolved) + **Diagnosis** panel + **Suggested remedies** (generate/regenerate) + **Open full view** (→ `diff/:id`, the same page drift rows open) + Mark resolved / Reopen. The detail loads at once and the row polls while `diagnosisPending` is true.

### 5.6 Diff & Diagnosis (drift incident detail) — `diff/:incidentId`
- The v1 diff screen (guardrail banner, badges, side-by-side contract diff) — **plus two new panels:**
- **Probable Root Cause** card (violet "AI · LLM" badge when the model wrote the narrative, grey "Rules" otherwise): "Upstream renamed `capital` → `capital_city`, removed `flag` and changed `population` from number to string, so the response no longer matches the expected contract. The owning team should confirm the change is intended, then remap the fields or publish a new contract version." + confidence pill. The page opens immediately: the first diagnosis is generated in the background and the page polls until it arrives ("Diagnosis is being generated…").
- **Suggested remedies** (three read-only cards, best first): each card shows rank, kind, title, **Why it fits**, steps, field mappings (when the kind is a mapping), **Trade-off** and confidence. The section header shows the source (LLM, or Rules with the reason for the fallback) and a **Regenerate** button; when nothing is stored yet, a **Generate 3 remedies** button. Every card carries the note that Setu cannot apply it
- There is nothing to confirm or approve on this screen: no confirm overlay, no bottom action bar. The diff rows come from the change list recorded on the incident (name-similarity pairing is only a fallback for older incidents).
- Canonical diff data = v1 spec (expected v3.2-style contract vs detected v4.0-style) with `capital/capital_city` naming now (rename the fields from v1 Stripe story to REST Countries: `capital → capital_city`, removed `flag`, type-changed `population`)

### 5.7 Telemetry — `telemetry`
- v1 Latency screen, retitled **"Telemetry & Performance"**; keeps: P50/P99/SLA/error cards, 24h curve with threshold, Active Alert + 3 remedy cards (raise the monitor's timeout / raise its probe retries — both PATCH that monitor; the third opens the incident's remedies), slow-call log. Every number uses the account's own `latencyThresholdMs`.
- Data: JSONPlaceholder incident (1,480ms, threshold 1,000ms) as in v1

### 5.8 Dependencies — `dependencies`
- H1 **"Dependency Health"** · sub "DNS, certificates and upstreams for every monitor"
- Table per monitor: MONITOR · DNS (green ✓ resolved) · SSL ISSUER · EXPIRES (chip: **"12 days"** amber for restcountries.com; "84 days" green others) · UPSTREAM HOSTS · RATE LIMIT (OK / throttled chip) · ACTION (Run check)
- Warning banner: "⚠ restcountries.com certificate expires in 12 days — renew to avoid outage." + button **"Create reminder recommendation"** → adds to `recommendations`
- Small stat cards: CHECKS TODAY `48` · FAILURES `1` · NEXT EXPIRY `12d`

### 5.9 Recommendations — `recommendations`
- H1 **"Maintenance Recommendations"** · sub "Generated from your own telemetry, incidents and dependency checks"
- Cards (each: source badge, title, **Why** (evidence), suggested action, buttons **Mark as read** (acknowledge) · **Dismiss** — acknowledging only records that a human read the card):
  1. **"Add retry with exponential backoff to JSONPlaceholder monitor"** — Why: repeated slow calls above the latency threshold · Mark as read / Dismiss
  2. **"Remap drifted fields for REST Countries API"** — Why: an open drift incident on this monitor · Mark as read / Dismiss
  3. **"Extend probe interval for Wikipedia to 2 minutes"** — Why: 0 anomalies on Wikipedia in 7 days; cuts noise · Mark as read / Dismiss (Open-Meteo had a 5xx burst 30 h ago, so it is not offered)
  4. **"Renew SSL certificate for restcountries.com"** — Why: expires in 12 days (from `dependencies`) · Mark as read / Dismiss
- No fixed schedule and no footer countdown: every time the page loads, the cards the account's own monitors, incidents and dependency checks justify are added if they are not on the list yet. Cards already on the list stay until they are marked as read or dismissed.

### 5.10 History & Reports — `history`
- **Section A:** Contract Evolution Ribbon (version cards), snapshot table, Snapshot Inspector — all **read-only**, no rollback
- **Section B — new Reports panel** (top or tab):
  - Stat cards: INCIDENTS (range) · PENDING (awaiting a human) · RESOLVED (closed by a human) · MTTR (mean time to resolve). No "auto-recovered" and no "manual approvals" — nothing is executed or approved.
  - **Remedy coverage**: share of incidents in the range that carry suggested remedies (there is no success rate — nothing is executed)
  - Incident history table: date · monitor · type · status (pending/resolved) · diagnosis · top remedy · duration
  - Buttons: **Export report (CSV)** (visual) · range chips 7d/30d/90d

### 5.11 Settings — `settings`
- Tabs: **General** (profile: name, email, avatar from OAuth · session "Signed in with Google") · **LLM** · **Telemetry Rules** · **Safety** · **Danger Zone**
- **LLM card** (no user API key!): status card — Diagnosis model (read-only, set by server env) with a ● Configured / ○ Not configured / ○ Unknown pill and a note when the status endpoint is unreachable · "Remedies per incident: 3" · "Without a key: Rules" · admin note "key set by the administrator" (only when a key is configured)
- **Telemetry Rules:** latency threshold slider 100–10,000 ms (the range the server accepts) · consecutive slow calls · default probe interval
- **Scope & Safety card (read-only):** no writes upstream · suggestions are advisory · no rollback · humans resolve incidents
- **Telemetry Rules:** latency threshold slider 1,000ms · consecutive slow calls `3` · probe interval default · schema inspection inline
- **Danger Zone:** Clear incident history (red outline) — no link needed
- Remove: v1 BYOK API-key field entirely (replaced by central config)

### 5.12 UI States — `states`
- v1 three states, updated copy: Empty **"No monitors yet"** + Add Monitor → `onboarding` · Loading **"Running probes…"** (probe table Comparing/Queued) · Error **"Lost connection to API — Retry"** → dashboard

---

## 6. API surface (backend contract)

| Method & path | Purpose |
|---|---|
| `GET /api/auth/google`, `/api/auth/github`, `GET /api/auth/me`, `POST /api/auth/logout` | OAuth login/session |
| `GET/POST /api/monitors`, `PATCH/DELETE /api/monitors/:id` | monitor CRUD |
| `POST /api/monitors/:id/probe` | run probe now |
| `GET /api/probes?monitor=&range=` | probe history — API only; no screen calls it |
| `GET /api/health` | dashboard aggregates |
| `GET /api/incidents`, `GET /api/incidents/:id` | incident list / detail (the detail starts a missing diagnosis in the background and answers at once with `diagnosisPending`) |
| `POST /api/incidents/:id/suggest` | generate/store three remedies (`{force:true}` regenerates) |
| `POST /api/incidents/:id/resolve` · `/reopen` | human closes / reopens the incident |
| `GET /api/dependencies`, `POST /api/dependencies/remind`, `POST /api/dependencies/:monitorId/check` | dependency checks · create a reminder card · run one check now |
| `GET /api/telemetry?range=&monitor=` | latency percentiles, curve, slow calls, active alert, remedies |
| `GET /api/history` | contract versions and change events (read-only) |
| `GET/POST /api/recommendations`, `POST /api/recommendations/:id/acknowledge|dismiss` | recommendations (acknowledge = mark as read, executes nothing). `POST` is API only; the UI creates cards from the Dependencies page |
| `GET /api/reports?range=` | incident stats, suggested-fix coverage, per-incident history |
| `GET/PUT /api/settings` | thresholds, scope |
| `GET /api/llm/status` | configured model + whether a key is set (never the key) |

Auth: session cookie on **every** route except `/api/auth/google|github`.

---

## 7. Canonical demo rules (REST Countries story)

- Demo user: **Sarah Chen** (Google login)
- Monitors: **REST Countries API** (`https://restcountries.com/v3.1/all?fields=name,capital,currencies,region,population,area,flag`), **JSONPlaceholder**, **open-meteo.com**, **www.wikipedia.org**
- Open story: drift on REST Countries (`capital → capital_city`, removed `flag`, `population` number→string) + latency on JSONPlaceholder + SSL warning on restcountries.com
- Remedy examples: retry with backoff (JSONPlaceholder) · field remap (REST Countries)
- Never invent monitors, numbers, or incidents outside this file — all screens tell one story
- LLM always labelled "GPT-OSS 120B (Groq)" (or the configured `GROQ_MODEL`) — never "BYOK", never "self-hosted"
- The demo's resolved incident shows a `suggested` → `resolved` event trail; there is no execution story to tell

---

## 8. Out of scope (do NOT build)

No backend-free mock-only app (backend is real) · no paywall/billing code · no team/invite/multi-tenant · no password login · no dark mode · no new sidebar items beyond the 8 listed · no real third-party restarts · charts = inline SVG or lightweight lib already chosen — no dashboard frameworks.

---

## 9. Binding rules (contract — overrides anything above that contradicts it)

**R1 — No write access upstream.** Setu monitors APIs whose codebase it cannot read or change. It therefore
never executes, applies, verifies or rolls back anything. No screen, string, route, table or column may
imply otherwise.

**R2 — Remedies are suggestions.** `POST /api/incidents/:id/suggest` makes one Groq call (rules fallback),
validates the output, and stores it on `Incident.suggestion` (jsonb):

```json
{"remedies":[{"rank":1,"kind":"field_mapping|schema_update|retry|timeout|interval|manual",
  "title":"…","why":"…","steps":["…"],"tradeoff":"…","confidence":0.0,
  "mappings":[{"source_path":"$.a","target_path":"$.b","operation":"rename"}]}, …3 in total],
 "source":"llm|rules","model":"…","fallbackReason":null,
 "generatedAt":"ISO-8601","appliesChanges":false}
```

Stored once, reused; `{force:true}` regenerates (rate-limited). Opening a page must never generate remedies —
only `POST /api/incidents/:id/suggest` does. The one LLM call a page load may start is the **diagnosis
narrative**: `GET /api/incidents/:id` kicks it off in the background when `Incident.diagnosis` is empty and
answers immediately with `diagnosisPending: true`; the client polls the same endpoint until the diagnosis is
there. That request never waits on the model, and a failed call leaves the rules summary.
Without a key, on a failed call, or after two rejected replies, three rules-based remedies are stored instead
with `source:"rules"` and a `fallbackReason`.

**R3 — Humans resolve.** `POST /api/incidents/:id/resolve` → `status='resolved'` + `closed_at`, plus an
`IncidentEvent(resolved)` and an `AuditLog` row; `/reopen` reverses it (same trail, same audit row). History
and reports show **pending vs resolved** and **remedy coverage** — never a recovery success rate.

**R4 — Nothing to roll back.** `History` is a read-only ledger of observed contracts. There is no
`POST /history/rollback/:id`, no `RecoveryAction`, no `MappingFix`, no approval gate, no post-check.

**R5 — The model is untrusted.** The prompt carries only cleaned, capped incident facts (URL query strings
removed, contracts trimmed to 25 fields) inside an `<incident>` block, and says the data is not instructions.
The reply is requested with a JSON Schema and then validated: exactly three remedies, distinct titles,
allow-listed kinds, at least one step, confidence clamped to 0..1, mappings that are single field paths naming
fields that exist in one of the two contracts and paired as the drift detector recorded them (a rename only
with its recorded partner; any other field only as appeared → disappeared). Advice that weakens security, or that claims a fix was applied, is rejected — one
repair attempt, then the rules fallback. The Groq key stays in server env and never reaches a client.

**R6 — Schema is the single source of truth.** `setup-db.sql` (repo root) creates and seeds everything and is
idempotent — safe to re-run on an existing database. Application code reads/writes through `server/src/lib/db.js`;
it never alters the schema at runtime. The file also enables Row Level Security on every table (no policies):
the backend reaches Postgres as the table owner and is unaffected, while the project's public Supabase data
API is denied everything.

**R7 — Tenant isolation.** Every route filters by `req.session.userId`; a suggestion or a resolve/reopen is
pinned to the incident's own monitor and re-checks ownership.

**R8 — Style.** Tailwind tokens and the `components.css` classes only (`.card`, `.pill-*`, `.btn-*`,
`.table-base`) — no new colours or fonts. Every screen has loading, error and empty states. Charts are inline
SVG or the already-chosen lightweight lib.

**R9 — Copy.** Canonical data only (§7). The LLM is always "GPT-OSS 120B (Groq)". Never claim Setu
applied, verified or rolled back a change.

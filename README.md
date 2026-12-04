# Setu

Setu watches websites and REST APIs for you. It probes them on a schedule, notices when something breaks (slow responses, a burst of errors, an expiring certificate) or when an API quietly changes the shape of its response, works out the probable cause, and suggests three ranked fixes for the team that owns the upstream.

Setu never writes to the APIs it monitors. Everything it suggests is advice, and a person closes the incident.

## What it does

- **Monitoring.** One scheduled probe per monitor records latency, status code, DNS and certificate expiry, and keeps a health score for the monitor.
- **Anomalies.** A run of slow probes opens a latency incident; three or more 5xx in five minutes opens an error incident. Thresholds are per user.
- **Schema drift.** Every API response is compared with the expected contract. A renamed, removed or retyped field opens one drift incident for that monitor. New fields on their own are not drift.
- **Dependencies.** An hourly check covers DNS, certificate expiry and rate limiting.
- **Diagnosis.** A rule gives the root cause and a confidence score. With a Groq key set, the LLM adds a two-sentence narrative.
- **Remedies.** Three ranked, read-only cards per incident: map a field, publish a new contract, retry with backoff, and so on. They are stored on the incident and never applied.
- **History.** Schema versions, an audit trail, MTTR and how many incidents have remedies.

## Architecture

```
Browser ──▶ client/   React + Vite (:5173)
                │  /api
                ▼
            server/   Express (:4000)
                ├── probe scheduler ─────▶ monitored sites and APIs
                ├── diagnosis, remedies ─▶ Groq
                └── sessions and data ───▶ PostgreSQL (Supabase)
```

In development the frontend runs on `:5173` and proxies `/api` to the backend on `:4000`. After `npm run build` in `client/`, Express serves the built app itself, so everything runs on one origin.

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 18, React Router 6, Vite 5, Tailwind 3 |
| Backend | Node 20+, Express 4, raw `pg`, Passport (Google and GitHub) |
| Sessions | `express-session` stored in Postgres (`connect-pg-simple`) |
| Database | PostgreSQL (Supabase). Schema and demo data in `setup-db.sql` |
| LLM | Groq `/chat/completions`, `openai/gpt-oss-120b` by default |

## Quick start

You need Node 20+ and a Supabase project (any PostgreSQL 13+ works).

**1. Database.** Open the Supabase SQL Editor, paste all of [`setup-db.sql`](setup-db.sql) and run it. It creates the tables and a demo account (Sarah Chen, four monitors, a few incidents). The script is idempotent, so re-run it whenever the schema changes.

It also turns on Row Level Security for every table, with no policies. That locks the project's public data API out of the data. The backend is unaffected because it connects as the table owner; on another Postgres, make sure its role owns the tables or has `BYPASSRLS` (`SELECT current_user, rolbypassrls FROM pg_roles WHERE rolname = current_user`), otherwise it will see zero rows.

**2. Backend.**

```bash
cd server
cp .env.example .env      # then fill in the values
npm install
npm run dev               # http://localhost:4000
```

**3. Frontend.**

```bash
cd client
npm install
npm run dev               # http://localhost:5173
```

Open http://localhost:5173. Without OAuth credentials the Google and GitHub buttons sign you in as the demo user, which only works outside production. To run everything on one port, build the client and open http://localhost:4000.

If you set up OAuth, register these callback URLs:

- Google: `http://localhost:4000/api/auth/google/callback`
- GitHub: `http://localhost:4000/api/auth/github/callback`

## Environment variables

All of them live in `server/.env`; `server/.env.example` is the template.

| Variable | Required | What it does |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string (keep `?sslmode=require` for Supabase) |
| `SESSION_SECRET` | in production | Cookie signing secret, at least 32 characters |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | Google OAuth; empty means demo login |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | no | GitHub OAuth; empty means demo login |
| `GROQ_API_KEY` | no | Turns on the LLM narrative and remedies; empty falls back to rules |
| `GROQ_MODEL` | no | Defaults to `openai/gpt-oss-120b` |
| `GROQ_API_URL` | no | Defaults to `https://api.groq.com/openai/v1` |
| `CLIENT_URL` | no | Frontend origin; where users land after login (`http://localhost:5173`) |
| `PUBLIC_BASE_URL` | no | Origin the OAuth callback URL is built on — the frontend origin when it proxies `/api` (`http://localhost:4000`) |
| `PORT` | no | Backend port, default `4000` |
| `DB_POOL_MAX`, `DB_QUERY_TIMEOUT_MS`, `DB_CONNECT_TIMEOUT_MS` | no | Size and timeouts of the pool that serves requests (10 / 15000 / 10000) |
| `DB_BACKGROUND_POOL_MAX`, `DB_BACKGROUND_QUERY_TIMEOUT_MS`, `DB_BACKGROUND_CONNECT_TIMEOUT_MS` | no | Same for the pool that runs probes and scheduled checks (4 / 15000 / 10000) |

Only `DATABASE_URL` is really needed. With no OAuth and no Groq key the app still works end to end; diagnosis and remedies come from the built-in rules.

## How it works

**Probing.** Each active monitor has its own timer, and at most two probes run at once on a database pool of their own, so probing can never slow down a page. A probe resolves DNS, makes the request through an SSRF-guarded client, retries transient failures if the monitor has retries set, records latency and status, and adjusts the health score. For API monitors, a drift check after every probe infers the shape of the JSON response and compares it with the expected contract.

**Drift.** The first response becomes the baseline. Later ones are diffed: a removed field beside a similar new field is a rename, anything else is a removal or a type change. A breaking change records a new schema version and opens one drift incident for the monitor.

**Diagnosis.** Opening an incident starts the diagnosis in the background, so the page loads straight away and polls until it arrives. The rule supplies the root cause and confidence; the LLM, when configured, writes a short narrative from the incident's type, title and signals. If the call fails, or the reply claims a fix was applied, the rule's text is used instead.

**Remedies.** Asking for remedies makes one Groq call with a strict JSON schema, checks the reply and stores three ranked cards on the incident. A stored set is reused until you regenerate it. Advice that weakens security (disable TLS checks, hardcode a key, bypass auth) is rejected, and so is anything that claims a fix was applied. With no key, a failed call or a rejected reply, you get three rules-based cards labelled *Rules*.

**Closing the loop.** A person resolves or reopens an incident, and Setu records the decision. It cannot tell whether the upstream team followed the advice.

## Security

- **Login.** Google or GitHub OAuth with a `state` check. Sessions live in Postgres, and the cookie is `Secure` behind a proxy.
- **Tenant isolation.** Every query is scoped to the signed-in user.
- **SSRF.** Monitor URLs are checked when they are created, and every probe re-checks each redirect and the IP the hostname resolves to. Private, loopback, link-local and metadata addresses are refused.
- **LLM.** The Groq key stays in the server environment and no route returns it. Prompts carry only the incident facts, with URL query strings stripped, and model output is validated before it is stored or shown.
- **Read-only by design.** There is no write path to a monitored API. The only rows Setu changes are its own.

## Testing

```bash
cd server && npm test        # unit tests, no database or network
cd client && npm run build   # production build
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `DATABASE_URL environment variable is not defined` | Create `server/.env` from the example |
| Login loops back to `/login` | Check `CLIENT_URL` and the OAuth callback URLs |
| `redirect_uri_mismatch` from Google or GitHub | The provider must list exactly `<PUBLIC_BASE_URL>/api/auth/<provider>/callback`; a trailing slash on the variable used to turn that into `//api/...` |
| Remedy cards say **Rules** | No `GROQ_API_KEY`, or the Groq call failed. The reason is shown on the incident page |
| `Too many remedy generations` | Regeneration is rate-limited per incident and per user; wait a few minutes |
| `Blocked request to private or metadata address` | The target or a redirect points at a private IP, which is refused by design |
| A column is missing in the logs | Re-run `setup-db.sql` |

## Known limitations

- The API has no rate limiting and no security headers (helmet).
- Some frontend dev dependencies have published advisories; upgrade before deploying.
- Setu cannot check whether a remedy was applied upstream, which is why a person closes the incident.

---

Built by Tejas Singh, Rudra, Raj, Ranvijay and Ayush. Product and design details are in [context.md](context.md).

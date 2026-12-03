-- =====================================================================
-- Setu — canonical database schema + seed (single source of truth)
-- PostgreSQL + pgvector (Supabase). Idempotent: safe to re-run.
-- Setup: run this file in the Supabase SQL Editor, then
--        `npm run seed` from server/ to load pgvector embeddings.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS vector;

-- ---------- Types (idempotent: CREATE TYPE has no IF NOT EXISTS) ----------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'monitor_type') THEN
    CREATE TYPE monitor_type AS ENUM ('website', 'api');
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'monitor_status') THEN
    CREATE TYPE monitor_status AS ENUM ('active', 'paused');
  END IF;
END $$;
-- Incident lifecycle: open → diagnosing → resolved (a human closes it).
-- There is no "recovering" and no "failed": Setu never executes a fix, so an
-- incident cannot be in recovery or have failed to recover.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'incident_status') THEN
    CREATE TYPE incident_status AS ENUM ('open', 'diagnosing', 'resolved');
  END IF;
END $$;
-- Older databases still carry the recovery-era values. Remap them and swap the
-- enum in place (idempotent: once migrated, the guard is false and this is a no-op).
DO $$
BEGIN
  IF to_regclass('public.Incident') IS NULL THEN
    RETURN; -- fresh database: the type above is already correct
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typname = 'incident_status' AND e.enumlabel IN ('recovering', 'failed')
  ) THEN
    RETURN; -- already migrated
  END IF;

  -- 'recovering' meant "diagnosed, fix outstanding" → diagnosing.
  -- 'failed' meant "the recovery attempt failed" → the problem is still open.
  ALTER TABLE Incident ALTER COLUMN status DROP DEFAULT;
  ALTER TABLE Incident ALTER COLUMN status TYPE TEXT
    USING (CASE status::text
             WHEN 'recovering' THEN 'diagnosing'
             WHEN 'failed' THEN 'open'
             ELSE status::text
           END);
  DROP TYPE incident_status;
  CREATE TYPE incident_status AS ENUM ('open', 'diagnosing', 'resolved');
  ALTER TABLE Incident ALTER COLUMN status TYPE incident_status USING status::incident_status;
  ALTER TABLE Incident ALTER COLUMN status SET DEFAULT 'open';
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'change_type') THEN
    CREATE TYPE change_type AS ENUM ('renamed', 'removed', 'type_changed');
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'incident_type') THEN
    CREATE TYPE incident_type AS ENUM ('drift', 'latency', 'error', 'dependency');
  END IF;
END $$;

-- ---------- Session store (connect-pg-simple) ----------
CREATE TABLE IF NOT EXISTS session (
  sid varchar NOT NULL COLLATE "default",
  sess json NOT NULL,
  expire timestamp(6) NOT NULL,
  PRIMARY KEY (sid)
);
CREATE INDEX IF NOT EXISTS idx_session_expire ON session (expire);

-- ---------- Core tables ----------
CREATE TABLE IF NOT EXISTS "User" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  name VARCHAR(255),
  avatar_url VARCHAR(500),
  provider VARCHAR(50),
  provider_id VARCHAR(255),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS Monitor (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES "User"(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  type monitor_type NOT NULL DEFAULT 'website',
  url VARCHAR(500) NOT NULL,
  method VARCHAR(10) DEFAULT 'GET',
  interval_sec INTEGER DEFAULT 60,
  timeout_ms INTEGER DEFAULT 5000,
  retries INTEGER DEFAULT 0,
  status monitor_status DEFAULT 'active',
  health_score INTEGER DEFAULT 100,
  last_probed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
-- Response caching was never used by the prober, and caching a response would
-- hide exactly the latency and schema drift Setu exists to detect. The column
-- is gone; `retries` is real and used by services/probes.js.
ALTER TABLE Monitor DROP COLUMN IF EXISTS cache_enabled;

CREATE TABLE IF NOT EXISTS Probe (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID REFERENCES Monitor(id) ON DELETE CASCADE,
  at TIMESTAMPTZ DEFAULT NOW(),
  ok BOOLEAN DEFAULT true,
  status_code INTEGER,
  latency_ms INTEGER,
  schema_ok BOOLEAN DEFAULT true,
  error TEXT,
  dns_ok BOOLEAN DEFAULT true,
  ssl_days_left INTEGER,
  attempts INTEGER DEFAULT 1
);
-- How many tries the prober needed (1 = first attempt succeeded).
ALTER TABLE Probe ADD COLUMN IF NOT EXISTS attempts INTEGER DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_probe_monitor_at ON Probe (monitor_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_probe_at ON Probe (at DESC);

CREATE TABLE IF NOT EXISTS Incident (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID REFERENCES Monitor(id) ON DELETE CASCADE,
  type incident_type NOT NULL,
  severity VARCHAR(50),
  title VARCHAR(500) NOT NULL,
  probable_cause TEXT,
  status incident_status DEFAULT 'open',
  diagnosis JSONB,
  suggestion JSONB,
  opened_at TIMESTAMPTZ DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);
-- Existing databases: add the column the suggestion service writes to.
ALTER TABLE Incident ADD COLUMN IF NOT EXISTS suggestion JSONB;
CREATE INDEX IF NOT EXISTS idx_incident_monitor_status ON Incident (monitor_id, status);

CREATE TABLE IF NOT EXISTS IncidentEvent (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID REFERENCES Incident(id) ON DELETE CASCADE,
  at TIMESTAMPTZ DEFAULT NOW(),
  kind VARCHAR(50) NOT NULL,
  actor VARCHAR(255),
  payload JSONB
);


CREATE TABLE IF NOT EXISTS DependencyCheck (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID REFERENCES Monitor(id) ON DELETE CASCADE,
  at TIMESTAMPTZ DEFAULT NOW(),
  dns_ok BOOLEAN DEFAULT true,
  ssl_issuer VARCHAR(255),
  ssl_expires_at TIMESTAMPTZ,
  ssl_days_left INTEGER,
  upstream_hosts JSONB DEFAULT '{}'::jsonb,
  rate_limited BOOLEAN DEFAULT false
);

CREATE TABLE IF NOT EXISTS Recommendation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID REFERENCES Monitor(id) ON DELETE SET NULL,
  user_id UUID REFERENCES "User"(id) ON DELETE CASCADE,
  title VARCHAR(500) NOT NULL,
  why TEXT NOT NULL,
  action JSONB DEFAULT '{}'::jsonb,
  source VARCHAR(50) DEFAULT 'telemetry',
  status VARCHAR(50) DEFAULT 'open',
  created_at TIMESTAMPTZ DEFAULT NOW()
);
-- Upgrade older DBs: recommendations were global rows shared by every account.
ALTER TABLE Recommendation ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES "User"(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_recommendation_user ON Recommendation (user_id);
-- Status vocabulary: open | acknowledged | dismissed. A card is never "applied" —
-- acknowledging it only records that a human read it (no execution, no approval).
UPDATE Recommendation SET status = 'acknowledged' WHERE status = 'applied';
UPDATE Recommendation r SET user_id = m.user_id
  FROM Monitor m WHERE r.monitor_id = m.id AND r.user_id IS NULL;
UPDATE Recommendation SET user_id = '00000000-0000-0000-0000-000000000001' WHERE user_id IS NULL;

CREATE TABLE IF NOT EXISTS SchemaVersion (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID REFERENCES Monitor(id) ON DELETE CASCADE,
  version VARCHAR(100) NOT NULL,
  schema_json JSONB NOT NULL,
  status VARCHAR(50) DEFAULT 'expected',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ChangeEvent (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID REFERENCES Monitor(id) ON DELETE CASCADE,
  old_schema_id UUID REFERENCES SchemaVersion(id),
  new_schema_id UUID REFERENCES SchemaVersion(id),
  change_type change_type NOT NULL,
  detected_at TIMESTAMPTZ DEFAULT NOW(),
  status VARCHAR(50) DEFAULT 'open'
);


CREATE TABLE IF NOT EXISTS AuditLog (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type VARCHAR(50) NOT NULL,
  entity_id UUID NOT NULL,
  action VARCHAR(50) NOT NULL,
  actor VARCHAR(255),
  timestamp TIMESTAMPTZ DEFAULT NOW(),
  payload JSONB
);
-- Audit rows belong to the owner of the entity they describe (history page is per user).
ALTER TABLE AuditLog ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES "User"(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_auditlog_user ON AuditLog (user_id);
UPDATE AuditLog a SET user_id = m.user_id
  FROM incident i JOIN Monitor m ON m.id = i.monitor_id
  WHERE a.entity_type = 'incident' AND a.entity_id = i.id AND a.user_id IS NULL;
UPDATE AuditLog a SET user_id = m.user_id
  FROM SchemaVersion sv JOIN Monitor m ON m.id = sv.monitor_id
  WHERE a.entity_type = 'schema_version' AND a.entity_id = sv.id AND a.user_id IS NULL;
UPDATE AuditLog SET user_id = '00000000-0000-0000-0000-000000000001' WHERE user_id IS NULL;

-- pgvector embeddings (384-dim; server seeds them via npm run seed)
CREATE TABLE IF NOT EXISTS Embedding (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind VARCHAR(50) NOT NULL,
  ref_id UUID,
  content TEXT,
  vector vector(384)
);
CREATE INDEX IF NOT EXISTS idx_embedding_vector ON Embedding
  USING hnsw (vector vector_cosine_ops);
-- Upgrade older DBs: verified-fix embeddings were global; scope them to the
-- incident owner. Knowledge rows keep user_id NULL (shared reference text).
ALTER TABLE Embedding ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES "User"(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_embedding_user ON Embedding (user_id);
UPDATE Embedding e SET user_id = m.user_id
  FROM Incident i JOIN Monitor m ON m.id = i.monitor_id
  WHERE e.kind <> 'knowledge' AND e.ref_id = i.id AND e.user_id IS NULL;

CREATE TABLE IF NOT EXISTS Setting (
  key VARCHAR(100) NOT NULL,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  user_id UUID REFERENCES "User"(id) ON DELETE CASCADE
);
-- Upgrade older DBs: settings were one global row per key; scope them per user.
ALTER TABLE Setting ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES "User"(id) ON DELETE CASCADE;
ALTER TABLE Setting DROP CONSTRAINT IF EXISTS setting_pkey;
UPDATE Setting SET user_id = '00000000-0000-0000-0000-000000000001' WHERE user_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_setting_key_user ON Setting (key, user_id);

-- =====================================================================
-- Seed data — context.md §7 canonical demo story (idempotent by id)
-- =====================================================================

-- Demo user (Sarah Chen)
INSERT INTO "User" (id, email, name, avatar_url, provider, provider_id)
VALUES ('00000000-0000-0000-0000-000000000001', 'sarah.chen@example.com', 'Sarah Chen', NULL, 'google', 'GOOGLE123')
ON CONFLICT (id) DO NOTHING;

-- ---------- Settings defaults (demo account; other accounts inherit code defaults) ----------
INSERT INTO Setting (key, value, user_id) VALUES
  ('latencyThresholdMs', '1000'::jsonb, '00000000-0000-0000-0000-000000000001'),
  ('consecutiveSlow', '3'::jsonb, '00000000-0000-0000-0000-000000000001'),
  ('probeIntervalDefault', '60'::jsonb, '00000000-0000-0000-0000-000000000001'),
  ('ragEnabled', 'true'::jsonb, '00000000-0000-0000-0000-000000000001')
ON CONFLICT (key, user_id) DO NOTHING;
-- Recovery-era keys: there is no recovery to cap, approve or dry-run.
DELETE FROM Setting WHERE key IN ('maxRecoveryPerHour', 'requireApproval', 'dryRunDefault');

-- 4 monitors (context.md §5.3 / §7)
INSERT INTO Monitor (id, user_id, name, type, url, method, interval_sec, timeout_ms, retries, status, health_score, last_probed_at) VALUES
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 'REST Countries API', 'api', 'https://restcountries.com/v3.1/all?fields=name,capital,currencies,region,population,area,flag', 'GET', 60, 5000, 0, 'active', 71, NOW() - INTERVAL '18 seconds'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001', 'JSONPlaceholder', 'api', 'https://jsonplaceholder.typicode.com', 'GET', 60, 5000, 0, 'active', 82, NOW() - INTERVAL '34 seconds'),
  ('00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000001', 'Open-Meteo Site', 'website', 'https://open-meteo.com', 'GET', 300, 5000, 0, 'active', 99, NOW() - INTERVAL '12 seconds'),
  ('00000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000001', 'Wikipedia', 'website', 'https://www.wikipedia.org', 'GET', 300, 5000, 0, 'active', 98, NOW() - INTERVAL '9 seconds')
ON CONFLICT (id) DO NOTHING;

-- Probes: 100 per monitor over the last 24h, deterministic ids (re-runnable).
-- JSONPlaceholder's 3 newest probes are the 1,480ms spike cluster (§5.3/§5.7).
INSERT INTO Probe (id, monitor_id, at, ok, status_code, latency_ms, schema_ok, error, dns_ok, ssl_days_left)
SELECT
  md5('setu-probe-002-' || s)::uuid,
  '00000000-0000-0000-0000-000000000002',
  NOW() - make_interval(mins => (100 - s) * 14 + (s % 3)),
  true, 200,
  CASE WHEN s = 100 THEN 210 ELSE (150 + floor(random() * 250))::int END,
  true, NULL, true, 60 + (s % 30)
FROM generate_series(1, 100) s
ON CONFLICT (id) DO NOTHING;

INSERT INTO Probe (id, monitor_id, at, ok, status_code, latency_ms, schema_ok, error, dns_ok, ssl_days_left)
SELECT
  md5('setu-probe-003-' || s)::uuid,
  '00000000-0000-0000-0000-000000000003',
  NOW() - make_interval(mins => (100 - s) * 14 + (s % 4)),
  true, 200,
  CASE
    WHEN s >= 98 THEN (1440 + (s - 98) * 20 + floor(random() * 40))::int  -- spike cluster
    WHEN s IN (71, 72, 73) THEN (1050 + floor(random() * 300))::int       -- earlier breach
    ELSE (300 + floor(random() * 600))::int
  END,
  true, NULL, true, 60 + (s % 30)
FROM generate_series(1, 100) s
ON CONFLICT (id) DO NOTHING;

INSERT INTO Probe (id, monitor_id, at, ok, status_code, latency_ms, schema_ok, error, dns_ok, ssl_days_left)
SELECT
  md5('setu-probe-004-' || s)::uuid,
  '00000000-0000-0000-0000-000000000004',
  NOW() - make_interval(mins => (100 - s) * 14 + (s % 5)),
  true, 200, (180 + floor(random() * 120))::int, true, NULL, true, 84
FROM generate_series(1, 100) s
ON CONFLICT (id) DO NOTHING;

INSERT INTO Probe (id, monitor_id, at, ok, status_code, latency_ms, schema_ok, error, dns_ok, ssl_days_left)
SELECT
  md5('setu-probe-005-' || s)::uuid,
  '00000000-0000-0000-0000-000000000005',
  NOW() - make_interval(mins => (100 - s) * 14 + (s % 6)),
  true, 200, (140 + floor(random() * 110))::int, true, NULL, true, 84
FROM generate_series(1, 100) s
ON CONFLICT (id) DO NOTHING;

-- 4 incidents (context.md §5.5) with story timestamps
INSERT INTO Incident (id, monitor_id, type, severity, title, probable_cause, status, diagnosis, opened_at, closed_at) VALUES
  ('00000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-000000000002', 'drift', 'high',
   'Schema drift detected on REST Countries API',
   'Upstream renamed capital field and removed flag',
   'open',
   '{"summary":"Upstream renamed `capital` → `capital_city` and removed `flag`; `population` type changed number→string. Correlated with: provider changelog not published; 420 req/min affected. Confidence 94% (RAG: 8 similar past incidents).","confidence":0.94,"ragUsed":8,"llm":true,"rules":{"type":"drift","rule":"Upstream API schema change — the response contract no longer matches the expected schema."}}'::jsonb,
   NOW() - INTERVAL '2 minutes', NULL),
  ('00000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-000000000003', 'latency', 'medium',
   'High latency on JSONPlaceholder',
   '3 consecutive calls >1000ms',
   'diagnosing',
   '{"summary":"Third-party slowness — JSONPlaceholder returned 1,480ms on 3 consecutive calls, above the 1,000ms threshold. Retry with backoff was the suggested fix in 3 of 5 similar past incidents (RAG ×5).","confidence":0.9,"ragUsed":5,"llm":true,"rules":{"type":"latency","rule":"Third-party slowness or payload growth — repeated calls exceeded the latency threshold."}}'::jsonb,
   NOW() - INTERVAL '1 hour', NULL),
  ('00000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-000000000002', 'dependency', 'low',
   'SSL certificate expiring on REST Countries API',
   'SSL cert expires in 12 days',
   'open',
   NULL,
   NOW() - INTERVAL '26 hours', NULL),
  ('00000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-000000000004', 'error', 'medium',
   '5xx error burst on Open-Meteo',
   '5xx burst (7 requests/5min)',
   'resolved',
   '{"summary":"Upstream 5xx burst (7 requests/5min) on open-meteo.com; the burst cleared on its own and the incident was closed after review.","confidence":0.88,"ragUsed":3,"llm":false,"rules":{"type":"error","rule":"Upstream 5xx burst — the target returned server errors in a short window."}}'::jsonb,
   NOW() - INTERVAL '30 hours', NOW() - INTERVAL '30 hours' + INTERVAL '4.2 minutes')
ON CONFLICT (id) DO NOTHING;

-- Existing databases: the seeded latency diagnosis used recovery-era wording.
-- Rewrite it in place (only while the old sentence is still there).
UPDATE Incident
SET diagnosis = jsonb_set(diagnosis, '{summary}', to_jsonb(
  'Third-party slowness — JSONPlaceholder returned 1,480ms on 3 consecutive calls, above the 1,000ms threshold. Retry with backoff was the suggested fix in 3 of 5 similar past incidents (RAG ×5).'::text))
WHERE id = '00000000-0000-0000-0000-000000000007'
  AND diagnosis->>'summary' LIKE '%Retry with backoff recovered%';
-- Same for the resolved error incident: nothing was executed, the burst cleared
-- upstream and a human closed it.
UPDATE Incident
SET diagnosis = jsonb_set(diagnosis, '{summary}', to_jsonb(
  'Upstream 5xx burst (7 requests/5min) on open-meteo.com; the burst cleared on its own and the incident was closed after review.'::text))
WHERE id = '00000000-0000-0000-0000-000000000009'
  AND diagnosis->>'summary' LIKE '%recovered by retry policy%';

-- Incident events
INSERT INTO IncidentEvent (id, incident_id, at, kind, actor, payload) VALUES
  ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000006', NOW() - INTERVAL '2 minutes', 'detected', 'system', '{"source":"schema-diff","changeId":"00000000-0000-0000-0000-000000000033","changes":[{"changeType":"renamed","field":"capital","to":"capital_city","fromType":"string","toType":"string"},{"changeType":"removed","field":"flag","fromType":"string"},{"changeType":"type_changed","field":"population","fromType":"number","toType":"string"}]}'::jsonb),
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000006', NOW() - INTERVAL '2 minutes', 'diagnosis', 'llm', '{"confidence":0.94,"ragUsed":8,"llm":true}'::jsonb),
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000007', NOW() - INTERVAL '1 hour', 'detected', 'system', '{"source":"probe"}'::jsonb),
  ('00000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000007', NOW() - INTERVAL '58 minutes', 'diagnosis', 'llm', '{"confidence":0.9,"ragUsed":5,"llm":true}'::jsonb),
  ('00000000-0000-0000-0000-000000000014', '00000000-0000-0000-0000-000000000008', NOW() - INTERVAL '26 hours', 'detected', 'system', '{"source":"dependency-checks","sslDaysLeft":12}'::jsonb),
  ('00000000-0000-0000-0000-000000000015', '00000000-0000-0000-0000-000000000009', NOW() - INTERVAL '30 hours', 'detected', 'system', '{"source":"probe"}'::jsonb),
  ('00000000-0000-0000-0000-000000000016', '00000000-0000-0000-0000-000000000009', NOW() - INTERVAL '30 hours' + INTERVAL '4 minutes', 'suggested', 'system', '{"kind":"retry","source":"rules"}'::jsonb),
  ('00000000-0000-0000-0000-000000000017', '00000000-0000-0000-0000-000000000009', NOW() - INTERVAL '30 hours' + INTERVAL '4.2 minutes', 'resolved', 'system', '{"by":"user"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- Existing databases: the seeded drift event predates the recorded change
-- list. Add it so the incident points at its own ChangeEvent (the same shape
-- the schema-diff hook writes) instead of "the latest change on the monitor".
UPDATE IncidentEvent
SET payload = '{"source":"schema-diff","changeId":"00000000-0000-0000-0000-000000000033","changes":[{"changeType":"renamed","field":"capital","to":"capital_city","fromType":"string","toType":"string"},{"changeType":"removed","field":"flag","fromType":"string"},{"changeType":"type_changed","field":"population","fromType":"number","toType":"string"}]}'::jsonb
WHERE id = '00000000-0000-0000-0000-000000000010'
  AND NOT (payload ? 'changeId');

-- Dependency checks (restcountries.com SSL expires in 12 days — §5.8)
INSERT INTO DependencyCheck (id, monitor_id, at, dns_ok, ssl_issuer, ssl_expires_at, ssl_days_left, upstream_hosts, rate_limited) VALUES
  ('00000000-0000-0000-0000-000000000018', '00000000-0000-0000-0000-000000000002', NOW(), true, 'GeoTrust Inc.', NOW() + INTERVAL '12 days', 12, '{"hosts":["restcountries.com"],"addresses":["104.21.30.1"]}'::jsonb, false),
  ('00000000-0000-0000-0000-000000000019', '00000000-0000-0000-0000-000000000003', NOW(), true, 'Let''s Encrypt', NOW() + INTERVAL '84 days', 84, '{"hosts":["jsonplaceholder.typicode.com"],"addresses":["104.21.17.68"]}'::jsonb, false),
  ('00000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000004', NOW(), true, 'DigiCert', NOW() + INTERVAL '84 days', 84, '{"hosts":["open-meteo.com"],"addresses":["188.114.96.1"]}'::jsonb, false),
  ('00000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000005', NOW(), true, 'DigiCert', NOW() + INTERVAL '84 days', 84, '{"hosts":["www.wikipedia.org"],"addresses":["208.80.154.224"]}'::jsonb, false)
ON CONFLICT (id) DO NOTHING;

-- Recommendations are NOT seeded here: the service derives each account's
-- cards from that account's own monitors/incidents/dependency checks on
-- first list (services/recommendations.js → buildFor), so no two accounts
-- share the same set.
-- Older databases still hold the three rows the previous seed inserted (old
-- wording, old action shape). Drop them so the service rebuilds the account's
-- cards in the current shape.
DELETE FROM Recommendation
  WHERE id IN ('00000000-0000-0000-0000-000000000023',
               '00000000-0000-0000-0000-000000000024',
               '00000000-0000-0000-0000-000000000025');

-- Schema versions + change + mapping fix (REST Countries drift story)
-- schema_json uses typed objects so the diff screen can show type changes.
INSERT INTO SchemaVersion (id, monitor_id, version, schema_json, status, created_at) VALUES
  ('00000000-0000-0000-0000-000000000031', '00000000-0000-0000-0000-000000000002', 'v1.1',
   '{"fields":{"name":"string","capital":"string","currencies":"object","region":"string","population":"number","area":"number","flag":"string"}}'::jsonb, 'expected', NOW() - INTERVAL '3 days'),
  ('00000000-0000-0000-0000-000000000032', '00000000-0000-0000-0000-000000000002', 'v1.2',
   '{"fields":{"name":"string","capital_city":"string","currencies":"object","region":"string","population":"string","area":"number"}}'::jsonb, 'detected', NOW() - INTERVAL '2 minutes')
ON CONFLICT (id) DO NOTHING;
-- Existing databases seeded this snapshot as 'superseded'. No code writes that
-- status: the schema-diff hook records an observed contract as 'detected'.
UPDATE SchemaVersion SET status = 'detected'
  WHERE id = '00000000-0000-0000-0000-000000000032' AND status = 'superseded';

INSERT INTO ChangeEvent (id, monitor_id, old_schema_id, new_schema_id, change_type, detected_at, status) VALUES
  ('00000000-0000-0000-0000-000000000033', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-000000000031', '00000000-0000-0000-0000-000000000032', 'renamed', NOW() - INTERVAL '2 minutes', 'open')
ON CONFLICT (id) DO NOTHING;

-- Seeded suggestion on the drift incident (what the suggestion service stores).
UPDATE Incident
SET suggestion = '{"kind":"field_mapping","title":"Remap capital to capital_city and re-publish the contract","summary":"The upstream renamed `capital` to `capital_city`, removed `flag`, and changed `population` from number to string. Map the renamed field, drop the removed one, and parse the population as a string; publish a new contract version so clients migrate.","detail":{"steps":["Map capital -> capital_city in the client contract.","Drop flag, or source it from another endpoint.","Parse population as string (it is no longer numeric).","Publish the new contract version so downstream consumers can migrate."],"mappings":[{"source_path":"$.capital_city","target_path":"$.capital","operation":"rename"}]},"confidence":0.9,"source":"rules","model":null,"generatedAt":"2026-01-01T00:00:00.000Z","appliesChanges":false}'::jsonb
WHERE id = '00000000-0000-0000-0000-000000000006'
  AND suggestion IS NULL;

-- Audit trail (resolved incident)
INSERT INTO AuditLog (id, entity_type, entity_id, action, actor, payload, user_id) VALUES
  ('00000000-0000-0000-0000-000000000030', 'incident', '00000000-0000-0000-0000-000000000009', 'note', 'system',
   '{"message":"Error incident marked resolved after review"}'::jsonb, '00000000-0000-0000-0000-000000000001')
ON CONFLICT (id) DO NOTHING;
-- Existing databases: the old note implied Setu applied a retry policy. It did not.
UPDATE AuditLog SET payload = '{"message":"Error incident marked resolved after review"}'::jsonb
  WHERE id = '00000000-0000-0000-0000-000000000030'
    AND payload->>'message' = 'Error incident resolved via retry policy';

SELECT 'Setu schema + seed complete' AS result;

-- ---------- Timezone migration (idempotent) ----------
-- App timestamps are stored as UTC wall-clock inside plain TIMESTAMP columns.
-- Convert to TIMESTAMPTZ while declaring the old values as UTC, so no row
-- shifts. Re-running is a no-op: the guard checks the column type first.
--
-- NOTE: information_schema.columns.table_name keeps the catalog spelling —
-- unquoted DDL folds to lowercase, quoted identifiers keep their case — so the
-- guard compares case-insensitively.

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND lower(table_name) = lower('AuditLog') AND column_name = 'timestamp'
               AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE AuditLog ALTER COLUMN timestamp TYPE TIMESTAMPTZ USING timestamp AT TIME ZONE 'UTC';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND lower(table_name) = lower('Setting') AND column_name = 'updated_at'
               AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE Setting ALTER COLUMN updated_at TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';
  END IF;
END $$;

-- ---------- Removal of the apply/rollback machinery (idempotent) ----------
-- Old seed rows described an executed action + post-check. Rewrite them as the
-- suggestion/resolve trail this product actually produces.
UPDATE IncidentEvent SET kind = 'resolved', payload = '{"by":"user"}'::jsonb
  WHERE kind = 'postcheck'
    AND incident_id IN (SELECT id FROM Incident WHERE status = 'resolved');
-- 'proposed' and 'executed' both meant "a fix exists for this incident" — that
-- is a suggestion. Keep the action kind the old row named (timeout, retry, ...).
UPDATE IncidentEvent SET kind = 'suggested',
  payload = jsonb_build_object('kind', COALESCE(payload->>'kind', 'retry'), 'source', COALESCE(payload->>'source', 'rules'))
  WHERE kind IN ('proposed', 'executed');
-- 'approved' meant a human clicked approve on a fix Setu could not execute.
-- Nothing is approved any more, so the review is kept as a note.
UPDATE IncidentEvent SET kind = 'note',
  payload = jsonb_build_object('message', 'Suggested fix reviewed by a human — nothing was executed')
  WHERE kind = 'approved';
-- Legacy audit rows: the retired flow logged recovery.propose / recovery.execute
-- against a recovery_action that no longer exists. Re-file them under the
-- entities they really describe, in the current <entity>.<verb> vocabulary.
-- (The execute rows are truthful: the flow only ever changed Setu's own probe
-- settings — a timeout here — never anything upstream.)
UPDATE AuditLog SET
  entity_type = 'incident',
  entity_id = (payload->>'incidentId')::uuid,
  action = 'incident.suggest',
  payload = jsonb_build_object('kind', COALESCE(payload->>'kind', 'manual'), 'source', 'rules')
  WHERE action = 'recovery.propose'
    AND payload->>'incidentId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
UPDATE AuditLog SET
  entity_type = 'monitor',
  entity_id = (payload->'payload'->>'monitorId')::uuid,
  action = 'monitor.update',
  payload = jsonb_build_object('changes', COALESCE(payload->'payload', '{}'::jsonb) - 'monitorId', 'source', 'legacy-recovery-flow')
  WHERE action = 'recovery.execute'
    AND payload->'payload'->>'monitorId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
UPDATE Incident SET closed_at = opened_at + INTERVAL '1 hour'
  WHERE status = 'resolved' AND closed_at IS NULL;
-- Setu cannot read or modify the upstream codebase, so nothing it suggests can
-- be executed against a monitor, verified with a post-check, or rolled back.
-- The tables that modelled that flow are dropped. Incident.suggestion keeps the
-- advice itself, and AuditLog keeps the trail.
DROP TABLE IF EXISTS MappingFix;
DROP TABLE IF EXISTS RecoveryAction;
DROP TYPE IF EXISTS recovery_action_status;

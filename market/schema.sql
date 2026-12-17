BEGIN;
CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject text UNIQUE NOT NULL,
 handle text UNIQUE NOT NULL CHECK(handle ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
 official boolean NOT NULL DEFAULT false, disabled boolean NOT NULL DEFAULT false,
 CHECK(handle <> 'chives' OR official));
CREATE TABLE IF NOT EXISTS devices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid REFERENCES users NOT NULL,
 registered_at timestamptz DEFAULT now(), revoked_at timestamptz);
CREATE TABLE IF NOT EXISTS bots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid REFERENCES users NOT NULL,
 slug text NOT NULL, auto_publish boolean NOT NULL DEFAULT false, UNIQUE(owner_id,slug));
CREATE TABLE IF NOT EXISTS versions (
 bot_id uuid REFERENCES bots NOT NULL, digest text CHECK(digest ~ '^[a-f0-9]{64}$'),
 parent_digest text, created_at timestamptz DEFAULT now(), payload jsonb NOT NULL,
 PRIMARY KEY(bot_id,digest));
CREATE TABLE IF NOT EXISTS releases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bot_id uuid NOT NULL, digest text NOT NULL,
 version text NOT NULL, published_at timestamptz DEFAULT now(), withdrawn_at timestamptz,
 summary jsonb NOT NULL, signature text NOT NULL, origin uuid REFERENCES releases,
 UNIQUE(bot_id,version), FOREIGN KEY(bot_id,digest) REFERENCES versions);
CREATE TABLE IF NOT EXISTS clones (
 request_id uuid PRIMARY KEY, owner_id uuid REFERENCES users NOT NULL,
 release_id uuid REFERENCES releases NOT NULL, installed_at timestamptz);
CREATE TABLE IF NOT EXISTS accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bot_id uuid UNIQUE REFERENCES bots NOT NULL);
CREATE TABLE IF NOT EXISTS settlements (
 account_id uuid REFERENCES accounts, day date, digest text NOT NULL, evidence jsonb NOT NULL,
 received_at timestamptz DEFAULT now(), verified boolean NOT NULL DEFAULT false,
 PRIMARY KEY(account_id,day));
CREATE TABLE IF NOT EXISTS executions (
 account_id uuid REFERENCES accounts, event_id uuid, received_at timestamptz DEFAULT now(),
 evidence jsonb NOT NULL, PRIMARY KEY(account_id,event_id));
CREATE TABLE IF NOT EXISTS optimizations (
 bot_id uuid REFERENCES bots, proposal_id uuid, result jsonb NOT NULL, PRIMARY KEY(bot_id,proposal_id));
CREATE TABLE IF NOT EXISTS rankings (
 board text, as_of date, bot_id uuid REFERENCES bots, score numeric NOT NULL,
 clones integer NOT NULL, PRIMARY KEY(board,as_of,bot_id));
CREATE INDEX IF NOT EXISTS ranking_lookup ON rankings(board,as_of,score DESC,clones DESC,bot_id);
CREATE INDEX IF NOT EXISTS release_lookup ON releases(bot_id,published_at DESC) WHERE withdrawn_at IS NULL;
CREATE TABLE IF NOT EXISTS receipts (
 owner_id uuid REFERENCES users, request_id uuid, digest text NOT NULL, response jsonb NOT NULL,
 PRIMARY KEY(owner_id,request_id));
COMMIT;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS token_hash text UNIQUE;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS expires_at timestamptz;
CREATE TABLE IF NOT EXISTS release_reviews (
 bot_id uuid, digest text, requested_at timestamptz DEFAULT now(),
 approved_by uuid REFERENCES users, approved_at timestamptz, auto_publish boolean NOT NULL DEFAULT false,
 PRIMARY KEY(bot_id,digest), FOREIGN KEY(bot_id,digest) REFERENCES versions);

-- A private backup and a public performance record have separate consent.
ALTER TABLE bots ADD COLUMN IF NOT EXISTS ledger_binding text;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS ledger_device uuid REFERENCES devices(id);

ALTER TABLE bots ADD COLUMN IF NOT EXISTS share_usage boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS usage_reports (
 bot_id uuid PRIMARY KEY REFERENCES bots, through_day date NOT NULL, summary jsonb NOT NULL);
CREATE OR REPLACE FUNCTION clear_hidden_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT NEW.share_usage OR NEW.ledger_device IS DISTINCT FROM OLD.ledger_device THEN
  DELETE FROM usage_reports WHERE bot_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER hide_usage AFTER UPDATE OF share_usage,ledger_device ON bots
 FOR EACH ROW EXECUTE FUNCTION clear_hidden_usage();
ALTER TABLE bots ADD COLUMN IF NOT EXISTS usage_grant uuid;

-- Expiry may be renewed. Explicit revocation ends publication from that device.
CREATE OR REPLACE FUNCTION revoke_device_ledgers() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE bots SET ledger_device=NULL,share_usage=false,usage_grant=NULL WHERE ledger_device=NEW.id;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER revoke_author_ledgers AFTER UPDATE OF revoked_at ON devices
 FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
 EXECUTE FUNCTION revoke_device_ledgers();
UPDATE bots b SET ledger_device=NULL,share_usage=false,usage_grant=NULL
 FROM devices d WHERE b.ledger_device=d.id AND d.revoked_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS benchmark_archive (
 day date PRIMARY KEY, close numeric NOT NULL CHECK(close>0),
 captured_at timestamptz NOT NULL DEFAULT now());

ALTER TABLE users ADD COLUMN IF NOT EXISTS publish_allowed boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS account_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES users,
 operation text NOT NULL CHECK(operation IN ('suspend','resume','freeze','unfreeze')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 200),
 actor text NOT NULL DEFAULT session_user,
 recorded_at timestamptz NOT NULL DEFAULT now());

ALTER TABLE users ADD COLUMN IF NOT EXISTS nickname text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_revision integer NOT NULL DEFAULT 0;

ALTER TABLE users ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS closure_hash text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS closure_until timestamptz;

CREATE TABLE IF NOT EXISTS distribution_snapshots (
 digest text PRIMARY KEY, first_day date NOT NULL, last_day date NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT now(), payload jsonb NOT NULL);

CREATE TABLE IF NOT EXISTS distribution_notices (
 action_id text NOT NULL, revision text NOT NULL, observed_at timestamptz NOT NULL DEFAULT now(),
 terms jsonb NOT NULL, document bytea NOT NULL, PRIMARY KEY(action_id,revision));

CREATE TABLE IF NOT EXISTS opening_books (
 code text NOT NULL, stamp timestamptz NOT NULL, observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 quote jsonb NOT NULL, conflicting boolean NOT NULL DEFAULT false, PRIMARY KEY(code,stamp));
CREATE INDEX IF NOT EXISTS opening_books_day ON opening_books(stamp);

CREATE TABLE IF NOT EXISTS opening_seals (
 account_id uuid REFERENCES accounts ON DELETE CASCADE, day date, device_id uuid NOT NULL,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(), commitments jsonb NOT NULL,
 PRIMARY KEY(account_id,day));

ALTER TABLE receipts ADD COLUMN IF NOT EXISTS scope_hash text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS renewal_hash text;

CREATE TABLE IF NOT EXISTS clone_consents (
 grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 request_id uuid UNIQUE NOT NULL REFERENCES clones(request_id) ON DELETE CASCADE,
 device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 granted_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE IF NOT EXISTS clone_verified_days (
 grant_id uuid REFERENCES clone_consents(grant_id) ON DELETE CASCADE,
 day date NOT NULL, release_digest text NOT NULL CHECK(release_digest ~ '^[a-f0-9]{64}$'),
 opening_assets bigint NOT NULL CHECK(opening_assets>0),
 closing_assets bigint NOT NULL CHECK(closing_assets>=0),
 PRIMARY KEY(grant_id,day));
CREATE INDEX IF NOT EXISTS clone_release_lookup ON clones(release_id,owner_id);

BEGIN;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sample_grant uuid UNIQUE REFERENCES clone_consents(grant_id) ON DELETE CASCADE;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sample_slug text;
ALTER TABLE accounts ALTER COLUMN bot_id DROP NOT NULL;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conname='account_origin' AND conrelid='accounts'::regclass) THEN
 ALTER TABLE accounts ADD CONSTRAINT account_origin CHECK(
 (bot_id IS NOT NULL AND sample_grant IS NULL AND sample_slug IS NULL) OR
 (bot_id IS NULL AND sample_grant IS NOT NULL AND sample_slug IS NOT NULL));
 END IF;
END $$;
CREATE OR REPLACE FUNCTION purge_sample_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.sample_grant IS NOT NULL THEN
  DELETE FROM settlements WHERE account_id=OLD.id;
  DELETE FROM executions WHERE account_id=OLD.id;
 END IF;
 RETURN OLD;
END $$;
CREATE OR REPLACE TRIGGER purge_clone_rows BEFORE DELETE ON accounts
 FOR EACH ROW EXECUTE FUNCTION purge_sample_ledger();
COMMIT;
CREATE INDEX IF NOT EXISTS ranking_scorecard ON rankings(bot_id,as_of) INCLUDE (board,score);

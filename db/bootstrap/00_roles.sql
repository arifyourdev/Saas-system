-- Run once per database cluster by an administrator, before any migration.
-- Creates roles, schemas and extensions: the things the migration role must not be able to do.
-- Passwords come from the environment, so none are written here.
\set ON_ERROR_STOP on
\getenv owner_pw SAAS_OWNER_PASSWORD
\getenv core_pw APP_CORE_PASSWORD
\getenv identity_pw APP_IDENTITY_PASSWORD
\getenv system_pw APP_SYSTEM_PASSWORD
\getenv ai_pw APP_AI_PASSWORD

-- Owns every object and runs migrations. The application never connects as this role.
CREATE ROLE saas_owner LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'owner_pw';
-- Reached only with SET ROLE, for purges and cross-tenant backfills. Sees every tenant.
CREATE ROLE saas_maintenance NOLOGIN NOBYPASSRLS;
-- Owns the few reviewed functions that must look past row-level security.
CREATE ROLE saas_definer NOLOGIN NOBYPASSRLS;

-- Serves tenant requests and jobs: api, realtime, worker.
CREATE ROLE app_core LOGIN NOBYPASSRLS PASSWORD :'core_pw';
-- Used only by the identity module: password hashes, sessions, MFA.
CREATE ROLE app_identity LOGIN NOBYPASSRLS PASSWORD :'identity_pw';
-- Outbox relay, webhook processing and scheduled jobs that start without a tenant.
CREATE ROLE app_system LOGIN NOBYPASSRLS PASSWORD :'system_pw';
-- AI service. Has no access to the core or identity schemas.
CREATE ROLE app_ai LOGIN NOBYPASSRLS PASSWORD :'ai_pw';

-- INHERIT FALSE: the owner gains these powers only by asking for them with SET ROLE.
GRANT saas_maintenance, saas_definer TO saas_owner WITH INHERIT FALSE, SET TRUE;

SELECT current_database() AS db \gset
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT, CREATE, TEMPORARY ON DATABASE :"db" TO saas_owner;
GRANT CONNECT ON DATABASE :"db" TO app_core, app_identity, app_system, app_ai;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA extensions;
CREATE EXTENSION vector SCHEMA extensions;
CREATE EXTENSION btree_gin SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO PUBLIC;

CREATE SCHEMA app AUTHORIZATION saas_owner;        -- helper functions, migration history
CREATE SCHEMA identity AUTHORIZATION saas_owner;   -- users and credentials
CREATE SCHEMA core AUTHORIZATION saas_owner;       -- tenant data
CREATE SCHEMA ai AUTHORIZATION saas_owner;         -- AI service data

ALTER ROLE saas_owner SET search_path = extensions;
ALTER ROLE app_core SET search_path = core, app, extensions;
ALTER ROLE app_identity SET search_path = identity, app, extensions;
ALTER ROLE app_system SET search_path = core, app, extensions;
ALTER ROLE app_ai SET search_path = ai, app, extensions;

-- A stuck request must not hold locks. Jobs that need longer raise the limit in their own transaction.
ALTER ROLE app_core SET statement_timeout = '15s';
ALTER ROLE app_identity SET statement_timeout = '10s';
ALTER ROLE app_system SET statement_timeout = '60s';
ALTER ROLE app_ai SET statement_timeout = '15s';
ALTER ROLE app_core SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE app_identity SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE app_system SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE app_ai SET idle_in_transaction_session_timeout = '15s';
-- A migration that cannot get its lock quickly fails, instead of queueing every query behind it.
ALTER ROLE saas_owner SET lock_timeout = '5s';

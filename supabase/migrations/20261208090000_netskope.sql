-- =============================================================================
-- Netskope : catalogue de requêtes et résultats agrégés
--
-- La fonction netskope-proxy exécute chaque jour les requêtes du catalogue
-- (netskope_queries) et en range les résultats agrégés (netskope_results).
-- Le catalogue se règle depuis l'éditeur de tables ou l'éditeur SQL du Studio,
-- sans redéployer la fonction : filtres, champs, regroupements, activation.
--
-- Lecture seule vers Netskope : seuls les endpoints listés dans la contrainte
-- netskope_queries_endpoint_check peuvent être appelés.
-- Aucune donnée nominative : les requêtes ne regroupent pas par utilisateur.
--
-- Accès : uniquement par la fonction netskope-proxy (clé de service), qui
-- vérifie le profil (RSSI, équipe SSI, DSI).
-- Migration idempotente : elle peut être rejouée sans erreur.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.netskope_queries (
  key        text        PRIMARY KEY,
  axis       text        NOT NULL CHECK (axis IN ('surface', 'dlp', 'genai', 'coaching', 'hygiene')),
  label      text        NOT NULL,
  endpoint   text        NOT NULL,
  params     jsonb       NOT NULL DEFAULT '{}'::jsonb, -- query, fields, groupbys, orderby, limit
  period     text        NOT NULL DEFAULT 'day' CHECK (period IN ('day', 'month')),
  display    jsonb       NOT NULL DEFAULT '{"shape": "value", "agg": "sum"}'::jsonb,
  enabled    boolean     NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT netskope_queries_endpoint_check CHECK (endpoint ~ '^(events/datasearch/(application|page|alert|incident|network|clientstatus)|infrastructure/publishers|steering/apps/private)$')
);

CREATE TABLE IF NOT EXISTS public.netskope_results (
  query_key    text        NOT NULL REFERENCES public.netskope_queries (key) ON DELETE CASCADE,
  period       text        NOT NULL CHECK (period IN ('day', 'month')),
  period_start date        NOT NULL,
  status       text        NOT NULL CHECK (status IN ('done', 'error')),
  http_status  integer,
  result       jsonb,      -- { rows: [...] (200 au plus), total: n }
  error        text,
  computed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (query_key, period, period_start)
);

CREATE INDEX IF NOT EXISTS netskope_results_period_idx ON public.netskope_results (period_start DESC);

ALTER TABLE public.netskope_queries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.netskope_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.netskope_queries FROM anon, authenticated;
REVOKE ALL ON public.netskope_results FROM anon, authenticated;

-- Catalogue initial : première estimation, à ajuster avec le diagnostic de l'écran
-- (onglet Netskope, ?diag=1). Une ligne existante n'est jamais écrasée.
-- display.shape : value (un nombre), top (classement), count (nombre d'éléments renvoyés)
-- display.agg   : sum (jours additionnés sur le mois) ou last (dernier jour du mois)
INSERT INTO public.netskope_queries (key, axis, label, endpoint, params, period, display) VALUES
  ('shadow_risky_volume', 'surface', 'Volume envoyé vers des applications à confiance faible (CCI < 50)',
   'events/datasearch/application', '{"query": "ccl in [''poor'', ''low'']", "fields": "sum(numbytes)"}', 'day',
   '{"shape": "value", "agg": "sum", "unit": "bytes"}'),
  ('shadow_risky_apps', 'surface', 'Applications à confiance faible les plus utilisées',
   'events/datasearch/application', '{"query": "ccl in [''poor'', ''low'']", "fields": "app,count(distinct user)", "groupbys": "app", "orderby": "count(distinct user) desc", "limit": 5}', 'month',
   '{"shape": "top", "label": "app", "agg": "last"}'),
  ('shadow_unsanctioned_top', 'surface', 'Top 5 des applications non validées',
   'events/datasearch/application', '{"query": "app_tag not in [''Sanctioned'']", "fields": "app,count(distinct user)", "groupbys": "app", "orderby": "count(distinct user) desc", "limit": 5}', 'month',
   '{"shape": "top", "label": "app", "agg": "last"}'),
  ('shadow_personal_instances', 'surface', 'Activités sur des instances personnelles d''applications validées',
   'events/datasearch/application', '{"query": "instance_type eq ''personal''", "fields": "count(*)"}', 'day',
   '{"shape": "value", "agg": "sum"}'),
  ('threats_blocked', 'surface', 'Menaces bloquées (malware, sites malveillants)',
   'events/datasearch/alert', '{"query": "alert_type in [''malware'', ''malsite'']", "fields": "alert_type,count(*)", "groupbys": "alert_type"}', 'day',
   '{"shape": "top", "label": "alert_type", "agg": "sum"}'),
  ('dlp_by_channel', 'dlp', 'Envois de données sensibles bloqués, par canal',
   'events/datasearch/alert', '{"query": "alert_type eq ''DLP'' and action eq ''block''", "fields": "appcategory,count(*)", "groupbys": "appcategory"}', 'day',
   '{"shape": "top", "label": "appcategory", "agg": "sum"}'),
  ('dlp_alerts', 'dlp', 'Alertes DLP (toutes actions)',
   'events/datasearch/alert', '{"query": "alert_type eq ''DLP''", "fields": "action,count(*)", "groupbys": "action"}', 'day',
   '{"shape": "top", "label": "action", "agg": "sum"}'),
  ('dlp_incident_verdicts', 'dlp', 'Incidents DLP par verdict (faux positifs / légitimes)',
   'events/datasearch/incident', '{"fields": "status,count(*)", "groupbys": "status"}', 'month',
   '{"shape": "top", "label": "status", "agg": "last"}'),
  ('genai_users', 'genai', 'Utilisateurs d''IA générative, par application',
   'events/datasearch/application', '{"query": "appcategory eq ''Generative AI''", "fields": "app,count(distinct user)", "groupbys": "app", "orderby": "count(distinct user) desc", "limit": 10}', 'month',
   '{"shape": "top", "label": "app", "agg": "last"}'),
  ('genai_dlp', 'genai', 'Données sensibles envoyées vers l''IA générative',
   'events/datasearch/alert', '{"query": "alert_type eq ''DLP'' and appcategory eq ''Generative AI''", "fields": "action,count(*)", "groupbys": "action"}', 'day',
   '{"shape": "top", "label": "action", "agg": "sum"}'),
  ('coaching_decisions', 'coaching', 'Réponses des utilisateurs aux messages d''avertissement',
   'events/datasearch/application', '{"query": "action eq ''useralert''", "fields": "user_decision,count(*)", "groupbys": "user_decision"}', 'day',
   '{"shape": "top", "label": "user_decision", "agg": "sum"}'),
  ('clients_status', 'hygiene', 'Postes par état du client Netskope',
   'events/datasearch/clientstatus', '{"fields": "status,count(distinct device_id)", "groupbys": "status"}', 'day',
   '{"shape": "top", "label": "status", "agg": "last"}'),
  ('clients_version', 'hygiene', 'Postes par version du client Netskope',
   'events/datasearch/clientstatus', '{"fields": "client_version,count(distinct device_id)", "groupbys": "client_version", "orderby": "count(distinct device_id) desc", "limit": 10}', 'day',
   '{"shape": "top", "label": "client_version", "agg": "last"}'),
  ('npa_publishers', 'hygiene', 'Publishers Netskope Private Access',
   'infrastructure/publishers', '{}', 'day',
   '{"shape": "count", "agg": "last"}'),
  ('npa_private_apps', 'hygiene', 'Applications privées publiées (ZTNA)',
   'steering/apps/private', '{}', 'day',
   '{"shape": "count", "agg": "last"}')
ON CONFLICT (key) DO NOTHING;

COMMIT;

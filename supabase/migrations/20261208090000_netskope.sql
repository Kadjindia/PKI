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

-- Catalogue initial, calé sur le tenant (syntaxe et valeurs vérifiées en décembre 2026) :
--   compteur : "fields": "champ,total:count(_id)", "groupbys": "champ"
--   somme    : "fields": "champ,octets:sum(client_bytes)"
--   filtre   : "query": "ccl in ['poor','low']" ou "alert_type eq 'DLP'"
-- Netskope renvoie des lignes {"_id": {"champ": valeur}, "total": n} ; l'écran les aplatit.
-- À ajuster si besoin avec le diagnostic de l'écran (onglet Netskope, ?diag=1).
-- Une ligne existante n'est jamais écrasée.
-- display.shape : value (un nombre), top (classement), count (nombre d'éléments renvoyés)
-- display.agg   : sum (jours additionnés sur le mois) ou last (dernier jour du mois)
-- display.value : champ numérique à lire (total, octets) ; display.label : champ du libellé
INSERT INTO public.netskope_queries (key, axis, label, endpoint, params, period, display, enabled) VALUES
  ('shadow_risky_volume', 'surface', 'Volume envoyé vers des applications à confiance faible (CCI < 50)',
   'events/datasearch/page', '{"query": "ccl in [''poor'',''low'']", "fields": "ccl,octets:sum(client_bytes)", "groupbys": "ccl"}', 'day',
   '{"shape": "top", "label": "ccl", "value": "octets", "agg": "sum", "unit": "bytes"}', true),
  ('shadow_risky_apps', 'surface', 'Top 5 Shadow IT : applications à confiance faible, par volume envoyé',
   'events/datasearch/page', '{"query": "ccl in [''poor'',''low'']", "fields": "app,octets:sum(client_bytes)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "octets", "agg": "sum", "unit": "bytes"}', true),
  ('shadow_unsanctioned_top', 'surface', 'Applications non validées (marquage Netskope non utilisé)',
   'events/datasearch/application', '{"query": "app_tags eq ''Unsanctioned''", "fields": "app,total:count(_id)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "total", "agg": "sum"}', false),
  ('shadow_personal_instances', 'surface', 'Activités sur des instances personnelles (champ à identifier)',
   'events/datasearch/application', '{"query": "instance_type eq ''personal''", "fields": "app,total:count(_id)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "total", "agg": "sum"}', false),
  ('threats_blocked', 'surface', 'Menaces bloquées (malware, sites malveillants, intrusions)',
   'events/datasearch/alert', '{"query": "alert_type in [''Malware'',''malsite'',''ips''] and action eq ''block''", "fields": "alert_type,total:count(_id)", "groupbys": "alert_type"}', 'day',
   '{"shape": "top", "label": "alert_type", "value": "total", "agg": "sum"}', true),
  ('compromised_credentials', 'surface', 'Identifiants compromis détectés, par application',
   'events/datasearch/alert', '{"query": "alert_type eq ''Compromised Credential''", "fields": "app,total:count(_id)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "total", "agg": "sum"}', true),
  ('dlp_by_channel', 'dlp', 'Envois de données sensibles bloqués, par canal',
   'events/datasearch/alert', '{"query": "alert_type eq ''DLP'' and action eq ''block''", "fields": "app,total:count(_id)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "total", "agg": "sum"}', true),
  ('dlp_alerts', 'dlp', 'Alertes DLP, par action',
   'events/datasearch/alert', '{"query": "alert_type eq ''DLP''", "fields": "action,total:count(_id)", "groupbys": "action"}', 'day',
   '{"shape": "top", "label": "action", "value": "total", "agg": "sum"}', true),
  ('dlp_incident_verdicts', 'dlp', 'Incidents DLP par statut de traitement',
   'events/datasearch/incident', '{"fields": "status,total:count(_id)", "groupbys": "status"}', 'day',
   '{"shape": "top", "label": "status", "value": "total", "agg": "sum"}', true),
  ('genai_users', 'genai', 'Activités IA générative, par outil',
   'events/datasearch/application', '{"query": "appcategory eq ''Generative AI''", "fields": "app,total:count(_id)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "total", "agg": "sum"}', true),
  ('genai_dlp', 'genai', 'Données sensibles envoyées vers l''IA générative, par outil',
   'events/datasearch/alert', '{"query": "alert_type eq ''DLP'' and appcategory eq ''Generative AI''", "fields": "app,total:count(_id)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "total", "agg": "sum"}', true),
  ('coaching_decisions', 'coaching', 'Réponses des utilisateurs aux messages d''avertissement',
   'events/datasearch/application', '{"query": "action in [''useralert'',''proceed'',''bypass'']", "fields": "action,total:count(_id)", "groupbys": "action"}', 'day',
   '{"shape": "top", "label": "action", "value": "total", "agg": "sum"}', true),
  ('clients_status', 'hygiene', 'Postes par état du client Netskope',
   'events/datasearch/clientstatus', '{"fields": "user_status,total:count(_id)", "groupbys": "user_status"}', 'day',
   '{"shape": "top", "label": "user_status", "value": "total", "agg": "last"}', true),
  ('clients_version', 'hygiene', 'Postes par version du client Netskope',
   'events/datasearch/clientstatus', '{"fields": "client_version,total:count(_id)", "groupbys": "client_version", "limit": 200}', 'day',
   '{"shape": "top", "label": "client_version", "value": "total", "agg": "last"}', true),
  ('npa_publishers', 'hygiene', 'Publishers Netskope Private Access',
   'infrastructure/publishers', '{}', 'day',
   '{"shape": "count", "agg": "last"}', true),
  ('npa_private_apps', 'hygiene', 'Applications privées publiées (ZTNA)',
   'steering/apps/private', '{}', 'day',
   '{"shape": "count", "agg": "last"}', true)
ON CONFLICT (key) DO NOTHING;

COMMIT;

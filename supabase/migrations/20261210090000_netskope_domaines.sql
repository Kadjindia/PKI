-- =============================================================================
-- Netskope : indicateurs par domaine (base RH) et catalogue épuré
--
-- rh_domaines : référentiel importé par le RSSI (onglet Netskope). Il ne contient
-- aucune adresse ni aucun nom : seulement l'empreinte SHA-256 de l'e-mail
-- professionnel (calculée dans le navigateur) et le domaine de rattachement.
--
-- La fonction netskope-proxy rattache chaque utilisateur à son domaine en mémoire
-- et n'enregistre que des totaux par domaine (netskope_results.by_domain).
--
-- Accès : uniquement par la fonction netskope-proxy (clé de service).
-- Migration idempotente : elle peut être rejouée sans erreur.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.rh_domaines (
  email_hash  text        PRIMARY KEY CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  domaine     text        NOT NULL CHECK (char_length(domaine) BETWEEN 1 AND 100),
  imported_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.rh_domaines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rh_domaines FROM anon, authenticated;

-- Découpage par domaine, requête par requête (réglable dans le Studio)
ALTER TABLE public.netskope_queries ADD COLUMN IF NOT EXISTS split_domain boolean NOT NULL DEFAULT false;

-- Totaux par domaine : { "<domaine>": { "rows": [...], "users": n }, ... }
ALTER TABLE public.netskope_results ADD COLUMN IF NOT EXISTS by_domain  jsonb;
-- Part des événements rattachés à un domaine (0 à 1)
ALTER TABLE public.netskope_results ADD COLUMN IF NOT EXISTS match_rate numeric;

-- Découpage activé pour les événements (pas pour l'état des postes ni Private Access)
UPDATE public.netskope_queries
   SET split_domain = true, updated_at = now()
 WHERE endpoint LIKE 'events/datasearch/%'
   AND endpoint <> 'events/datasearch/clientstatus'
   AND split_domain = false
   AND NOT EXISTS (SELECT 1 FROM public.netskope_queries WHERE split_domain); -- une seule fois

-- -----------------------------------------------------------------------------
-- Catalogue épuré : seuls les indicateurs utiles à la décision sont gardés
-- -----------------------------------------------------------------------------

-- Retraits (les résultats associés sont supprimés avec) :
--   marquage « non validée » et instances personnelles : pas de donnée exploitable
--   versions du client, Private Access : exploitation, pas de pilotage du risque
--   envois DLP bloqués par canal : remplacé par les alertes DLP par application
--   incidents DLP par statut : remplacé par les incidents par sévérité
DELETE FROM public.netskope_queries
 WHERE key IN ('shadow_unsanctioned_top', 'shadow_personal_instances', 'clients_version',
               'npa_publishers', 'npa_private_apps', 'dlp_by_channel', 'dlp_incident_verdicts');

INSERT INTO public.netskope_queries (key, axis, label, endpoint, params, period, display, enabled, split_domain) VALUES
  ('dlp_incident_severity', 'dlp', 'Incidents DLP par sévérité',
   'events/datasearch/incident', '{"fields": "dlp_incident_severity,total:count(_id)", "groupbys": "dlp_incident_severity"}', 'day',
   '{"shape": "top", "label": "dlp_incident_severity", "value": "total", "agg": "sum"}', true, true),
  ('dlp_by_app', 'dlp', 'Alertes DLP par application (canal de sortie)',
   'events/datasearch/alert', '{"query": "alert_type eq ''DLP''", "fields": "app,total:count(_id)", "groupbys": "app", "limit": 200}', 'day',
   '{"shape": "top", "label": "app", "value": "total", "agg": "sum"}', true, true),
  ('managed_apps_share', 'surface', 'Activité cloud vers des applications gérées ou non gérées',
   'events/datasearch/application', '{"fields": "managed_app,total:count(_id)", "groupbys": "managed_app"}', 'day',
   '{"shape": "top", "label": "managed_app", "value": "total", "agg": "sum"}', true, true),
  ('uba_alerts', 'surface', 'Comportements anormaux détectés (UBA)',
   'events/datasearch/alert', '{"query": "alert_type eq ''uba''", "fields": "alert_name,total:count(_id)", "groupbys": "alert_name", "limit": 200}', 'day',
   '{"shape": "top", "label": "alert_name", "value": "total", "agg": "sum"}', true, true),
  ('unmanaged_devices', 'hygiene', 'Activité cloud par type d''appareil (géré ou non géré)',
   'events/datasearch/application', '{"fields": "device_classification,total:count(_id)", "groupbys": "device_classification"}', 'day',
   '{"shape": "top", "label": "device_classification", "value": "total", "agg": "sum"}', true, true)
ON CONFLICT (key) DO NOTHING;

COMMIT;

-- =============================================================================
-- Planification du calcul Netskope (à exécuter une fois, dans l'éditeur SQL de
-- Supabase, APRÈS la migration netskope et le déploiement de la fonction
-- netskope-proxy).
--
-- Chaque matin, la fonction exécute les requêtes du catalogue (netskope_queries)
-- pour la veille (et les 7 jours précédents s'ils manquent), et le 1er du mois pour
-- le mois précédent. Les appels suivants complètent ce qui reste ; s'il ne reste
-- rien, ils ne contactent pas Netskope.
--
-- Réutilise la clé anon et le secret POSTURE_CRON_SECRET déjà rangés dans le
-- coffre pour Varonis. Seule l'URL de la fonction est à renseigner ci-dessous :
--   * Supabase auto-hébergé (docker) : http://kong:8000/functions/v1/netskope-proxy
--   * Supabase Cloud                 : https://<ref-du-projet>.supabase.co/functions/v1/netskope-proxy
-- =============================================================================

SELECT vault.create_secret('<URL de la fonction netskope-proxy>', 'netskope_proxy_url');

CREATE OR REPLACE FUNCTION public.call_netskope()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT net.http_post(
    url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'netskope_proxy_url'),
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'varonis_posture_anon_key'),
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'varonis_posture_cron_secret')
    ),
    body    := jsonb_build_object('action', 'cron'),
    timeout_milliseconds := 120000
  );
$$;
REVOKE ALL ON FUNCTION public.call_netskope() FROM PUBLIC, anon, authenticated;

-- 5 h 30 UTC, après Varonis (4 h) ; puis toutes les 10 minutes jusqu'à 6 h 50 pour compléter
SELECT cron.schedule('netskope-jour',   '30 5 * * *',      $$ SELECT public.call_netskope() $$);
SELECT cron.schedule('netskope-avance', '40,50 5 * * *',   $$ SELECT public.call_netskope() $$);
SELECT cron.schedule('netskope-avance-2', '*/10 6 * * *',  $$ SELECT public.call_netskope() $$);
-- État des postes : photo quotidienne en milieu de journée (11 h 10 UTC), postes allumés
SELECT cron.schedule('netskope-postes', '10 11 * * *',     $$ SELECT public.call_netskope() $$);

-- Vérifications : voir controles_planification.sql.
-- Lancer un calcul tout de suite : SELECT public.call_netskope();

-- =============================================================================
-- Netskope : menaces bloquées, alertes Malware comprises.
--
-- L'API renvoie les alertes Malware avec l'action « Detection », alors qu'Advanced
-- Analytics les présente comme bloquées : le filtre « action eq 'block' » les écartait
-- (vérifié le 16/12/2026 : 106 malsite + 78 Malware dans la console, 106 à l'écran).
-- Migration idempotente. Après l'avoir passée : effacer les résultats de threats_blocked
-- puis relancer public.call_netskope() pour les recalculer.
-- =============================================================================

UPDATE public.netskope_queries
SET params = jsonb_set(params, '{query}',
      to_jsonb('(alert_type in [''malsite'',''ips''] and action eq ''block'') or alert_type eq ''Malware'''::text)),
    updated_at = now()
WHERE key = 'threats_blocked';

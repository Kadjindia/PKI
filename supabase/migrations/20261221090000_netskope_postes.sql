-- =============================================================================
-- Netskope : état des postes compté comme la console (Client Netskope > Appareils).
--
-- Recette du 21/12/2026 :
--   - sans filtre de date, clientstatus renvoie toutes les fiches conservées (5 359 postes,
--     dont d'anciens postes) alors que la console en montre 2 394 sur « Last 1 day » ;
--   - le netskope-proxy filtre désormais sur last_event_timestamp (postes vus depuis le début
--     de la journée) : 2 438 postes ;
--   - user_status est l'état du compte utilisateur (1 partout) ; le statut du client est
--     last_seen_device_event.status : 0 = activé (2 157, console 2 158), 1 = désactivé.
--
-- Migration idempotente. Après l'avoir passée ET déployé netskope-proxy :
--   delete from public.netskope_results where query_key = 'clients_status';
--   puis relancer public.call_netskope() jusqu'à "remaining": 0.
-- =============================================================================

UPDATE public.netskope_queries
SET params = '{"fields": "last_seen_device_event.status,total:count(_id)", "groupbys": "last_seen_device_event.status"}'::jsonb,
    display = '{"shape": "top", "label": "last_seen_device_event.status", "value": "total", "agg": "last"}'::jsonb,
    label = 'Postes vus par état du client Netskope',
    updated_at = now()
WHERE key = 'clients_status';

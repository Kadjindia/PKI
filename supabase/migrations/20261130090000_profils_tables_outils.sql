-- =============================================================================
-- Profils : tables des outils fermées à la lecture directe
--
-- La photo de la posture Varonis était lisible par tout utilisateur connecté
-- (migration varonis_posture_snapshots). L'écran ne la lit pas directement : il
-- passe par varonis-proxy, qui vérifie le profil (RSSI, équipe SSI, DSI). Elle est
-- donc fermée, comme toutes les autres tables Varonis et Qualys, lisibles
-- seulement par les fonctions (clé de service).
--
-- Migration idempotente : elle peut être rejouée sans erreur.
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS "Posture Varonis : lecture (connectés)" ON public.varonis_posture_snapshots;
REVOKE ALL ON public.varonis_posture_snapshots FROM anon, authenticated;

COMMIT;

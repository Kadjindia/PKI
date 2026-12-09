-- =============================================================================
-- Netskope : indicateurs par domaine, à partir de la base RH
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

COMMIT;

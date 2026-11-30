# Mise en production de Varonis et Qualys sur le Supabase interne

BitSight et Cortex XSIAM tournent déjà sur le Supabase interne. Cette procédure y ajoute Varonis
et Qualys, les profils d'accès, et reprend l'historique déjà calculé (courbes d'évolution,
délais de correction, cache des fiches Qualys).

Ordre à respecter : **0 → 9**. Les étapes 0 et 1 peuvent être lancées en avance ; les étapes
2 à 7 se font d'une traite, idéalement en journée (les calculs démarrent à 4 h UTC pour Varonis
et à 20 h UTC pour Qualys).

Notations :

- *instance actuelle* : le Supabase où Varonis et Qualys tournent aujourd'hui ;
- *base interne* : le conteneur PostgreSQL du Supabase interne (`supabase-db` dans la suite,
  à adapter au nom réel : `docker ps --format '{{.Names}}'`) ;
- *fonctions* : le conteneur des Edge Functions (`supabase-edge-functions`).

---

## 0. Ouverture des flux réseau (équipe réseau)

Trois flux sortants, depuis le **serveur du Supabase interne**, tous en **HTTPS 443** :

| Flux | Depuis | Vers | Usage |
|---|---|---|---|
| 7 | conteneur des fonctions | tenant Varonis (`<tenant>.varonis.io`, valeur de `VARONIS_BASE_URL`) | alertes et posture des données |
| 10 | conteneur des fonctions | `gateway.qg2.apps.qualys.eu`, `qualysapi.qg2.apps.qualys.eu` | inventaire CSAM, applications web |
| 11 | conteneur de la base (`pg_net`) | `qualysapi.qg2.apps.qualys.eu` | lectures longues (actifs, vulnérabilités, conformité) |

Les conteneurs sortent avec l'adresse du serveur : la règle se pose sur le serveur.
La résolution DNS de ces noms doit fonctionner dans les conteneurs.

**Si la sortie Internet passe par un proxy**, le déclarer aux deux conteneurs dans
`docker-compose.yml` (variables `HTTPS_PROXY` et `NO_PROXY=kong,localhost,127.0.0.1`) :
les fonctions (Deno) et `pg_net` (libcurl, dans le conteneur de la base) les lisent au
démarrage.

**Test du flux 11**, depuis l'éditeur SQL de la base interne (aucun identifiant envoyé) :

```sql
SELECT net.http_get('https://qualysapi.qg2.apps.qualys.eu/msp/about.php');
-- quelques secondes plus tard :
SELECT status_code, error_msg FROM net._http_response ORDER BY created DESC LIMIT 1;
```

Un code HTTP (401 attendu, sans identifiants) : flux ouvert. `error_msg` renseigné
(délai dépassé, connexion refusée, nom introuvable) : flux fermé.

Les flux 7 et 10 se vérifient à l'étape 8 (onglets Varonis et Qualys).

## 1. Préparer les secrets

À ranger dans le coffre habituel, jamais dans un ticket ni un message :

| Secret | Valeur |
|---|---|
| `VARONIS_BASE_URL` | adresse du tenant Varonis (même valeur qu'aujourd'hui) |
| `VARONIS_API_KEY` | clé d'API Varonis (lecture seule, sans expiration) |
| `QUALYS_USERNAME`, `QUALYS_PASSWORD` | compte de service Qualys (lecture seule) |
| `QUALYS_BASE_URL` | facultatif, par défaut `https://qualysapi.qg2.apps.qualys.eu` |
| `POSTURE_CRON_SECRET` | **nouvelle** valeur aléatoire longue : `openssl rand -hex 32` |

## 2. Arrêter les calculs sur l'instance actuelle

Pour qu'une seule instance interroge Varonis et Qualys (Qualys n'accepte que 2 appels
simultanés). Dans l'éditeur SQL de l'**instance actuelle**, de préférence quand aucun
calcul ne tourne (en journée) :

```sql
SELECT cron.unschedule(jobname) FROM cron.job
 WHERE jobname IN ('varonis-posture-nuit', 'varonis-posture-avance', 'qualys-nuit', 'qualys-avance');

-- Aucun calcul en cours (les deux requêtes doivent renvoyer 0) :
SELECT count(*) FROM public.varonis_posture_snapshots WHERE status = 'running';
SELECT count(*) FROM public.qualys_snapshots WHERE status = 'running';
```

L'instance actuelle n'est pas modifiée par ailleurs : elle reste un retour arrière possible
(étape 9).

## 3. Appliquer les migrations sur la base interne

Depuis le dossier du dépôt, sur le serveur, **dans cet ordre** (chaque fichier peut être
rejoué sans risque) :

```bash
for f in \
  20261021090000_securisation_acces_donnees \
  20261023090000_varonis_posture_snapshots \
  20261027090000_varonis_posture_summary \
  20261028090000_varonis_posture_lists \
  20261028100000_varonis_alerts_cache \
  20261116090000_qualys_snapshots \
  20261119090000_qualys_vuln_index \
  20261120090000_qualys_fixed_daily \
  20261124090000_qualys_details \
  20261125090000_qualys_details_steps \
  20261127090000_profils \
  20261127100000_profils_liste \
  20261130090000_profils_tables_outils
do
  echo "== $f"
  docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/migrations/$f.sql || break
done
```

La boucle s'arrête à la première erreur : la corriger avant de continuer.

> **Profils** : la migration `profils` donne le profil **RSSI à tous les comptes existants**
> de la base interne (pour ne bloquer personne). Les ajuster à l'étape 7.

## 4. Reprendre l'historique

Depuis un poste ou le serveur qui joint les deux bases (`psql` installé) :

```bash
SOURCE_DB_URL="postgresql://postgres:<mot de passe>@<hôte de l'instance actuelle>:5432/postgres" \
CIBLE_PSQL="docker exec -i supabase-db psql -U postgres -d postgres" \
./scripts/reprise_historique.sh
```

Le script copie les photos Varonis et Qualys terminées, l'index des vulnérabilités, les
corrections jour par jour, les fiches de vulnérabilités et l'avancement (curseur des
corrections, dates de conformité). Il ne copie ni les listes nominatives Varonis, ni le
cache des alertes, ni le détail par actif Qualys : le premier calcul les recrée.
Tout est écrit en une seule transaction ; le script refuse d'écrire si les tables sont
déjà remplies.

## 5. Déployer les fonctions

1. Ajouter les secrets de l'étape 1 aux variables du service `functions` dans
   `docker-compose.yml` (comme ceux de BitSight et Cortex).
2. Copier les dossiers suivants de `supabase/functions/` dans `volumes/functions/` sur le
   serveur (les quatre premiers sont des mises à jour : ils vérifient désormais le profil) :
   `bitsight-proxy`, `cortex-proxy`, `qradar-proxy`, `process-file`, `varonis-proxy`,
   `qualys-proxy`.
3. Recréer le conteneur pour qu'il lise les nouvelles variables :
   `docker compose up -d --force-recreate functions`.

## 6. Planifier les calculs de nuit

Dans l'éditeur SQL de la base interne :

1. `supabase/sql/planification_posture_varonis.sql` en remplaçant :
   - l'URL par `http://kong:8000/functions/v1/varonis-proxy` ;
   - la clé anon par celle du Supabase interne (`ANON_KEY` du fichier `.env`) ;
   - le secret par la valeur de `POSTURE_CRON_SECRET` de l'étape 1.
2. Puis `supabase/sql/planification_qualys.sql` (il réutilise la clé anon et le secret
   rangés à l'étape précédente) avec l'URL `http://kong:8000/functions/v1/qualys-proxy`.

Vérification :

```sql
SELECT jobname, schedule FROM cron.job ORDER BY jobname;
-- quatre tâches : qualys-avance, qualys-nuit (0 20 * * *), varonis-posture-avance, varonis-posture-nuit (0 4 * * *)
```

## 7. Site et profils

1. Reconstruire et déployer l'image du site (voir le README, « Build et image Docker »).
2. Se connecter avec un compte RSSI, aller dans **Paramètres → Utilisateurs et profils**
   et attribuer à chacun son profil :
   - **RSSI** : tout voir, tout modifier, gérer les profils ;
   - **Équipe SSI** : tout voir, en lecture seule ;
   - **DSI** : Monitoring SI et Rapports, en lecture seule ;
   - **Audit interne** : tout sauf Monitoring SI et Rapports, en lecture seule.

## 8. Vérifier

- **Onglet Varonis** : les alertes s'affichent (quelques minutes au premier passage) :
  le flux 7 est ouvert. La posture affiche la dernière photo reprise ; l'inventaire des
  comptes revient après le premier calcul de nuit.
- **Onglet Qualys** : la dernière photo reprise s'affiche, sans le détail par actif
  (« disponible après le prochain calcul de nuit »).
- **Premier calcul** : soit attendre la nuit, soit le lancer tout de suite :

  ```sql
  SELECT public.call_varonis_posture(true);
  SELECT public.call_qualys(true);
  ```

- **Lendemain** : requêtes de `supabase/sql/controles_planification.sql`. Attendu :
  Varonis 35 indicateurs terminés, 0 en erreur ; Qualys `done`, détail disponible, sans
  `csamerror` ni `waserror` (ce qui confirme le flux 10).

## 9. Retour arrière, puis arrêt de l'instance actuelle

- **Retour arrière** (si l'étape 8 échoue) : sur la base interne, désactiver les quatre
  tâches (`SELECT cron.unschedule(...)`, comme à l'étape 2) ; sur l'instance actuelle,
  relancer `planification_posture_varonis.sql` et `planification_qualys.sql`. Les tables
  copiées sur la base interne peuvent rester : elles ne gênent rien.
- **Arrêt** (après une à deux semaines sans incident) : supprimer les secrets Varonis et
  Qualys de l'instance actuelle, puis l'instance elle-même.

# Mise en production de Varonis et Qualys sur le Supabase interne

BitSight et Cortex XSIAM tournent déjà sur le Supabase interne. Cette procédure y ajoute Varonis
et Qualys, les profils d'accès, et reprend l'historique déjà calculé (courbes d'évolution,
délais de correction, cache des fiches Qualys).

**Qui fait quoi** : le RSSI fait tout ce qui passe par le Studio (éditeur SQL) et
l'application ; la DSI fait ce qui demande l'accès au serveur (secrets, fichiers des
fonctions, redémarrage, reprise de l'historique, image du site).

| Étape | Qui | Quoi |
|---|---|---|
| 0 | Réseau | Ouverture des flux (demande déjà envoyée) |
| 1 | RSSI | Test du flux Qualys depuis la base |
| 2 | RSSI | Arrêt des calculs sur l'instance actuelle |
| 3 | RSSI | Migrations sur la base interne |
| 4 | RSSI | Construction et envoi de l'image du site |
| 4 bis | DSI | Secrets, fonctions, reprise de l'historique, mise à jour du site |
| 5 | RSSI | Planification des calculs de nuit |
| 6 | RSSI | Profils et vérifications |
| 7 | RSSI / DSI | Retour arrière éventuel, puis arrêt de l'instance actuelle |

Les étapes 2 à 5 se font d'une traite, en journée (les calculs démarrent à 4 h UTC pour
Varonis et à 20 h UTC pour Qualys).

---

## 0. Ouverture des flux (équipe réseau)

Depuis le serveur du Supabase interne, en HTTPS 443 : tenant Varonis (`<tenant>.varonis.io`),
`qualysapi.qg2.apps.qualys.eu` et `gateway.qg2.apps.qualys.eu`. Si la sortie passe par un
proxy, la DSI le déclare aux conteneurs des fonctions et de la base (étape 4).

## 1. Tester le flux Qualys depuis la base (RSSI, Studio)

```sql
CREATE EXTENSION IF NOT EXISTS pg_net;
SELECT net.http_get('https://qualysapi.qg2.apps.qualys.eu/msp/about.php');
-- quelques secondes plus tard :
SELECT status_code, error_msg FROM net._http_response ORDER BY created DESC LIMIT 1;
```

Un code HTTP (401 attendu, sans identifiants) : flux ouvert. `error_msg` renseigné : flux
fermé, à signaler à l'équipe réseau. Les flux Varonis et Gateway se vérifient à l'étape 6.

## 2. Arrêter les calculs sur l'instance actuelle (RSSI, Studio de l'instance actuelle)

Pour qu'une seule instance interroge Varonis et Qualys (Qualys n'accepte que 2 appels
simultanés). En journée, quand aucun calcul ne tourne :

```sql
SELECT cron.unschedule(jobname) FROM cron.job
 WHERE jobname IN ('varonis-posture-nuit', 'varonis-posture-avance', 'qualys-nuit', 'qualys-avance');

-- Aucun calcul en cours (les deux requêtes doivent renvoyer 0) :
SELECT count(*) FROM public.varonis_posture_snapshots WHERE status = 'running';
SELECT count(*) FROM public.qualys_snapshots WHERE status = 'running';
```

L'instance actuelle n'est pas modifiée par ailleurs : elle reste un retour arrière possible.

## 3. Appliquer les migrations (RSSI, Studio du Supabase interne)

Coller puis exécuter le contenu de chaque fichier de `supabase/migrations/`, **dans cet
ordre** (chaque fichier peut être rejoué sans risque) :

1. `20261021090000_securisation_acces_donnees.sql`
2. `20261023090000_varonis_posture_snapshots.sql`
3. `20261027090000_varonis_posture_summary.sql`
4. `20261028090000_varonis_posture_lists.sql`
5. `20261028100000_varonis_alerts_cache.sql`
6. `20261116090000_qualys_snapshots.sql`
7. `20261119090000_qualys_vuln_index.sql`
8. `20261120090000_qualys_fixed_daily.sql`
9. `20261124090000_qualys_details.sql`
10. `20261125090000_qualys_details_steps.sql`
11. `20261127090000_profils.sql`
12. `20261127100000_profils_liste.sql`
13. `20261130090000_profils_tables_outils.sql`

En cas d'erreur, s'arrêter et corriger avant de passer au fichier suivant.

> **Profils** : la migration `profils` donne le profil **RSSI à tous les comptes existants**
> de la base interne (pour ne bloquer personne). Les ajuster à l'étape 6.

## 4. Image du site (RSSI)

Depuis le dépôt, avec le `.env` du Supabase interne (les variables `VITE_*` sont figées au
moment du build) :

```bash
npm ci
npm run build
docker build --no-cache -t pki-app .
docker tag pki-app:latest infragit-moe.als.lan/ssi/pki-frontend:latest
docker push infragit-moe.als.lan/ssi/pki-frontend:latest
```

## 4 bis. Partie serveur (DSI)

Prérequis : étapes 3 et 4 terminées. Le RSSI transmet les valeurs des secrets par le coffre
habituel (jamais par ticket ni message) :

| Secret | Valeur |
|---|---|
| `VARONIS_BASE_URL` | adresse du tenant Varonis |
| `VARONIS_API_KEY` | clé d'API Varonis (lecture seule, sans expiration) |
| `QUALYS_USERNAME`, `QUALYS_PASSWORD` | compte de service Qualys (lecture seule) |
| `QUALYS_BASE_URL` | facultatif, par défaut `https://qualysapi.qg2.apps.qualys.eu` |
| `POSTURE_CRON_SECRET` | valeur aléatoire longue générée par le RSSI (`openssl rand -hex 32`) |

1. **Proxy** (seulement si la sortie Internet en passe par un) : déclarer `HTTPS_PROXY` et
   `NO_PROXY=kong,localhost,127.0.0.1` aux services `functions` et `db` de
   `docker-compose.yml`.
2. **Secrets** : les ajouter aux variables du service `functions` de `docker-compose.yml`
   (comme ceux de BitSight et Cortex).
3. **Fonctions** : copier les dossiers `bitsight-proxy`, `cortex-proxy`, `qradar-proxy`,
   `process-file`, `varonis-proxy` et `qualys-proxy` de `supabase/functions/` dans
   `volumes/functions/` (les quatre premiers sont des mises à jour : ils vérifient désormais
   le profil), puis `docker compose up -d --force-recreate functions` (et `db` si l'étape 1
   a été faite).
4. **Reprise de l'historique**, depuis le dépôt, sur une machine qui joint les deux bases :

   ```bash
   SOURCE_DB_URL="postgresql://postgres:<mot de passe>@<hôte de l'instance actuelle>:5432/postgres" \
   CIBLE_PSQL="docker exec -i supabase-db psql -U postgres -d postgres" \
   ./scripts/reprise_historique.sh
   ```

   Le script copie les photos Varonis et Qualys terminées, l'index des vulnérabilités, les
   corrections jour par jour, les fiches de vulnérabilités et l'avancement. Il ne copie ni
   les listes nominatives Varonis, ni le cache des alertes, ni le détail par actif Qualys.
   Tout est écrit en une seule transaction ; il refuse d'écrire si les tables sont déjà
   remplies.
5. **Site** : récupérer la nouvelle image (`docker pull infragit-moe.als.lan/ssi/pki-frontend:latest`)
   et redémarrer le conteneur du site.
6. **Clé anon** : communiquer au RSSI la clé anon du Supabase interne (`ANON_KEY` du
   fichier `.env`), nécessaire à l'étape 5 si le Studio ne l'affiche pas.

## 5. Planifier les calculs de nuit (RSSI, Studio du Supabase interne)

1. Exécuter `supabase/sql/planification_posture_varonis.sql` en remplaçant :
   - l'URL par `http://kong:8000/functions/v1/varonis-proxy` ;
   - la clé anon par celle du Supabase interne ;
   - le secret par la valeur de `POSTURE_CRON_SECRET`.
2. Puis `supabase/sql/planification_qualys.sql` (il réutilise la clé anon et le secret
   rangés à l'étape précédente) avec l'URL `http://kong:8000/functions/v1/qualys-proxy`.

Vérification :

```sql
SELECT jobname, schedule FROM cron.job ORDER BY jobname;
-- quatre tâches : qualys-avance, qualys-nuit (0 20 * * *), varonis-posture-avance, varonis-posture-nuit (0 4 * * *)
```

## 6. Profils et vérifications (RSSI, application)

1. **Paramètres → Utilisateurs et profils** : attribuer à chacun son profil (RSSI, équipe
   SSI, DSI, auditeur).
2. **Onglet Varonis** : les alertes s'affichent (quelques minutes au premier passage) : le
   flux Varonis est ouvert. La posture affiche la dernière photo reprise ; l'inventaire des
   comptes revient après le premier calcul de nuit.
3. **Onglet Qualys** : la dernière photo reprise s'affiche, sans le détail par actif
   (« disponible après le prochain calcul de nuit »).
4. **Premier calcul** : attendre la nuit, ou le lancer tout de suite dans le Studio :

   ```sql
   SELECT public.call_varonis_posture(true);
   SELECT public.call_qualys(true);
   ```

5. **Lendemain** : requêtes de `supabase/sql/controles_planification.sql`. Attendu :
   Varonis 35 indicateurs terminés, 0 en erreur ; Qualys `done`, détail disponible, sans
   erreur d'inventaire ni d'applications web (ce qui confirme le flux Gateway).

## 7. Retour arrière, puis arrêt de l'instance actuelle

- **Retour arrière** (si l'étape 6 échoue) : dans le Studio du Supabase interne, retirer les
  quatre tâches (`SELECT cron.unschedule(...)`, comme à l'étape 2) ; dans celui de l'instance
  actuelle, relancer `planification_posture_varonis.sql` et `planification_qualys.sql`.
- **Arrêt** (après une à deux semaines sans incident) : supprimer les secrets Varonis et
  Qualys de l'instance actuelle, puis l'instance elle-même.

---

## Netskope (ajout ultérieur)

Même répartition que pour Varonis et Qualys : le RSSI passe par le Studio et l'application, la
DSI par le serveur. **Un seul passage de la DSI** : toute la logique réglable est dans la base.

1. **Réseau** : depuis le serveur du Supabase interne vers `<tenant>.goskope.com`, en HTTPS 443.
2. **Netskope (administrateur du tenant)** : compte de service avec un rôle en **consultation
   seule** sur les événements (applications, pages, réseau), les alertes et incidents, l'état
   des clients et l'infrastructure Private Access.
3. **Migration (RSSI, Studio)** : `supabase/migrations/20261208090000_netskope.sql`.
4. **DSI** : copier `supabase/functions/netskope-proxy` dans `volumes/functions/`, ajouter
   `NETSKOPE_TENANT` (`<tenant>.goskope.com`) et `NETSKOPE_API_TOKEN` (transmis par le coffre)
   aux variables du service `functions`, puis `docker compose up -d --force-recreate functions`.
   `POSTURE_CRON_SECRET` y est déjà.
5. **Site (RSSI puis DSI)** : nouvelle image, comme à l'étape 4, puis pull.
6. **Contrôle (RSSI, Studio)** : après le premier calcul, `status` et `http_status` de la table
   `netskope_results` (403 = droit manquant sur le jeton). Les requêtes se règlent dans la table
   `netskope_queries` (champs, filtres). Syntaxe validée : compteur `champ,total:count(_id)` avec
   `groupbys=champ`, somme `champ,octets:sum(client_bytes)`, filtre `ccl in ['poor','low']`.
   À vérifier en priorité : le filtre IA générative `appcategory eq 'Generative AI'`.
7. **Planification (RSSI, Studio)** : `supabase/sql/planification_netskope.sql` avec l'URL
   `http://kong:8000/functions/v1/netskope-proxy`, puis `SELECT public.call_netskope();` pour
   un premier calcul. Contrôle le lendemain : requête Netskope de
   `supabase/sql/controles_planification.sql`.

### Netskope : découpage par domaine (évolution)

1. **Migration (RSSI, Studio)** : `supabase/migrations/20261210090000_netskope_domaines.sql`
   (table `rh_domaines`, colonnes `split_domain`, `by_domain`, `match_rate`). Elle épure aussi
   le catalogue : 14 requêtes au lieu de 16 (voir les notes de version). Contrôle :
   `SELECT count(*) FROM public.netskope_queries;` doit renvoyer 14.
2. **Ticket DSI** : remplacer le dossier `netskope-proxy` (il contient désormais `index.ts` et
   `domains.ts`), puis `docker compose up -d --force-recreate functions`. Aucune nouvelle
   variable.
3. **Site (RSSI puis DSI)** : nouvelle image.
4. **Import RH (RSSI)** : onglet Netskope, carte « Référentiel RH » : choisir le fichier Excel ou CSV,
   vérifier les colonnes `E_MAIL` et `DOMAINE`, puis **Importer**. Seules l'empreinte SHA-256 de
   l'e-mail et le domaine quittent le navigateur. À refaire à chaque mise à jour de la base RH.
5. **Calcul (RSSI, Studio)** : `SELECT public.call_netskope();` (plusieurs fois à 2 minutes
   d'intervalle) : les 60 derniers jours sont recalculés avec le découpage. Contrôle :
   `SELECT query_key, round(avg(match_rate) * 100) AS rattache_pct FROM public.netskope_results
   WHERE by_domain IS NOT NULL GROUP BY 1;`

### Netskope : correction de la période (décembre 2026)

Netskope ignorait la période demandée : chaque « journée » enregistrée contenait en réalité tout
l'historique conservé par Netskope (environ 100 fois trop). La fonction écrit désormais la
période dans la requête (`timestamp gte … and timestamp lt …`), ce qui a été vérifié contre
Advanced Analytics à l'octet près.

1. **Ticket DSI** : remplacer le dossier `netskope-proxy` (avec qualys-proxy), puis
   `docker compose up -d --force-recreate functions`. Aucune nouvelle variable. La migration
   `20261210090000_netskope_domaines.sql` doit être passée avant.
2. **Après le déploiement seulement (RSSI, Studio)** : effacer les résultats faux.
   `DELETE FROM public.netskope_results;`
3. **Recalcul (RSSI, Studio)** : `SELECT public.call_netskope();` toutes les 2 minutes, jusqu'à
   ce que les 60 derniers jours soient remplis. Contrôle :
   `SELECT period_start, count(*) FROM public.netskope_results GROUP BY 1 ORDER BY 1 DESC;`
   (une ligne par requête du catalogue et par jour).
   Un statut 500 « WorkerRequestCancelled » dans `net._http_response` signale un passage coupé
   au bout d'une minute (version antérieure au budget de 20 s) : les journées déjà calculées
   sont gardées, il suffit de relancer.
4. **Contrôle (RSSI)** : onglet Netskope sur « Dernier(s) 1 jour », comparé avec Advanced
   Analytics sur la même journée (fuseau UTC).

### Netskope : classements complets (décembre 2026)

Netskope ne trie pas les lignes qu'il renvoie : avec une limite de 200, le classement des
applications à risque prenait 200 applications au hasard (Yahoo Mail, la plus forte, manquait)
et la carte affichait « 200 ». La fonction demande désormais toutes les lignes d'un classement,
les trie, garde les 200 plus fortes (le reste dans « Autres ») et enregistre la liste complète
des noms : le nombre d'applications est exact, sur un jour comme sur une période.

1. **Ticket DSI** : remplacer le dossier `netskope-proxy` (il porte aussi le budget de 20 s),
   puis `docker compose up -d --force-recreate functions`. Aucune nouvelle variable.
2. **Site (RSSI puis DSI)** : nouvelle image.
3. **Après le déploiement (RSSI, Studio)** : recalculer les classements longs.
   `DELETE FROM public.netskope_results WHERE query_key IN ('shadow_risky_apps',
   'compromised_credentials', 'dlp_by_app', 'genai_users', 'genai_dlp', 'uba_alerts');`
   puis `SELECT public.call_netskope();` toutes les 2 minutes jusqu'à ce que les 60 jours
   soient revenus.
4. **Contrôle** : onglet Shadow IT sur un jour ; le nombre d'applications et les premiers pavés
   correspondent à Advanced Analytics (Page Events, CCL poor/low, dimension Application).

### Netskope : état des postes comme la console (décembre 2026)

Sans filtre de date, l'état des postes comptait toutes les fiches conservées par Netskope
(5 359 postes, dont d'anciens postes) contre 2 394 dans la console (Client Netskope >
Appareils, « Last 1 day »), et lisait l'état du compte utilisateur au lieu de celui du client.
La fonction compte désormais les postes vus depuis le début de la journée, et la requête
regroupe par statut du client (0 = activé, 1 = désactivé).

1. **Ticket DSI** : remplacer le dossier `netskope-proxy` (peut partir avec le ticket des
   classements complets), puis `docker compose up -d --force-recreate functions`.
2. **Après le déploiement (RSSI, Studio)** : migration
   `20261221090000_netskope_postes.sql`, puis
   `DELETE FROM public.netskope_results WHERE query_key = 'clients_status';` et
   `SELECT public.call_netskope();` toutes les 2 minutes jusqu'à `"remaining": 0`.
3. **Site** : nouvelle image (libellés Activé / Désactivé).
4. **Contrôle** : onglet Postes sur « Dernier(s) 1 jour » ; le total et les postes activés sont
   proches de la console, période « Last 1 day ».
   Les jours d'avant le déploiement sont approximatifs : un poste revu depuis n'y est plus
   compté le jour où il a été vu pour la dernière fois avant.

### Netskope : état des postes relevé à midi (décembre 2026)

L'état du client (activé ou désactivé) est un état du moment : mesuré pendant le calcul de nuit,
il comptait les postes éteints comme désactivés (1 408 contre environ 460 en journée). Netskope
n'en garde pas l'historique. La fonction prend donc une photo par jour, au premier passage après
11 h UTC, parmi les postes vus depuis minuit. Le calcul de nuit ne touche plus aux postes.

1. **Ticket DSI** : remplacer le dossier `netskope-proxy`, puis
   `docker compose up -d --force-recreate functions`.
2. **Après le déploiement (RSSI, Studio)**, en un bloc :
   `SELECT cron.schedule('netskope-postes', '10 11 * * *', $$ SELECT public.call_netskope() $$);`
   `DELETE FROM public.netskope_results WHERE query_key = 'clients_status';`
   `DELETE FROM public.netskope_queries WHERE key = 'test_evt';`
3. **Site** : nouvelle image (textes des infobulles).
4. **Contrôle** : le lendemain, onglet Postes sur « Dernier(s) 1 jour », comparé à la console
   « Last 1 day » relevée vers midi. L'onglet se remplit un jour après l'autre, sans historique.

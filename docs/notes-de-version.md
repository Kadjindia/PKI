# Notes de version · Tableau de bord SSI

Ce qui change pour les utilisateurs à chaque mise en production, de la plus récente à la plus
ancienne.

> **Tenue du document**
> - Chaque évolution est ajoutée dans **« En préparation »** au moment où elle est faite.
> - À la mise en production, cette rubrique devient une version datée. Le numéro de version est
>   reporté dans `package.json`.
> - Numérotation : **majeure** pour un changement d'hébergement ou de droits d'accès, **mineure**
>   pour une nouvelle fonctionnalité, **correctif** pour une correction seule.
> - Rubriques : Nouveautés, Améliorations, Corrections, Sécurité, Retraits. Une ligne par
>   changement, en langage courant, du point de vue de l'utilisateur.

---

## En préparation

### Nouveautés

- Netskope : tableau de bord de pilotage en 5 axes (surface d'attaque et Shadow IT, fuites de
  données, IA générative, culture cyber, couverture des postes), avec 6 indicateurs de synthèse
  et leur évolution mensuelle. Calcul chaque matin à 5 h 30 UTC, données agrégées uniquement.
- Netskope : les requêtes sont rangées dans un catalogue en base, réglable depuis le Studio sans
  redéployer la fonction.
- Netskope : outil de diagnostic réservé au RSSI (onglet Netskope, adresse terminée par
  `?diag=1`) : test des accès en lecture seule et essai des requêtes du catalogue.
- Netskope : catalogue calé sur le tenant (noms de champs, valeurs et syntaxe vérifiés). Nouvel
  indicateur « identifiants compromis » ; taux d'abandon après avertissement calculé comme
  1 − (poursuivi + contourné) / avertis.
- Netskope : indicateurs par domaine, à partir de la base RH importée par le RSSI (onglet
  Netskope, fichier Excel ou CSV). Filtre « Périmètre » et tableau de comparaison des domaines (totaux et valeurs pour
  100 utilisateurs actifs), avec le taux d'activité rattachée. Seules l'empreinte de l'e-mail
  (calculée dans le navigateur) et le domaine sont stockés ; seuls des totaux par domaine sont
  enregistrés.
- Netskope : catalogue recentré sur les indicateurs de décision. Ajouts : applications gérées
  (part de l'activité, indicateur de synthèse), appareils non gérés, comportements anormaux
  (UBA), alertes DLP par application, incidents DLP par sévérité, nouvelles applications à
  risque du mois. Retraits : versions du client, Private Access (publishers et applications
  privées), envois DLP bloqués par canal, incidents par statut, marquage « non validée » et
  instances personnelles. L'indicateur de synthèse « Fuites bloquées » devient « Identifiants
  compromis ».
- Netskope : écran réorganisé en onglets (Synthèse, Shadow IT, Fuites de données, IA
  générative, Culture cyber, Postes, Domaines). La Synthèse montre les 6 chiffres clés avec leur
  état (bon, à surveiller, alerte), leur évolution sur 6 mois et les points d'attention du mois.
  Chaque thème s'ouvre sur 3 grands chiffres et a ses propres visuels : aire et pavés des
  applications (Shadow IT), colonnes empilées par action et barre des sévérités (Fuites de
  données), courbes et anneau par outil (IA générative), jauge, entonnoir et courbe du taux
  d'abandon (Culture cyber), anneau avec cible de 98 % et grille de 100 cases (Postes). Les
  domaines sont comparés sur une carte de chaleur. Le bleu porte les données, trois couleurs au
  plus distinguent les séries ; le vert, l'orange et le rouge restent réservés aux états. Une
  infobulle explique chaque indicateur. L'évolution d'un mois commencé est comparée aux mêmes
  jours du mois précédent.
- Netskope : chaque nombre dit ce qu'il compte (actions, alertes, incidents, postes, menaces).
  Les grands nombres sont abrégés sur les axes et au centre des anneaux (18 M, 750 k), et le
  total du mois de chaque série est écrit sous les courbes.
- Netskope, onglet Shadow IT : « Volume envoyé jour par jour » et « Où partent les données »
  sont côte à côte, à la même hauteur. Chaque pavé affiche le nom de l'application et le volume
  reçu (nom sur plusieurs lignes si besoin). Les applications de moins de 4 % du volume (6 %
  sur téléphone) sont regroupées dans un pavé
  « Autres » ; un clic sur ce pavé ouvre une fenêtre avec leur détail (nom, volume, part).
- Netskope : filtre de période comme sur Cortex et Varonis (« Dernier(s) » ou « Ce / Cette »,
  nombre, jours, mois ou années), par défaut les 30 derniers jours complets (heure UTC). Les
  évolutions comparent à la période précédente de même durée. L'historique de la Synthèse
  suit la période : par jour jusqu'à 45 jours, par semaine jusqu'à 6 mois, par mois au-delà.
  Le filtre de l'onglet Domaines demande le déploiement de la nouvelle version de
  netskope-proxy.
- Netskope : correction des chiffres. Netskope ignorait la période demandée et renvoyait tout
  son historique à chaque calcul (valeurs environ 100 fois trop fortes, presque identiques d'un
  jour à l'autre). La période est maintenant écrite dans chaque requête ; les chiffres
  concordent avec Advanced Analytics. Après le déploiement de netskope-proxy, les anciens
  résultats sont effacés et les 60 derniers jours recalculés.
- Netskope, Shadow IT : classement des applications à risque complet. Netskope ne triant pas ses
  réponses, l'écran ne voyait que 200 applications prises au hasard ; il reçoit maintenant
  toutes les applications, garde les plus fortes et compte le nombre exact d'applications
  distinctes sur la période (et les nouvelles). Le pavé « Autres » indique les petites
  applications non détaillées. Une période d'un seul jour affiche un message clair à la place de
  la courbe.
- Netskope : « Menaces bloquées » compte aussi les alertes Malware. L'API les renvoie avec
  l'action « Detection » (bloquées selon la console) et le filtre « bloqué » les écartait.
  Migration `20261217090000_netskope_menaces.sql`, puis recalcul de cet indicateur.
- Netskope : l'aide de « Applications gérées » précise qu'il s'agit de l'activité passant par les
  instances de l'entreprise (tenant d'entreprise), et non des applications approuvées du
  catalogue Netskope (« Sanctioned » dans la console, que l'API ne fournit pas).
- Netskope : les alertes sans application affichent « Application non identifiée » au lieu de « — ».
- Netskope : « Voir les N autres » sous les classements en barres (DLP par application, UBA, IA)
  ouvre la liste complète, avec le rang, le nombre et la part de chaque élément.
- Netskope : « Incidents DLP par sévérité » affiche toutes les sévérités (la sévérité basse,
  souvent la plus nombreuse, n'apparaissait que dans la barre).
- Netskope : le taux d'abandon après avertissement (Culture cyber, Synthèse) s'affiche avec
  2 décimales (99,97 % au lieu de « 100 % »), comme la part des utilisateurs qui poursuivent.
- Netskope : affichages remis au propre, surtout sur téléphone. Les noms d'applications longs
  passent sur 2 lignes au lieu d'être coupés, la légende de la jauge et l'étiquette « pic » ne
  débordent plus, les cartes de la Synthèse placent leur histogramme sous le chiffre sur petit
  écran, et les courbes en % ne montent plus au-delà de 100 %.
- Netskope, onglet Domaines : la colonne « Poursuivent après avertissement » affiche 2 décimales,
  et « < 0,01 % » au lieu de « 0 % » quand quelques personnes ont poursuivi.
- Netskope : infobulles revues. Elles ne répètent plus le titre (icône « i » et survol des
  graphiques) et chaque visuel a sa propre explication (jauge, courbes, pavés, postes sans
  client, avertissements affichés…).
- Netskope, onglet Postes : les parts s'affichent à 1 décimale (86,5 % partout au lieu de 86 % sur la
  carte et 86,5 % dans la légende). « Activité depuis des appareils non gérés » ne compte plus que
  les appareils non gérés, comme la gaufre, et signale à part les actions sans classement.
  « not configured » est traduit « Non configuré ».
- Netskope, onglet Postes : les postes sont comptés comme dans la console (postes vus dans la
  journée, environ 2 400 au lieu de 5 359 fiches conservées), selon le statut du client Netskope
  (Activé / Désactivé) et non plus l'état du compte utilisateur. Déploiement : netskope-proxy,
  migration 20261221090000, puis recalcul de clients_status.
- Netskope : l'outil de diagnostic (`?diag=1`, « Tester l'accès » et « Essayer ») est retiré
  du site et de la fonction, la recette des chiffres étant terminée. Les requêtes de test sont à
  supprimer dans le Studio.
- Netskope, onglet Postes : l'état des clients (activé / désactivé) est relevé chaque jour vers
  midi, quand les postes sont allumés, au lieu de la nuit où les postes éteints passaient pour
  désactivés. Nouveau passage planifié à 11 h 10 UTC.
- Qualys : une page de vulnérabilités que Qualys ne renvoie pas ne fait plus échouer le calcul de
  nuit. Les pages passent de 100 à 50 actifs (une page de 100 actifs atteignait 41,5 Mo). Si
  une page ne revient pas, la lecture redemande moins d'actifs à la fois (12, 3 puis 1) ; un
  actif qui bloque encore seul est ignoré, et l'écran Qualys indique le nombre d'actifs non lus
  cette nuit-là (leurs identifiants au survol).

### Limites connues

- Netskope : l'état des postes et Private Access ne sont pas découpés par domaine.
- Netskope : taux de faux positifs DLP non calculable tant que les incidents ne sont pas
  qualifiés dans Netskope (tous au statut « new »).
- Netskope : Top 5 Shadow IT établi sur la confiance faible (CCI « poor » et « low »), le
  marquage « application non validée » n'étant pas utilisé.

---

## 2.0.0 · 3 décembre 2026 · Mise en production sur le Supabase interne

Varonis et Qualys rejoignent BitSight et Cortex XSIAM sur le Supabase interne, avec des profils
d'accès.

### Nouveautés

**Varonis, onglet Alertes**
- Alertes réelles du tenant Varonis, actualisées toutes les 5 minutes.
- Filtres par période, par gravité, par statut, par menace et par source, combinables entre eux.
- Verdicts, alertes clôturées, escalades, et lien vers l'alerte dans la console Varonis.

**Varonis, onglet Posture des données**
- Photo calculée chaque nuit (4 h UTC), par zone : données ouvertes à tous, données sensibles,
  comptes inactifs, administrateurs inactifs, comptes expirés, propriétaires inactifs ou
  désactivés.
- Évolution de chaque indicateur d'une photo à l'autre.

**Varonis, inventaire des comptes**
- Administrateurs et comptes à privilèges, avec leurs rôles, leurs groupes (groupes sensibles
  signalés) et leurs applications.
- Vue par application et export CSV.

**Qualys VMDR**
- Photo calculée chaque soir (20 h UTC), présentée par axes de gouvernance.
- Vulnérabilités critiques corrigeables (QDS ≥ 90 avec correctif éditeur), sévérités 3 à 5.
- Délais de correction comparés à la politique de gestion des correctifs, mois par mois.
- Conformité (Policy Audit), mise à jour chaque semaine.
- Obsolescence : produits en fin de vie ou de support, regroupés.
- Inventaire des actifs (CSAM), Shadow IT et exposition Internet.
- Sécurité des applications web (WAS).
- Fiches détaillées par vulnérabilité et par actif, filtres communs à toute la page, export CSV.

**Profils d'accès**
- Quatre profils :
  - **RSSI** : tout voir et tout modifier ;
  - **Équipe SSI** : tout voir, en lecture seule ;
  - **DSI** : tableaux de bord des outils et rapports, en lecture seule ;
  - **Auditeur** : tout sauf les tableaux de bord des outils et les rapports, en lecture seule.
- Les onglets non autorisés sont masqués. Les droits sont aussi contrôlés côté serveur.
- Un nouveau compte n'a accès à rien tant que le RSSI ne lui a pas attribué de profil.

**Paramètres**
- Rubrique **Mon compte** : adresse e-mail, profil et modification du mot de passe.
- Rubrique **Apparence** : thème clair, sombre ou identique au système.
- Rubrique **Utilisateurs et profils** (RSSI seulement) : attribution des profils, recherche,
  comptes en attente signalés, tableau des droits de chaque profil.
- Les initiales de l'utilisateur remplacent son adresse e-mail dans l'en-tête.

### Améliorations

- Les écrans Varonis et Qualys lisent des résultats déjà calculés : affichage immédiat, sans
  attendre les outils.
- Les boutons de saisie, d'import et de suppression n'apparaissent que pour le profil RSSI.

### Corrections

- Fonctions des outils : la session de l'utilisateur est de nouveau reconnue avec la version
  actuelle de Supabase. Cela corrige l'erreur « Session invalide ».

### Sécurité

- Toutes les intégrations sont en lecture seule, avec des comptes de service dédiés.
- Les clés d'API restent côté serveur et ne sont jamais envoyées au navigateur.
- La session et le profil sont vérifiés à chaque appel ; les données sont filtrées par profil
  dans la base.
- Le code a fait l'objet d'une revue de qualité complète.

### Retraits

- Varonis : le bouton de calcul et le bouton d'actualisation sont retirés ; les calculs sont
  planifiés.
- Les données fictives de démonstration BitSight et Cortex sont retirées.

---

## 1.0.0 · Socle

- Tableau de bord des indicateurs SSI, avec import des fichiers sources et historique.
- Onglets Gouvernance, Sécurité opérationnelle, Sensibilisation, Messagerie et Risques.
- Monitoring : BitSight et Cortex XSIAM, en production sur le Supabase interne.
- Connexion par e-mail et mot de passe, réinitialisation du mot de passe.

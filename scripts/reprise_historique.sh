#!/usr/bin/env bash
# =============================================================================
# Reprise de l'historique Varonis et Qualys vers le Supabase interne
#
# Copie, de l'instance actuelle vers la base interne :
#   * varonis_posture_snapshots : photos terminées (courbes d'évolution) ;
#   * qualys_snapshots          : photos terminées ou en échec ;
#   * qualys_vulns              : index des vulnérabilités (recherche d'exposition) ;
#   * qualys_fixed_daily        : corrections jour par jour (délais réels, 13 mois) ;
#   * qualys_kb                 : fiches de vulnérabilités (évite de tout relire) ;
#   * qualys_meta               : curseur des corrections, dates de conformité, reprise.
# Ne sont PAS copiés : les listes nominatives Varonis, le cache des alertes, le détail
# par actif de Qualys et les pages de calcul ; le premier calcul de nuit les recrée.
#
# Prérequis : migrations appliquées sur la base interne, tâches planifiées arrêtées
# sur l'instance actuelle, tables cibles encore vides (le script s'arrête sinon).
#
# Usage :
#   SOURCE_DB_URL="postgresql://postgres:…@…:5432/postgres" \
#   CIBLE_PSQL="docker exec -i supabase-db psql -U postgres -d postgres" \
#   ./scripts/reprise_historique.sh
#
#   SOURCE_DB_URL : chaîne de connexion de l'instance actuelle (lecture seule suffit) ;
#   CIBLE_PSQL    : commande psql vers la base interne (par défaut celle ci-dessus).
# L'import se fait en une seule transaction : en cas d'erreur, rien n'est écrit.
# =============================================================================
set -euo pipefail

: "${SOURCE_DB_URL:?Renseigner SOURCE_DB_URL (instance actuelle)}"
CIBLE_PSQL="${CIBLE_PSQL:-docker exec -i supabase-db psql -U postgres -d postgres}"

src() { psql "$SOURCE_DB_URL" -X -v ON_ERROR_STOP=1 -At "$@"; }
cible() { $CIBLE_PSQL -X -v ON_ERROR_STOP=1 -At "$@"; }

# Table -> filtre des lignes copiées, et colonnes remplacées à la copie
declare -A FILTRE=(
  [varonis_posture_snapshots]="WHERE status = 'done'"
  [qualys_snapshots]="WHERE status <> 'running'"
  [qualys_vulns]="WHERE snapshot_id IN (SELECT id FROM public.qualys_snapshots WHERE status <> 'running')"
  [qualys_fixed_daily]=""
  [qualys_kb]=""
  [qualys_meta]=""
)
# Comptes de l'instance actuelle inconnus de la base interne ; verrous remis à zéro
declare -A REMPLACE=(
  [requested_by]="NULL::uuid"
  [step_lock_until]="'epoch'::timestamptz"
)
ORDRE=(varonis_posture_snapshots qualys_snapshots qualys_vulns qualys_fixed_daily qualys_kb qualys_meta)

echo "1. Vérification de la base interne"
for t in "${ORDRE[@]}"; do
  n=$(cible -c "SELECT count(*) FROM public.$t" | tr -d '[:space:]')
  if [[ "$n" != "0" ]]; then
    echo "   public.$t contient déjà $n ligne(s) : reprise arrêtée (rien n'a été écrit)." >&2
    exit 1
  fi
done
echo "   tables cibles vides"

echo "2. Copie de l'instance actuelle vers la base interne (une seule transaction)"
# Les données passent directement d'une base à l'autre : si la lecture échoue en cours
# de route, la transaction n'est pas validée et la base interne reste inchangée.
{
  echo "BEGIN;"
  for t in "${ORDRE[@]}"; do
    # Colonnes de la table cible, présentes aussi dans la source
    cols_cible=$(cible -c "SELECT string_agg(column_name, ' ' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '$t'")
    cols_source=" $(src -c "SELECT string_agg(column_name, ' ') FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '$t'") "
    liste=(); select=()
    for c in $cols_cible; do
      [[ "$cols_source" == *" $c "* ]] || continue
      liste+=("\"$c\"")
      select+=("${REMPLACE[$c]:-\"$c\"}")
    done
    IFS=,; colonnes="${liste[*]}"; valeurs="${select[*]}"; unset IFS
    echo "COPY public.$t ($colonnes) FROM stdin;"
    src -c "COPY (SELECT $valeurs FROM public.$t ${FILTRE[$t]}) TO STDOUT"
    echo '\.'
    echo "   public.$t : $(src -c "SELECT count(*) FROM public.$t ${FILTRE[$t]}") ligne(s)" >&2
  done
  echo "COMMIT;"
} | cible -q

echo "3. Contrôle"
for t in "${ORDRE[@]}"; do
  echo "   public.$t : $(cible -c "SELECT count(*) FROM public.$t") ligne(s)"
done
echo "Reprise terminée."

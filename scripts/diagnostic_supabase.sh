#!/usr/bin/env bash
# =============================================================================
# Diagnostic du Supabase interne pour le tableau de bord SSI (lecture seule)
#
# À lancer sur le serveur, depuis le dossier du docker-compose de Supabase :
#   bash diagnostic_supabase.sh > diagnostic.txt 2>&1
# puis transmettre diagnostic.txt. Aucune valeur secrète n'est affichée : seulement
# des noms de variables, des états, des codes HTTP et des extraits de journaux.
# =============================================================================
set -u

titre() { printf '\n==================== %s ====================\n' "$1"; }
ok() { printf '  [OK] %s\n' "$1"; }
ko() { printf '  [KO] %s\n' "$1"; }

conteneur() { docker ps --format '{{.Names}}' | grep -E "$1" | head -1; }
FN=$(conteneur 'edge-functions|functions')
DB=$(conteneur 'supabase-db|[-_]db[-_]?')
KONG=$(conteneur 'kong')

titre "1. Conteneurs"
docker ps --format '  {{.Names}}  |  {{.Image}}  |  {{.Status}}'
[ -n "$FN" ] && ok "fonctions : $FN" || ko "conteneur des fonctions introuvable"
[ -n "$DB" ] && ok "base : $DB" || ko "conteneur de la base introuvable"
[ -n "$KONG" ] && ok "passerelle : $KONG" || ko "conteneur kong introuvable"

titre "2. Variables vues par le conteneur des fonctions (noms seulement)"
if [ -n "$FN" ]; then
  VARS=$(docker exec "$FN" env | cut -d= -f1)
  for v in SUPABASE_URL SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY \
           VARONIS_BASE_URL VARONIS_API_KEY POSTURE_CRON_SECRET QUALYS_USERNAME QUALYS_PASSWORD \
           BITSIGHT_TOKEN BITSIGHT_COMPANY_GUID CORTEX_FQDN CORTEX_API_KEY_ID CORTEX_API_KEY; do
    if echo "$VARS" | grep -qx "$v"; then
      vide=$(docker exec "$FN" sh -c "[ -z \"\${$v}\" ] && echo vide")
      [ "$vide" = "vide" ] && ko "$v présente mais VIDE" || ok "$v"
    else
      ko "$v ABSENTE"
    fi
  done
  echo "  SUPABASE_URL = $(docker exec "$FN" sh -c 'echo $SUPABASE_URL')"
  echo "  Autres variables (noms) : $(echo "$VARS" | grep -E '^(VERIFY_JWT|JWT_SECRET|HTTPS?_PROXY|NO_PROXY)$' | tr '\n' ' ')"
fi

titre "3. Fonctions déployées"
if [ -n "$FN" ]; then
  for f in bitsight-proxy cortex-proxy qradar-proxy process-file varonis-proxy qualys-proxy; do
    if docker exec "$FN" test -f "/home/deno/functions/$f/index.ts"; then
      if docker exec "$FN" grep -q 'getUser(authHeader' "/home/deno/functions/$f/index.ts"; then
        ok "$f (version du 02/12, jeton explicite)"
      else
        ko "$f présente mais ANCIENNE version (sans le jeton explicite)"
      fi
    else
      ko "$f ABSENTE de /home/deno/functions"
    fi
  done
  echo "  Contenu : $(docker exec "$FN" ls /home/deno/functions | tr '\n' ' ')"
fi

titre "4. Appels des fonctions par la passerelle (sans session : 401 attendu)"
ANON=$(docker exec "$FN" sh -c 'echo $SUPABASE_ANON_KEY' 2>/dev/null)
for f in bitsight-proxy cortex-proxy varonis-proxy qualys-proxy; do
  r=$(curl -s -m 20 -o /tmp/diag_$$ -w '%{http_code}' -X POST "http://localhost:8000/functions/v1/$f" \
      -H "apikey: $ANON" -H "Content-Type: application/json" -d '{}')
  echo "  $f : HTTP $r  $(head -c 160 /tmp/diag_$$ 2>/dev/null)"
done
rm -f /tmp/diag_$$

titre "5. Service d'authentification"
r=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "http://localhost:8000/auth/v1/health" -H "apikey: $ANON")
[ "$r" = "200" ] && ok "auth/v1/health : HTTP 200" || ko "auth/v1/health : HTTP $r"
if [ -n "$FN" ]; then
  r=$(docker exec "$FN" sh -c 'command -v curl >/dev/null && curl -s -m 10 -o /dev/null -w "%{http_code}" "$SUPABASE_URL/auth/v1/health" -H "apikey: $SUPABASE_ANON_KEY" || echo "curl absent du conteneur"')
  echo "  Depuis le conteneur des fonctions, SUPABASE_URL/auth/v1/health : $r"
fi

titre "6. Sorties Internet depuis les conteneurs (DNS et HTTPS 443)"
VARONIS_HOST=$(docker exec "$FN" sh -c 'echo $VARONIS_BASE_URL' 2>/dev/null | sed -E 's#https?://##; s#/.*##')
for c in "$FN" "$DB"; do
  [ -z "$c" ] && continue
  for h in "$VARONIS_HOST" qualysapi.qg2.apps.qualys.eu gateway.qg2.apps.qualys.eu esm.sh; do
    [ -z "$h" ] && continue
    res=$(docker exec "$c" sh -c "getent hosts $h >/dev/null 2>&1 && echo DNS-ok || echo DNS-KO; (command -v curl >/dev/null && curl -s -m 10 -o /dev/null -w 'HTTPS %{http_code}' https://$h/) || echo '(curl absent)'" 2>&1 | tr '\n' ' ')
    echo "  $c -> $h : $res"
  done
done
echo "  (un code HTTP, même 401/403/404, veut dire que le flux est ouvert ; 000 = bloqué)"

titre "7. Journaux récents des fonctions (erreurs)"
[ -n "$FN" ] && docker logs --since 2h "$FN" 2>&1 | grep -iE 'error|erreur|refus|invalid|denied|timeout|fail' | tail -40

titre "8. Extrait de docker-compose.yml (service functions, noms des variables)"
if [ -f docker-compose.yml ]; then
  awk '/^  functions:/{f=1} f&&/^  [a-z]/&&!/^  functions:/{f=0} f' docker-compose.yml | sed -E 's/(: ).*$/\1…/'
else
  echo "  docker-compose.yml introuvable dans $(pwd)"
fi
echo
echo "Fin du diagnostic."

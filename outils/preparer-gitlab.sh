#!/bin/bash
# Active le registre d'images de GitLab (I324, S6). Sur la VM gitlab : sudo bash preparer-gitlab.sh
ECHECS=0
ok()  { echo "[ OK ]  $1"; }
ko()  { echo "[ÉCHEC] $1"; echo "         Que faire : $2"; ECHECS=$((ECHECS + 1)); }
info(){ echo "[INFO]  $1"; }

echo
echo "========== Registre de la VM gitlab =========="
[ "$(id -u)" -eq 0 ] || { echo "Lancez ce script avec sudo : sudo bash preparer-gitlab.sh"; exit 1; }

RB=/etc/gitlab/gitlab.rb
[ -f "$RB" ] || { ko "GitLab n'est pas installé sur cette VM" "Lancez ce script sur la VM gitlab."; exit 1; }
URL=$(grep -E "^external_url" "$RB" | head -1 | sed -E "s/^external_url *['\"]([^'\"]+)['\"].*/\1/")
HOTE=$(echo "$URL" | sed -E 's#^https?://##; s#[:/].*$##')
[ -n "$HOTE" ] || { ko "Adresse de GitLab introuvable dans $RB" "La ligne external_url manque : refaites l'étape 3 de la feuille de la S5."; exit 1; }
REGISTRE="$HOTE:5050"
info "GitLab : $URL, registre : $REGISTRE"

if grep -qE "^registry_external_url" "$RB"; then
    info "Le registre était déjà réglé"
else
    echo "registry_external_url 'http://$REGISTRE'" >> "$RB"
    info "Réglage ajouté à $RB : registry_external_url 'http://$REGISTRE'"
fi

info "Reconfiguration de GitLab (2 à 5 minutes)..."
if gitlab-ctl reconfigure > /tmp/reconfigure.log 2>&1; then ok "GitLab reconfiguré"
else ko "La reconfiguration a échoué" "Lisez la fin de /tmp/reconfigure.log : tail -20 /tmp/reconfigure.log"; fi

CODE=000
for _ in $(seq 1 60); do
    CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://$REGISTRE/v2/")
    [ "$CODE" = "401" ] && break
    sleep 5
done
if [ "$CODE" = "401" ]; then ok "Le registre répond sur http://$REGISTRE (il demande un mot de passe : normal)"
else ko "Le registre ne répond pas sur http://$REGISTRE (code $CODE)" "Attendez 2 minutes et relancez ce script. Sinon : sudo gitlab-ctl status registry"; fi

echo
if [ "$ECHECS" -eq 0 ]; then echo "VM gitlab : registre prêt ($REGISTRE)."; else echo "$ECHECS point(s) à corriger."; fi
exit "$ECHECS"

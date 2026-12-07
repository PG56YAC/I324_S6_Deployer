#!/bin/bash
# Donne aux jobs l'accès au Docker de la VM runner, pour construire des images (I324, S6).
# Sur la VM runner : sudo bash preparer-runner.sh
ECHECS=0
ok()  { echo "[ OK ]  $1"; }
ko()  { echo "[ÉCHEC] $1"; echo "         Que faire : $2"; ECHECS=$((ECHECS + 1)); }
info(){ echo "[INFO]  $1"; }

echo
echo "========== Docker pour les jobs (VM runner) =========="
[ "$(id -u)" -eq 0 ] || { echo "Lancez ce script avec sudo : sudo bash preparer-runner.sh"; exit 1; }

CONF=/etc/gitlab-runner/config.toml
grep -q "^\[\[runners\]\]" "$CONF" 2>/dev/null || { ko "Aucun runner enregistré sur cette VM" "Terminez d'abord la feuille de la S5 (étape 6)."; exit 1; }
URL=$(grep -E '^\s*url *=' "$CONF" | head -1 | sed -E 's/.*"(.*)".*/\1/')
HOTE=$(echo "$URL" | sed -E 's#https?://([^/:]+).*#\1#')
REGISTRE="$HOTE:5050"
info "GitLab : $URL, registre : $REGISTRE"

# 1. Le Docker de la VM accepte le registre de GitLab, qui n'a pas de HTTPS
mkdir -p /etc/docker
if ! grep -q "\"$REGISTRE\"" /etc/docker/daemon.json 2>/dev/null; then
    echo "{ \"insecure-registries\": [\"$REGISTRE\"] }" > /etc/docker/daemon.json
    systemctl restart docker
fi
if docker info 2>/dev/null | grep -q "$REGISTRE"; then ok "Docker accepte le registre $REGISTRE en HTTP"
else ko "Docker n'accepte pas le registre $REGISTRE" "Vérifiez /etc/docker/daemon.json, puis : sudo systemctl restart docker"; fi

# 2. Les jobs voient le Docker de la VM (socket monté dans chaque conteneur de job)
if ! grep -q "docker.sock" "$CONF"; then
    sed -i -E 's#^(\s*)volumes = \["/cache"\]#\1volumes = ["/cache", "/var/run/docker.sock:/var/run/docker.sock"]#' "$CONF"
fi
if grep -q "docker.sock" "$CONF"; then ok "Les jobs ont accès au Docker de la VM runner"
else ko "Réglage impossible dans $CONF" "La ligne volumes = [\"/cache\"] manque dans $CONF : refaites l'enregistrement du runner (S5, étape 6)."; fi
systemctl restart gitlab-runner 2>/dev/null || gitlab-runner restart >/dev/null 2>&1

CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://$REGISTRE/v2/")
if [ "$CODE" = "401" ]; then ok "La VM runner joint le registre"
else ko "La VM runner ne joint pas le registre (code $CODE)" "Sur la VM gitlab, lancez d'abord : sudo bash preparer-gitlab.sh"; fi

echo
if [ "$ECHECS" -eq 0 ]; then echo "VM runner : prête à construire des images."; else echo "$ECHECS point(s) à corriger."; fi
exit "$ECHECS"

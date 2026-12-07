#!/bin/bash
# Prépare la VM serveur, qui fera tourner l'application (I324, S6).
# Sur la VM serveur : sudo bash preparer-serveur.sh <IP gitlab>
ECHECS=0
ok()  { echo "[ OK ]  $1"; }
ko()  { echo "[ÉCHEC] $1"; echo "         Que faire : $2"; ECHECS=$((ECHECS + 1)); }
info(){ echo "[INFO]  $1"; }

echo
echo "========== Préparation de la VM serveur =========="
[ "$(id -u)" -eq 0 ] || { echo "Lancez ce script avec sudo : sudo bash preparer-serveur.sh <IP gitlab>"; exit 1; }
HOTE=$1
[ -n "$HOTE" ] || { echo "Donnez l'adresse de la VM gitlab, par exemple : sudo bash preparer-serveur.sh 192.168.80.130"; exit 1; }
REGISTRE="$HOTE:5050"
info "Machine : $(hostname), adresse : $(hostname -I | awk '{print $1}'), registre : $REGISTRE"

if [ -z "$MEME_MACHINE_OK" ] && { dpkg -s gitlab-ce >/dev/null 2>&1 || command -v gitlab-runner >/dev/null 2>&1; }; then
    ko "GitLab ou le runner est installé sur cette VM" "Le serveur est une troisième VM, séparée : lancez ce script sur la VM serveur."
fi

# 1. Docker : l'environnement d'exécution de l'application
if ! command -v docker >/dev/null 2>&1; then
    info "Installation de Docker (2 à 3 minutes)..."
    apt-get update -qq && apt-get install -y -qq curl >/dev/null
    curl -fsSL https://get.docker.com | sh >/tmp/docker-install.log 2>&1
fi
mkdir -p /etc/docker
if ! grep -q "\"$REGISTRE\"" /etc/docker/daemon.json 2>/dev/null; then
    echo "{ \"insecure-registries\": [\"$REGISTRE\"] }" > /etc/docker/daemon.json
    systemctl restart docker
fi
if docker run --rm hello-world >/dev/null 2>&1; then ok "Docker fonctionne ($(docker --version | cut -d, -f1))"
else ko "Docker ne fonctionne pas" "Lisez /tmp/docker-install.log, puis relancez ce script."; fi
if docker info 2>/dev/null | grep -q "$REGISTRE"; then ok "Docker accepte le registre $REGISTRE en HTTP"
else ko "Docker n'accepte pas le registre $REGISTRE" "Vérifiez /etc/docker/daemon.json, puis : sudo systemctl restart docker"; fi

CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://$REGISTRE/v2/")
if [ "$CODE" = "401" ]; then ok "La VM serveur joint le registre"
else ko "La VM serveur ne joint pas le registre (code $CODE)" "Vérifiez l'adresse donnée au script, et lancez d'abord preparer-gitlab.sh sur la VM gitlab."; fi

# 2. Le compte deploy, utilisé par le pipeline (sans mot de passe : connexion par clé uniquement)
if ! id deploy >/dev/null 2>&1; then
    useradd -m -s /bin/bash deploy
    usermod -p '*' deploy
fi
usermod -aG docker deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
[ -f /home/deploy/.ssh/authorized_keys ] || install -m 600 -o deploy -g deploy /dev/null /home/deploy/.ssh/authorized_keys
if id -nG deploy | grep -qw docker; then ok "Le compte deploy existe et peut utiliser Docker"
else ko "Le compte deploy ne peut pas utiliser Docker" "sudo usermod -aG docker deploy"; fi

if systemctl is-active --quiet ssh; then ok "Le serveur SSH tourne"
else ko "Le serveur SSH ne tourne pas" "sudo apt install -y openssh-server"; fi

echo
if [ "$ECHECS" -eq 0 ]; then echo "VM serveur : prête. Suite : la paire de clés SSH (feuille)."; else echo "$ECHECS point(s) à corriger."; fi
exit "$ECHECS"

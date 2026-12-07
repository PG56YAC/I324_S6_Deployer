#!/bin/sh
# Déploie une version de l'application sur ce serveur. Lancé par le pipeline, sur la VM serveur.
# Utilisation : sh deployer.sh <image> <environnement> <port> <version>
set -e
IMAGE=$1
ENVIRONNEMENT=$2
PORT=$3
VERSION=$4
NOM=todo-$ENVIRONNEMENT

echo "Déploiement de $IMAGE en $ENVIRONNEMENT, sur le port $PORT"
docker pull "$IMAGE"

# À compléter (1) : supprimer le conteneur $NOM, même s'il tourne encore


# À compléter (2) : lancer le conteneur $NOM, en arrière-plan, à partir de $IMAGE,
# avec le port $PORT du serveur relié au port 3000 du conteneur,
# et la variable ENVIRONNEMENT=$ENVIRONNEMENT


# Journal des déploiements du serveur (lu par les missions)
echo "$(date '+%d.%m.%Y %H:%M') $ENVIRONNEMENT $IMAGE $VERSION" >> ~/deploiements.log
docker ps --filter "name=$NOM"

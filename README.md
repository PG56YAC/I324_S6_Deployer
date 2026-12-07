# I324 – S6 – Déployer

Ce dépôt complète l'application de tâches de la S5 : votre GitLab la construit, puis la déploie sur une troisième VM, le **serveur**.

Toutes les étapes sont sur la feuille distribuée en classe. Ce dépôt contient aussi :

| Fichier | Rôle |
|---|---|
| `outils/preparer-gitlab.sh` | Active le registre d'images de GitLab (VM gitlab) |
| `outils/preparer-runner.sh` | Permet aux jobs de construire des images (VM runner) |
| `outils/preparer-serveur.sh` | Installe Docker et le compte `deploy` (VM serveur) |
| `deploy/deployer.sh` | Script de déploiement, lancé sur le serveur par le pipeline. **À compléter.** |
| `ci/build.yml` | Job `construire-image`, fourni. Ne pas modifier. |
| `ci/ssh.yml` | Modèle `.ssh` : connexion au serveur. Ne pas modifier. |
| `ci/missions.yml`, `ci/missions.js` | Missions, contrôlées par votre pipeline. Ne pas modifier. |
| `ci/verifier.yml`, `ci/verifier.js` | Contrôle de la S5. Ne pas modifier. |

---

Application d'origine : [docker/getting-started-app](https://github.com/docker/getting-started-app), licence MIT.

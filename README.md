# I324 – S6 – Déployer

Votre GitLab va construire l'application et l'installer sur un serveur, sans que personne ne touche au serveur.

Les missions arrivent **une par une** dans un ticket de votre projet GitLab. Avancez à votre rythme, dans l'ordre.

Avant de commencer : votre GitLab, votre runner et votre projet `todo` de la S5 fonctionnent (« TOUT EST EN ORDRE »).

## Mission 1 : le ticket des missions

1. Démarrez la VM gitlab, attendez 3 minutes, puis démarrez la VM runner.
2. Dans le terminal de VS Code, dans le dossier `todo`, récupérez le code du jour :
   ```
   git pull --no-rebase --no-edit https://github.com/PG56YAC/I324_S6_Deployer.git main
   ```
3. Dans GitLab, projet `todo` : **Settings › Access tokens › Add new token**.
   - Token name : `missions`
   - Role : **Reporter**
   - Scopes : **api**

   Cliquez sur **Create project access token**, puis copiez le jeton (`glpat-…`) : il ne sera plus affiché.
4. **Settings › CI/CD › Variables › Add variable** :
   - Key : `MISSIONS_JETON`
   - Value : le jeton copié
   - Visibility : **Masked**
   - Protect variable : décoché

> **À savoir**
> - Un **jeton** (token) permet à un programme d'agir sur GitLab à votre place, avec des droits limités. Ici, le pipeline s'en sert pour écrire dans le ticket des missions.
> - **Masked** : la valeur n'apparaît jamais dans les journaux des jobs.

5. Ouvrez `.gitlab-ci.yml`. Sous `include`, la ligne `- local: ci/missions.yml` doit être présente : ajoutez-la si elle manque.
6. Poussez :
   ```
   git add .
   git commit -m "ci: active les missions"
   git push gitlab main
   ```
   Si `git commit` répond « nothing to commit », poussez simplement : le `git pull` a déjà créé un commit.
7. À la fin du pipeline, ouvrez **Plan › Issues** : le ticket **Missions** donne la mission 2.

Les questions des missions se répondent dans [`reponses.md`](reponses.md), sur la ligne indiquée (`q1`, `q2`…). Le pipeline les corrige à chaque push.

## Problèmes fréquents

| Ce que vous voyez | Que faire |
|---|---|
| Pas de ticket Missions | Ouvrez le dernier pipeline, job **missions** : la fin du journal dit ce qui manque. |
| « MISSIONS_JETON n'existe pas » | Étape 4 : vérifiez le nom de la variable. |
| « Le jeton MISSIONS_JETON est refusé » | Le rôle doit être Reporter et le scope api. Créez un nouveau jeton et remplacez la valeur de la variable. |
| Commit refusé par le hook | Le message doit suivre le format `type: description`, par exemple `ci: active les missions`. |

## Dans ce dépôt

| Fichier | Rôle |
|---|---|
| `reponses.md` | Vos réponses aux questions des missions |
| `deploy/deployer.sh` | Script de déploiement, lancé sur le serveur par le pipeline. À compléter (mission 5). |
| `outils/preparer-*.sh` | Préparation des VM gitlab, runner et serveur |
| `ci/build.yml`, `ci/ssh.yml` | Jobs fournis. Ne pas modifier. |
| `ci/missions.yml`, `ci/missions.js` | Contrôle des missions. Ne pas modifier. |
| `ci/verifier.yml`, `ci/verifier.js` | Contrôle de la S5. Ne pas modifier. |

---

Application d'origine : [docker/getting-started-app](https://github.com/docker/getting-started-app), licence MIT.

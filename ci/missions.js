// Missions du module I324 (S6) : lancé par le job « missions » à la fin de chaque pipeline.
// Contrôle le travail, puis tient à jour le ticket « Missions » du projet : la mission en cours,
// avec ses explications, et un commentaire à chaque mission réussie. Une seule mission visible à la fois.
// JOUR=jeudi : déployer sur un serveur. JOUR=vendredi : acceptation, production, retour arrière.
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const yaml = require(process.env.OUTILS + '/node_modules/js-yaml');

const env = process.env;
const SHA = env.CI_COMMIT_SHORT_SHA || '';
const SUR_MAIN = env.CI_COMMIT_BRANCH === env.CI_DEFAULT_BRANCH;
const SEMVER = /^v\d+\.\d+\.\d+$/;
const DEPOT_JEUDI = 'https://github.com/PG56YAC/I324_S6_Deployer';
const DEPOT_VENDREDI = 'https://github.com/PG56YAC/I324_S6_Environnements';
const lire = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const sansCommentaires = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

// ---------- réponses (reponses.md) ----------
const normaliser = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[`"'«»“”’.,;:!?()[\]{}*_-]/g, ' ').replace(/\s+/g, ' ').trim();
const REPONSES = {};
for (const l of lire('reponses.md').split('\n')) {
    const m = /^\s*[-*]?\s*(q\d+)\s*:\s*(.*)$/i.exec(l);
    if (m) REPONSES[m[1].toLowerCase()] = m[2].trim();
}
// Corrige une question : null si juste, sinon un message qui cite la réponse de l'élève.
// presque : [[motif, explication]] pour les réponses fausses mais proches : le message dit l'écart précis.
function question(q, juste, presque = [], aide = '') {
    const brut = REPONSES[q];
    if (brut === undefined) return `La ligne \`${q}:\` manque dans reponses.md. Récupérez le fichier fourni (git pull) ou ajoutez la ligne.`;
    if (!brut) return `\`${q}\` est vide dans reponses.md.`;
    const r = normaliser(brut);
    if (juste(r, brut)) return null;
    for (const [motif, explication] of presque) if (motif.test(r)) return `\`${q}\` : vous avez écrit « ${brut} ». ${explication}`;
    return `\`${q}\` : vous avez écrit « ${brut} ». Ce n'est pas la réponse attendue. ${aide}`.trim();
}

// ---------- .gitlab-ci.yml ----------
const brutCi = lire('.gitlab-ci.yml');
let ci = {};
try { ci = yaml.load(brutCi) || {}; } catch (e) { ci = { _erreur: e.message }; }
const RESERVES = ['stages', 'include', 'default', 'variables', 'workflow', 'image', 'services', 'cache', 'before_script', 'after_script'];
const tous = Object.entries(ci).filter(([n, j]) => !RESERVES.includes(n) && j && typeof j === 'object' && !Array.isArray(j));
const modeles = Object.fromEntries(tous.filter(([n]) => n.startsWith('.')));
const ext = (j) => [].concat((j && j.extends) || []);
function resolu(j, d = 0) {
    const bases = d > 5 ? [] : ext(j).map((e) => (modeles[e] ? resolu(modeles[e], d + 1) : { extends: [e] }));
    const r = Object.assign({}, ...bases, j);
    r.variables = Object.assign({}, ...bases.map((b) => b.variables || {}), j.variables || {});
    r.chaine = [...new Set([...ext(j), ...bases.flatMap((b) => b.chaine || ext(b))])];
    return r;
}
const jobs = tous.filter(([n]) => !n.startsWith('.')).map(([n, j]) => [n, resolu(j)]);
const scriptDe = (j) => [].concat(j.script || []).join('\n');
const nomEnv = (j) => (typeof j.environment === 'string' ? j.environment : (j.environment || {}).name);
const deploiements = jobs.filter(([, j]) => /deployer\.sh/.test(scriptDe(j)));
const jobEnv = (e) => deploiements.find(([, j]) => nomEnv(j) === e);
const inclus = (f) => [].concat(ci.include || []).map((x) => (typeof x === 'string' ? x : (x && x.local) || '')).some((s) => s.replace(/^\//, '') === f);
const reglesDe = (j) => [].concat(j.rules || []);
const manuel = (j) => j.when === 'manual' || reglesDe(j).some((r) => r && r.when === 'manual');
const script = sansCommentaires(lire('deploy/deployer.sh'));

// ---------- serveur, registre, historique ----------
const CLE = env.CLE_SSH && fs.existsSync(env.CLE_SSH) ? env.CLE_SSH : null;
function ssh(cmd, essai = 1) {
    const k = path.join(os.tmpdir(), 'cle-missions');
    fs.writeFileSync(k, lire(CLE).replace(/\r/g, '').trimEnd() + '\n', { mode: 0o600 });
    try {
        const out = execFileSync('ssh', ['-i', k, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null',
            '-o', 'ConnectTimeout=8', '-o', 'LogLevel=ERROR', `deploy@${env.SERVEUR}`, cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return { ok: true, out };
    } catch (e) {
        const err = String(e.stderr || e.message);
        // Connexion coupée par le serveur (trop de connexions d'un coup) : on réessaie
        if (essai < 3 && /reset by peer|kex_exchange|closed by remote/i.test(err)) { execFileSync('sleep', ['3']); return ssh(cmd, essai + 1); }
        return { ok: false, err };
    }
}
let _journal = null;
function journal() {
    if (_journal) return _journal;
    const r = CLE && env.SERVEUR ? ssh('cat deploiements.log 2>/dev/null || true') : { ok: false };
    _journal = !r.ok ? [] : r.out.split('\n').map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 4)
        .map(([date, heure, environnement, image, version]) => ({ date, heure, environnement, image, version: version || '', tag: image.split(':').pop() }));
    return _journal;
}
const deploye = (e) => journal().filter((l) => l.environnement === e);
async function config(port) {
    const url = `http://${env.SERVEUR}${port === 80 ? '' : ':' + port}`;
    try {
        const r = await fetch(url + '/config', { signal: AbortSignal.timeout(6000) });
        if (!r.ok) return { erreur: `${url} répond ${r.status}` };
        return await r.json();
    } catch { return { erreur: `rien ne répond à l'adresse ${url}` }; }
}
const portOuvert = (hote, port) => new Promise((ok) => {
    const s = net.connect({ host: hote, port, timeout: 5000 });
    s.on('connect', () => { s.destroy(); ok(true); });
    s.on('timeout', () => { s.destroy(); ok(false); });
    s.on('error', () => ok(false));
});
async function imageExiste(tag) {
    try {
        const chemin = env.CI_REGISTRY_IMAGE.slice(env.CI_REGISTRY.length + 1);
        const auth = 'Basic ' + Buffer.from((env.MISSIONS_UTILISATEUR || 'gitlab-ci-token') + ':' + env.CI_JOB_TOKEN).toString('base64');
        const t = await (await fetch(`${env.CI_SERVER_URL}/jwt/auth?service=container_registry&scope=repository:${chemin}:pull`, { headers: { Authorization: auth } })).json();
        const r = await fetch(`http://${env.CI_REGISTRY}/v2/${chemin}/manifests/${tag}`, {
            method: 'HEAD',
            headers: {
                Authorization: 'Bearer ' + t.token,
                Accept: 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json',
            },
        });
        return r.status === 200;
    } catch { return false; }
}
// La version défectueuse affiche le nom des tâches en blanc sur fond blanc
function defectueux(sha) {
    const css = git('show', `${sha}:src/static/css/styles.css`);
    if (css === null) return null;
    return /\.name\s*\{[^}]*color:\s*(#fff\b|#ffffff|white)/i.test(css);
}
const ancetre = (a, b) => git('merge-base', '--is-ancestor', a, b) !== null;
const estCommit = (s) => /^[0-9a-f]{7,40}$/.test(s) && git('cat-file', '-e', `${s}^{commit}`) !== null;

// ---------- textes communs ----------
const COMMIT = 'Puis, dans le terminal de VS Code :\n\n```\ngit add .\ngit commit -m "<type>: <description>"\ngit push gitlab main\n```';
const JOB_DEPLOYER = `\`\`\`yaml
deployer:
  extends: .ssh
  stage: deploy
  variables:
    ENVIRONNEMENT: production
    PORT: "80"
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - echo "$CI_REGISTRY_PASSWORD" | ssh deploy@$SERVEUR docker login -u $CI_REGISTRY_USER --password-stdin $CI_REGISTRY
    - scp deploy/deployer.sh deploy@$SERVEUR:deployer.sh
    - ssh deploy@$SERVEUR sh deployer.sh $IMAGE $ENVIRONNEMENT $PORT $CI_COMMIT_REF_NAME
\`\`\``;

// ---------- missions de jeudi ----------
const JEUDI = [
    {
        titre: 'Le ticket des missions',
        texte: 'Mission décrite dans le README du dépôt.',
        ok: async () => null,
    },
    {
        titre: 'Le registre et l\'image',
        texte: `Le pipeline vérifie votre code. Il va maintenant **construire l'image** de l'application et la ranger dans votre GitLab.

> **À savoir**
> - Le **registre** est l'endroit où GitLab range les images Docker du projet, avec leurs étiquettes. C'est l'équivalent de GHCR sur GitHub.
> - L'image est construite **une seule fois** par le pipeline, puis installée telle quelle sur chaque serveur.

**À faire**

1. Démarrez la VM gitlab, attendez 3 minutes, puis la VM runner. Sur la **VM gitlab** :
   \`\`\`
   curl -fsSL ${DEPOT_JEUDI.replace('github.com', 'raw.githubusercontent.com')}/main/outils/preparer-gitlab.sh -o preparer-gitlab.sh
   sudo bash preparer-gitlab.sh
   \`\`\`
2. Sur la **VM runner** :
   \`\`\`
   curl -fsSL ${DEPOT_JEUDI.replace('github.com', 'raw.githubusercontent.com')}/main/outils/preparer-runner.sh -o preparer-runner.sh
   sudo bash preparer-runner.sh
   \`\`\`
   Chaque ligne doit être \`[ OK ]\`.
3. Dans \`.gitlab-ci.yml\`, ajoutez sous \`include\` la ligne \`- local: ci/build.yml\`. Le job **construire-image** est fourni.
4. Poussez. Quand **construire-image** est vert, ouvrez **Deploy › Container Registry** et cliquez sur l'image.

**Question** (dans \`reponses.md\`)
- \`q1\` : quelle étiquette (tag) porte votre image ? À quoi correspond-elle ?

${COMMIT}`,
        ok: async () => {
            if (!env.CI_REGISTRY) return 'Le registre de votre GitLab n\'est pas activé : lancez preparer-gitlab.sh sur la VM gitlab (étape 1).';
            if (!inclus('ci/build.yml')) return '`.gitlab-ci.yml` n\'inclut pas `ci/build.yml` (étape 3).';
            if (SUR_MAIN && !(await imageExiste(SHA))) return `L'image \`${env.CI_REGISTRY_IMAGE}:${SHA}\` n'est pas dans le registre. Le job construire-image est-il vert ? Sinon, lisez la fin de son journal.`;
            return question('q1', (r) => /commit|sha/.test(r) || r.split(' ').some(estCommit), [
                [/latest/, 'L\'étiquette latest n\'est pas utilisée ici. Regardez la liste des tags de l\'image dans Deploy › Container Registry.'],
                [/^main$|branche/, 'main est le nom de la branche. L\'étiquette de l\'image est une suite de 8 caractères : que représente-t-elle ?'],
                [/^v?\d+\.\d+/, 'Un numéro de version comme en S4 ? Ici, le pipeline n\'utilise pas de version. Regardez la liste des tags de l\'image.'],
            ], 'Ouvrez Deploy › Container Registry, cliquez sur l\'image : l\'étiquette est dans la liste. Comparez-la avec Code › Commits.');
        },
    },
    {
        titre: 'La VM serveur',
        texte: `L'application va tourner sur une troisième VM, le **serveur**.

> **À savoir**
> - Le serveur ne reçoit que **Docker** : c'est l'**environnement d'exécution**. Node.js et l'application arrivent dans l'image.
> - Le script crée aussi le compte **deploy**, sans mot de passe : le pipeline s'en servira pour déployer, et rien d'autre.

**À faire**

1. Créez la VM dans VMware : Name \`serveur\`, Memory 2 GB, 2 Cores, Disk 20 GB, Network Adapter NAT.
2. Installez Debian comme pour les deux autres VM, avec le nom de machine **serveur** (serveur SSH coché, pas d'environnement de bureau). Notez son adresse : \`hostname -I\`.
3. Depuis Windows, connectez-vous (\`ssh <username>@<IP serveur>\`), puis :
   \`\`\`
   curl -fsSL ${DEPOT_JEUDI.replace('github.com', 'raw.githubusercontent.com')}/main/outils/preparer-serveur.sh -o preparer-serveur.sh
   sudo bash preparer-serveur.sh <IP gitlab>
   \`\`\`
4. Dans GitLab : **Settings › CI/CD › Variables › Add variable**. Key \`SERVEUR\`, Value : l'adresse de la VM serveur. Visibility : Visible, Protect variable : décoché.

**Question** (dans \`reponses.md\`)
- \`q2\` : que doit fournir le serveur pour faire tourner l'application ?

${COMMIT}`,
        ok: async () => {
            if (!env.SERVEUR) return 'La variable SERVEUR n\'existe pas (étape 4).';
            if (!/^[\w.-]+$/.test(env.SERVEUR)) return `SERVEUR vaut « ${env.SERVEUR} » : mettez seulement l'adresse, par exemple 192.168.80.140.`;
            if (!(await portOuvert(env.SERVEUR, 22))) return `${env.SERVEUR} ne répond pas en SSH : la VM serveur est-elle allumée ? Est-ce bien son adresse (hostname -I) ? Le serveur SSH a-t-il été coché à l'installation ?`;
            return question('q2', (r) => /docker|moteur de conteneur|conteneur/.test(r), [
                [/node|npm/, 'Node.js est déjà dans l\'image. Le serveur n\'a besoin que de ce qui fait tourner une image.'],
                [/^(l )?(image|application|app)$/, 'C\'est ce que le serveur reçoit. On demande ce qu\'il doit avoir pour la faire tourner.'],
                [/gitlab|runner/, 'GitLab et le runner sont sur d\'autres VM. Le serveur n\'en a pas besoin.'],
            ], 'Relisez l\'encadré « À savoir » de la mission.');
        },
    },
    {
        titre: 'La clé SSH',
        texte: `Le pipeline doit se connecter au serveur sans mot de passe.

> **À savoir**
> - Une **paire de clés SSH** : une clé **publique**, qu'on peut donner à tout le monde, et une clé **privée**, secrète.
> - Le serveur garde la clé publique. Celui qui a la clé privée correspondante peut s'y connecter, sans mot de passe.
> - La clé privée n'est jamais dans le code : elle va dans une **variable protégée** de GitLab, donnée seulement aux pipelines de main.

**À faire**

1. Dans le terminal de la **VM serveur** :
   \`\`\`
   ssh-keygen -t ed25519 -N "" -C deploy-gitlab -f cle-deploy
   cat cle-deploy.pub | sudo tee -a /home/deploy/.ssh/authorized_keys
   cat cle-deploy
   \`\`\`
2. Copiez toute la clé privée, de \`-----BEGIN\` jusqu'à \`-----END OPENSSH PRIVATE KEY-----\`.
3. Dans GitLab : **Settings › CI/CD › Variables › Add variable**. Type **File**, Visibility Visible, **Protect variable coché**, Key \`CLE_SSH\`, Value : la clé privée. Une clé sur plusieurs lignes ne peut pas être masquée : elle est protégée.
4. Effacez la clé privée du serveur, elle n'a rien à y faire : \`rm cle-deploy\`.

**Questions** (dans \`reponses.md\`)
- \`q3\` : dans quel fichier du serveur se trouve maintenant la clé publique ?
- \`q4\` : où se trouve maintenant la clé privée ?

${COMMIT}`,
        ok: async () => {
            if (/PRIVATE KEY/.test(brutCi + lire('reponses.md'))) return 'La clé privée est écrite dans un fichier du dépôt : tout le monde peut la lire. Retirez-la, puis créez une nouvelle paire de clés.';
            if (!env.CLE_SSH) return SUR_MAIN ? 'La variable CLE_SSH n\'existe pas (étape 3).' : 'CLE_SSH est protégée : elle n\'existe que sur main. Poussez sur main.';
            if (!CLE) return 'CLE_SSH doit être de type File, pas Variable.';
            const k = lire(CLE);
            if (/^ssh-ed25519 /m.test(k) && !/PRIVATE KEY/.test(k)) return 'CLE_SSH contient la clé publique (cle-deploy.pub). Il faut la clé privée (cle-deploy).';
            if (!/BEGIN OPENSSH PRIVATE KEY[\s\S]*END OPENSSH PRIVATE KEY/.test(k)) return 'CLE_SSH ne contient pas une clé privée complète : copiez tout, de -----BEGIN jusqu\'à -----END OPENSSH PRIVATE KEY-----.';
            const r = ssh('docker version --format "{{.Server.Version}}"');
            if (!r.ok) {
                if (/Permission denied/i.test(r.err)) return 'Le serveur refuse la clé : la clé publique n\'est pas dans /home/deploy/.ssh/authorized_keys, ou ce n\'est pas la même paire que CLE_SSH.';
                if (/docker/i.test(r.err)) return 'La connexion fonctionne, mais deploy ne peut pas utiliser Docker : relancez preparer-serveur.sh sur la VM serveur.';
                return 'Connexion impossible : ' + r.err.split('\n')[0];
            }
            return question('q3', (r) => /authorized_?keys/.test(r.replace(/ /g, '_')) || /authorized keys/.test(r), [
                [/known/, 'known_hosts garde les clés des serveurs déjà connus. On demande le fichier des clés autorisées à se connecter.'],
                [/\.?pub$|cle-deploy pub|cle deploy pub/, 'cle-deploy.pub est le fichier où vous l\'avez créée. On demande le fichier où le serveur la garde pour accepter la connexion de deploy.'],
                [/^cle[- ]deploy$/, 'cle-deploy est la clé privée, et vous l\'avez effacée. On demande où se trouve la clé publique.'],
                [/id_?ed25519/, 'C\'est le nom de la clé privée dans le job. On demande où la clé publique se trouve sur le serveur.'],
            ], 'Relisez la deuxième commande de l\'étape 1.')
                || question('q4', (r) => /gitlab|variable|cle_?ssh|cle ssh/.test(r), [
                    [/serveur|server|vm|home/, 'Vous l\'avez effacée du serveur (rm cle-deploy). Elle n\'est plus qu\'à un seul endroit : lequel ?'],
                    [/pc|windows|ordinateur/, 'Elle n\'a jamais été sur votre PC : vous l\'avez créée sur le serveur, puis copiée ailleurs.'],
                ], 'Relisez l\'étape 3.');
        },
    },
    {
        titre: 'Le déploiement',
        texte: `Le pipeline va maintenant installer l'application sur le serveur, à chaque push sur main.

**À faire**

1. Dans \`.gitlab-ci.yml\` : ajoutez sous \`include\` la ligne \`- local: ci/ssh.yml\`. Si votre fichier a une ligne \`stages\`, ajoutez \`deploy\` à la fin.
2. Ajoutez ce job à la fin du fichier :
${JOB_DEPLOYER}

> **À savoir**
> - \`extends: .ssh\` reprend le modèle fourni dans \`ci/ssh.yml\` : il installe ssh et la clé avant le script.
> - Ligne 1 : le Docker du serveur se connecte au registre. Ligne 2 : \`scp\` copie le script sur le serveur. Ligne 3 : \`ssh\` le lance.
> - \`$IMAGE\` est l'image construite par ce pipeline, par exemple \`<IP gitlab>:5050/root/todo:3f2a9c1e\`.

3. Ouvrez \`deploy/deployer.sh\` et complétez les deux « À compléter » :

> **À savoir**
> - \`docker rm -f <nom>\` supprime un conteneur, même s'il tourne. Ajoutez \`2>/dev/null || true\` pour ne pas échouer quand il n'existe pas encore.
> - \`docker run -d --name <nom> -p <port du serveur>:<port du conteneur> -e <VARIABLE>=<valeur> <image>\` lance un conteneur en arrière-plan.
> - Dans le conteneur, l'application écoute sur le port 3000.

4. Poussez. Quand le job **deployer** est vert, ouvrez \`http://<IP serveur>\` : l'application tourne, sa version est en haut de la page.

${COMMIT}`,
        ok: async () => {
            if (!inclus('ci/ssh.yml')) return '`.gitlab-ci.yml` n\'inclut pas `ci/ssh.yml` (étape 1).';
            if (!deploiements.length) return 'Aucun job ne lance deploy/deployer.sh (étape 2).';
            const [n, j] = deploiements[0];
            if (!j.chaine.includes('.ssh')) return `Le job ${n} n'a pas \`extends: .ssh\` : il ne sait pas se connecter au serveur.`;
            if (j.stage !== 'deploy') return `Le job ${n} doit être dans le stage deploy.`;
            const prod = deploye('production');
            if (!prod.length) return 'Le serveur n\'a encore reçu aucun déploiement : le job deployer a-t-il tourné et réussi ? Lisez la fin de son journal.';
            const dernier = prod[prod.length - 1];
            const c = await config(80);
            if (c.erreur) return `Le job a déployé ${dernier.tag}, mais ${c.erreur}. Les deux « À compléter » de deploy/deployer.sh sont-ils faits ?`;
            if (c.version !== dernier.tag) return `Le dernier déploiement est ${dernier.tag}, mais le serveur fait tourner ${c.version} : l'ancien conteneur n'a pas été supprimé (À compléter 1).`;
            if (c.environnement !== 'production') return `La page affiche « Environnement : ${c.environnement} » : le conteneur n'a pas reçu la variable ENVIRONNEMENT (option -e de docker run).`;
            return null;
        },
    },
    {
        titre: 'Une nouvelle version, sans toucher au serveur',
        texte: `L'application tourne. Voyons ce qui se passe quand le code change.

**À faire**

1. Dans \`src/static/js/app.js\`, changez un texte de la page, par exemple le bouton « Ajouter ».
2. Poussez, attendez la fin du pipeline, puis rechargez \`http://<IP serveur>\` : le texte et la version ont changé. Personne n'a touché au serveur.

**Question** (dans \`reponses.md\`)
- \`q5\` : comment s'appelle ce fonctionnement, où chaque modification poussée sur main arrive toute seule en production ?

${COMMIT}`,
        ok: async () => {
            const tags = [...new Set(deploye('production').map((l) => l.tag))];
            if (tags.length < 2) return 'Le serveur n\'a reçu qu\'une seule version. Changez un texte, poussez, et attendez la fin du pipeline.';
            const dernier = deploye('production').slice(-1)[0];
            const c = await config(80);
            if (c.erreur) return `${c.erreur}. Le job deployer est-il vert ?`;
            if (c.version !== dernier.tag) return `Le dernier déploiement est ${dernier.tag}, mais le serveur fait tourner ${c.version}.`;
            return question('q5', (r) => /deploiement continu|continuous deployment/.test(r), [
                [/livraison continue|continuous delivery/, 'Presque : en livraison continue, une personne décide de la mise en production, par exemple avec un bouton. Ici, personne n\'a rien décidé.'],
                [/integration continue|continuous integration|^ci$/, 'L\'intégration continue construit et teste le code. Ici, la nouvelle version est aussi installée sur le serveur.'],
                [/^cd$|ci ?\/ ?cd/, 'CD peut vouloir dire deux choses : livraison continue ou déploiement continu. Lequel est-ce ici ?'],
            ], 'Le nom est en deux mots, il commence par « déploiement ».');
        },
    },
];
const BONUS_JEUDI = [
    {
        titre: 'Bonus : vérifier après le déploiement',
        texte: `Un déploiement peut réussir alors que l'application ne démarre pas. Le job doit échouer si la page ne répond pas.

**À faire** : à la fin de \`deploy/deployer.sh\`, attendez quelques secondes (\`sleep 5\`), puis \`curl -fsS http://localhost:$PORT/config\`. Si la page ne répond pas, curl échoue, et le job aussi.`,
        ok: async () => (/\b(curl|wget)\b/.test(script) ? null : 'deploy/deployer.sh ne vérifie pas encore que la page répond.'),
    },
    {
        titre: 'Bonus : des données qui survivent',
        texte: `À chaque déploiement, les tâches disparaissent : elles sont dans le conteneur, supprimé à chaque fois.

**À faire** : dans le \`docker run\` de \`deploy/deployer.sh\`, ajoutez \`-v todo-$ENVIRONNEMENT:/app/data\`. Docker garde le dossier /app/data dans un volume, qui survit au conteneur. Ajoutez une tâche, poussez une modification : la tâche est toujours là.`,
        ok: async () => (/docker run[^\n]*(-v|--volume|--mount)[^\n]*\/app\/data/.test(script) ? null : 'Le docker run de deploy/deployer.sh n\'a pas encore de volume pour /app/data.'),
    },
];

// ---------- missions de vendredi ----------
const RAPPEL_JOB = (nom, env, port, regles, url) => `\`\`\`yaml
${nom}:
  extends: .ssh
  stage: deploy
  variables:
    ENVIRONNEMENT: ${env}
    PORT: "${port}"
  environment:
    name: ${env}
    url: ${url}
  rules:
${regles}
  script:
    - echo "$CI_REGISTRY_PASSWORD" | ssh deploy@$SERVEUR docker login -u $CI_REGISTRY_USER --password-stdin $CI_REGISTRY
    - scp deploy/deployer.sh deploy@$SERVEUR:deployer.sh
    - ssh deploy@$SERVEUR sh deployer.sh $IMAGE $ENVIRONNEMENT $PORT $CI_COMMIT_REF_NAME
\`\`\``;
const VENDREDI = [
    {
        titre: 'L\'environnement d\'acceptation',
        texte: `Pour l'instant, chaque push sur main part directement en production. Avant la production, chaque version doit être **essayée**.

> **À savoir**
> - Un **environnement** est un endroit où tourne l'application : développement (votre PC), acceptation, production (pour les utilisateurs).
> - **Acceptation** : la même application que la production, sur un serveur d'essai, où l'on vérifie une version avant de la livrer.
> - La même image passe partout. Seule la **configuration** change, par des variables : c'est un profil par environnement.

**À faire**

1. Dans \`.gitlab-ci.yml\`, remplacez le job **deployer** par celui-ci (si vous avez ajouté un volume ou une vérification, gardez-les dans deploy/deployer.sh) :
${RAPPEL_JOB('acceptation', 'acceptation', '8080', '    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH', 'http://$SERVEUR:8080')}
2. Poussez. Ouvrez \`http://<IP serveur>:8080\` : un bandeau jaune indique l'environnement. Le port 80 garde la production.

**Question** (dans \`reponses.md\`)
- \`q6\` : quelle variable du job change entre l'acceptation et la production ?

${COMMIT}`,
        ok: async () => {
            const a = jobEnv('acceptation');
            if (!a) return 'Aucun job ne déploie dans l\'environnement acceptation (clé environment).';
            const [n, j] = a;
            if (j.variables.ENVIRONNEMENT !== 'acceptation') return `Dans le job ${n}, la variable ENVIRONNEMENT doit valoir acceptation (vous avez « ${j.variables.ENVIRONNEMENT} »).`;
            if (String(j.variables.PORT) !== '8080') return `Dans le job ${n}, la variable PORT doit valoir "8080" (vous avez « ${j.variables.PORT} »).`;
            if (manuel(j)) return `Le job ${n} est manuel : l'acceptation doit se déployer toute seule à chaque push sur main.`;
            const c = await config(8080);
            if (c.erreur) return `${c.erreur}. Le job ${n} a-t-il réussi ? Lisez la fin de son journal.`;
            if (c.environnement !== 'acceptation') return `Le port 8080 affiche l'environnement « ${c.environnement} ».`;
            if (SUR_MAIN && c.version !== SHA) return `L'acceptation fait tourner ${c.version}, pas le dernier commit ${SHA}.`;
            return question('q6', (r) => /environnement|port/.test(r) && !/^environment$/.test(r), [
                [/^environment$/, 'environment est une clé de GitLab, pas une variable. On demande une des lignes sous variables:.'],
                [/image/, 'L\'image est justement la même partout : c\'est tout l\'intérêt. Cherchez sous variables:.'],
                [/serveur/, 'Les deux environnements sont sur le même serveur. Cherchez ce qui change sous variables:.'],
            ], 'Comparez les lignes sous variables: des deux jobs.');
        },
    },
    {
        titre: 'La production, sur une version',
        texte: `La production ne doit recevoir que des versions **numérotées**, et seulement quand quelqu'un le décide.

> **À savoir**
> - **Livraison continue** : chaque version est prête à partir en production, mais une personne décide quand, avec un bouton.
> - **Déploiement continu** : chaque version qui passe le pipeline part en production toute seule.
> - Une version de production porte un numéro : le tag \`vX.Y.Z\` (versionnage sémantique).

**À faire**

1. Ajoutez ce job à la fin de \`.gitlab-ci.yml\` :
${RAPPEL_JOB('production', 'production', '80', '    - if: $CI_COMMIT_TAG =~ /^v\\d+\\.\\d+\\.\\d+$/\n      when: manual', 'http://$SERVEUR')}
2. CLE_SSH est protégée : les pipelines des tags ne la reçoivent que si les tags sont protégés. **Settings › Repository › Protected tags › Add tag** : Tag \`v*\`, Allowed to create : Maintainers, puis Protect.
3. Poussez main, attendez le pipeline vert, puis créez et poussez la version :
   \`\`\`
   git tag v1.0.0
   git push gitlab v1.0.0
   \`\`\`
4. **Build › Pipelines** : le pipeline du tag v1.0.0 attend sur le job **production**. Cliquez sur ▶. Ouvrez ensuite **Operate › Environments**.

**Question** (dans \`reponses.md\`)
- \`q7\` : avec ce bouton, fait-on de la livraison continue ou du déploiement continu ?

${COMMIT}`,
        ok: async () => {
            const p = jobEnv('production');
            if (!p) return 'Aucun job ne déploie dans l\'environnement production (clé environment).';
            const [n, j] = p;
            if (j.variables.ENVIRONNEMENT !== 'production' || String(j.variables.PORT) !== '80') return `Dans le job ${n}, il faut ENVIRONNEMENT: production et PORT: "80".`;
            const regles = reglesDe(j);
            if (!regles.some((r) => r && /CI_COMMIT_TAG/.test(String(r.if || '')))) return `Le job ${n} n'a pas de règle sur $CI_COMMIT_TAG.`;
            if (regles.some((r) => r && /CI_COMMIT_BRANCH/.test(String(r.if || '')) && r.when !== 'never')) return `Le job ${n} se déploie encore sur une branche : seulement sur les tags.`;
            if (!manuel(j)) return `Le job ${n} n'est pas manuel (when: manual).`;
            if (deploiements.some(([, x]) => nomEnv(x) !== 'acceptation' && nomEnv(x) !== 'production')) return 'Il reste un job de déploiement sans environnement (l\'ancien deployer ?) : retirez-le.';
            if (!deploye('production').some((l) => SEMVER.test(l.version))) return 'Aucune version numérotée n\'a encore été déployée en production. Avez-vous cliqué sur ▶ dans le pipeline du tag ? S\'il échoue avec « CLE_SSH n\'existe pas », protégez les tags v* (étape 2), puis créez la version suivante, v1.0.1.';
            return question('q7', (r) => /livraison continue|continuous delivery/.test(r), [
                [/deploiement continu|continuous deployment/, 'Non : avec le bouton, la production attend qu\'une personne décide. Relisez l\'encadré « À savoir ».'],
                [/^cd$/, 'CD peut vouloir dire deux choses. Lequel des deux termes de l\'encadré ?'],
            ], 'La réponse est l\'un des deux termes de l\'encadré « À savoir ».');
        },
    },
    {
        titre: 'Une nouvelle version, essayée en acceptation',
        texte: `L'équipe a préparé un nouveau design.

**À faire**

1. Récupérez-le et poussez-le :
   \`\`\`
   git pull --no-rebase --no-edit ${DEPOT_VENDREDI}.git nouveau-design
   git push gitlab main
   \`\`\`
2. Quand le pipeline est vert, ouvrez l'acceptation, \`http://<IP serveur>:8080\`, et ajoutez une tâche. Regardez bien.

**Question** (dans \`reponses.md\`)
- \`q8\` : les tests passent. Quel défaut voyez-vous en acceptation ?

${COMMIT}`,
        ok: async () => {
            if (!deploye('acceptation').some((l) => defectueux(l.tag))) return 'L\'acceptation n\'a pas encore reçu le nouveau design (étape 1).';
            return question('q8', (r) => /invisible|blanc|vide|voit (pas|plus|rien)|affich|dispar|lisible|lit (pas|plus)|transparent|meme couleur/.test(r), [
                [/^(rien|aucun|aucune|non|pas de defaut|ok|tout marche)/, 'Ajoutez une tâche sur le port 8080 et regardez la liste : que voyez-vous de chaque tâche ?'],
                [/couleur|design|fond|style/, 'Le design a changé, oui. Mais qu\'est-ce qui ne va plus pour l\'utilisateur, dans la liste des tâches ?'],
            ], 'Ajoutez une tâche sur le port 8080 et décrivez ce que vous voyez dans la liste.');
        },
    },
    {
        titre: 'Livrer quand même, puis revenir en arrière',
        texte: `Le chef de projet est pressé et décide de livrer quand même.

> **À savoir**
> - **Retour arrière** (rollback) : relancer en production la version précédente, déjà construite et déjà essayée, sans toucher au code.
> - C'est possible parce que chaque version a gardé sa propre image dans le registre.

**À faire**

1. Livrez la nouvelle version :
   \`\`\`
   git tag v1.1.0
   git push gitlab v1.1.0
   \`\`\`
   Dans le pipeline du tag, cliquez sur ▶ du job production. Ouvrez \`http://<IP serveur>\` : le défaut est en production.
2. **Operate › Environments › production**. Sur la ligne du déploiement v1.0.0, cliquez sur **Rollback environment**, puis confirmez. Rechargez \`http://<IP serveur>\`.
3. Pour faire contrôler cette mission, relancez le job **missions** du dernier pipeline de main (bouton ↻).

**Question** (dans \`reponses.md\`)
- \`q9\` : quelle version tourne en production après le retour arrière ?

${COMMIT}`,
        ok: async () => {
            const prod = deploye('production');
            const bugs = prod.map((l, i) => (defectueux(l.tag) ? i : -1)).filter((i) => i >= 0);
            if (!bugs.length) return 'La production n\'a pas encore reçu la nouvelle version (étape 1).';
            let retour = null;
            for (const i of bugs) for (const l of prod.slice(i + 1)) if (defectueux(l.tag) === false && ancetre(l.tag, prod[i].tag)) retour = l;
            if (!retour) {
                if (defectueux(prod[prod.length - 1].tag)) return `La production fait toujours tourner la version défectueuse (${prod[bugs[bugs.length - 1]].version}). Faites le retour arrière (étape 2).`;
                return 'La production a reçu une version plus récente, pas la précédente : utilisez Rollback environment dans Operate › Environments.';
            }
            const attendu = normaliser(retour.version);
            const fautive = normaliser(prod[bugs[bugs.length - 1]].version);
            return question('q9', (r) => r.replace(/^v/, '') === attendu.replace(/^v/, ''), [
                [new RegExp(`^v?${fautive.replace(/^v/, '').replace(/ /g, '.')}$`), 'C\'est la version défectueuse. Rechargez la page de production : quelle version est revenue ?'],
                [/^[0-9a-f]{7,40}$/, `C'est le numéro du commit. On demande la version, le tag, par exemple ${retour.version}.`],
            ], 'Regardez Operate › Environments › production.');
        },
    },
];
const BONUS_VENDREDI = [
    {
        titre: 'Bonus : corriger et livrer',
        texte: `Le défaut est toujours dans main. Corrigez-le, puis livrez la correction.

**À faire** : annulez le commit fautif avec \`git revert <numéro du commit>\` (vu en S2, le numéro est dans \`git log --oneline\`), poussez, vérifiez l'acceptation, puis créez le tag de la version corrective et déployez-le avec ▶. Une correction change le dernier chiffre de la version.`,
        ok: async () => {
            const prod = deploye('production');
            const d = prod[prod.length - 1];
            if (!d || !SEMVER.test(d.version) || defectueux(d.tag) !== false) return 'La production ne fait pas encore tourner une version corrigée et numérotée.';
            const fautifs = (git('log', '--format=%h', '--', 'src/static/css/styles.css') || '').split('\n').filter((h) => h && defectueux(h));
            if (!fautifs.some((h) => ancetre(h, d.tag))) return 'La production fait tourner une version antérieure au défaut, pas une correction.';
            if (d.version !== 'v1.1.1') return `La correction est en production sous ${d.version}. Une correction de v1.1.0 s'appelle v1.1.1 : c'est le dernier chiffre qui change.`;
            return null;
        },
    },
    {
        titre: 'Bonus : un seul modèle pour les deux déploiements',
        texte: `Les jobs acceptation et production répètent les mêmes lignes. Écrivez-les une seule fois.

**À faire** : un job caché \`.deployer\` (son nom commence par un point) avec \`extends: .ssh\`, \`stage\` et \`script\`. Les jobs acceptation et production font \`extends: .deployer\` et ne gardent que ce qui change.`,
        ok: async () => {
            const m = Object.entries(modeles).find(([, j]) => /deployer\.sh/.test(scriptDe(j)));
            if (!m) return 'Aucun job caché (nom commençant par un point) ne lance deploy/deployer.sh.';
            const a = jobEnv('acceptation');
            const p = jobEnv('production');
            if (!a || !p || !a[1].chaine.includes(m[0]) || !p[1].chaine.includes(m[0])) return `Les jobs acceptation et production doivent faire extends: ${m[0]}.`;
            return null;
        },
    },
];

// ---------- ticket « Missions » ----------
async function api(methode, chemin, corps) {
    const r = await fetch(`${env.CI_API_V4_URL}/projects/${env.CI_PROJECT_ID}${chemin}`, {
        method: methode,
        headers: { 'PRIVATE-TOKEN': env.MISSIONS_JETON, 'Content-Type': 'application/json' },
        body: corps ? JSON.stringify(corps) : undefined,
    });
    if (!r.ok) throw new Error(`${methode} ${chemin} : ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
}
async function ticket(description, nouvelles) {
    const liste = await api('GET', '/issues?state=all&per_page=100&search=Missions&in=title');
    let t = liste.find((i) => i.title === 'Missions');
    if (!t) t = await api('POST', '/issues', { title: 'Missions', description });
    else await api('PUT', `/issues/${t.iid}`, { description, state_event: 'reopen' });
    for (const n of nouvelles) await api('POST', `/issues/${t.iid}/notes`, { body: n });
    return t;
}

async function evaluer(liste) {
    const r = [];
    for (const m of liste) r.push({ m, pb: await m.ok() });
    return r;
}

async function main() {
    console.log('\n======================= MISSIONS =======================\n');
    if (ci._erreur) {
        console.log('Votre .gitlab-ci.yml est illisible : ' + ci._erreur.split('\n')[0]);
        process.exit(1);
    }
    const vendredi = env.JOUR === 'vendredi';
    const jeudi = await evaluer(JEUDI);
    const jeudiFini = jeudi.every((r) => !r.pb);
    const jours = [['Jeudi', jeudi, await evaluer(BONUS_JEUDI)]];
    if (vendredi && jeudiFini) jours.push(['Vendredi', await evaluer(VENDREDI), await evaluer(BONUS_VENDREDI)]);

    // Missions faites dans l'ordre : on s'arrête à la première qui manque
    let courante = null;
    const faites = [];
    for (const [jour, principales, bonus] of jours) {
        let i = 0;
        for (; i < principales.length && !principales[i].pb; i++) faites.push(`${jour} – mission ${i + 1} : ${principales[i].m.titre}`);
        if (i < principales.length) { courante = { jour, numero: i + 1, total: principales.length, ...principales[i] }; break; }
        for (const b of bonus) if (!b.pb) faites.push(`${jour} – ${b.m.titre}`);
        if (jour === jours[jours.length - 1][0]) {
            const b = bonus.find((x) => x.pb);
            if (b) courante = { jour, bonus: true, ...b };
        }
    }

    let corps = `Ce ticket est tenu à jour par votre pipeline (job **missions**), à chaque push. Dernier contrôle : pipeline #${env.CI_PIPELINE_IID || '?'}, commit ${SHA}.\n\n`;
    if (faites.length) corps += '### Réussi\n\n' + faites.map((f) => `- [x] ${f}`).join('\n') + '\n\n';
    let log;
    if (!courante) {
        corps += vendredi || !jeudiFini ? '### Toutes les missions sont réussies, bonus compris. Bravo !\n' : '### Toutes les missions de jeudi sont réussies, bonus compris.\n\nLes missions de vendredi arriveront avec le code de vendredi.\n';
        log = 'TOUTES LES MISSIONS SONT RÉUSSIES.';
    } else {
        const nom = courante.bonus ? courante.m.titre : `Mission ${courante.numero} sur ${courante.total} : ${courante.m.titre}`;
        corps += `### ${courante.jour} – ${nom}\n\n`;
        if (courante.bonus) corps += 'Les missions sont réussies. Pour aller plus loin :\n\n';
        corps += courante.m.texte + '\n\n';
        corps += `---\n\n**Ce qui manque encore** : ${courante.pb}\n`;
        log = `${courante.jour} – ${nom}\nCe qui manque : ${courante.pb}`;
    }
    if (vendredi && !jeudiFini) corps = `**Il reste des missions de jeudi** : terminez-les d'abord, les missions de vendredi suivront.\n\n` + corps;

    console.log(log);
    console.log('\nLa mission complète est dans le ticket « Missions » : Plan › Issues.');
    console.log('========================================================\n');

    if (!env.MISSIONS_JETON) {
        console.log('La variable MISSIONS_JETON n\'existe pas : le ticket ne peut pas être créé. Suivez la mission 1 du README.');
        process.exit(1);
    }
    // Un commentaire pour chaque mission réussie depuis le dernier contrôle
    let avant = [];
    try {
        const liste = await api('GET', '/issues?state=all&per_page=100&search=Missions&in=title');
        const t = liste.find((i) => i.title === 'Missions');
        avant = ((t && t.description) || '').split('\n').filter((l) => l.startsWith('- [x] ')).map((l) => l.slice(6));
    } catch (e) {
        console.log('Le jeton MISSIONS_JETON est refusé par GitLab : ' + e.message);
        console.log('Vérifiez le jeton (rôle Reporter, scope api) et la variable (mission 1 du README).');
        process.exit(1);
    }
    const nouvelles = faites.filter((f) => !avant.includes(f));
    await ticket(corps, nouvelles.length ? [`Réussi : ${nouvelles.join(' ; ')}.`] : []);
    process.exit(courante && !courante.bonus ? 1 : 0);
}

main().catch((e) => { console.log('Erreur du contrôle : ' + e.message); process.exit(1); });

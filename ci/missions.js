// Missions du module I324 (S6) : lancé par le job « missions » à la fin du pipeline.
// JOUR=jeudi : déployer sur le serveur. JOUR=vendredi : acceptation, production, retour arrière.
// Lit .gitlab-ci.yml et deploy/deployer.sh, interroge le registre et la VM serveur, puis affiche la suite.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const yaml = require(process.env.OUTILS + '/node_modules/js-yaml');

const env = process.env;
const SHA = env.CI_COMMIT_SHORT_SHA || '';
const SUR_MAIN = env.CI_COMMIT_BRANCH === env.CI_DEFAULT_BRANCH;
const SEMVER = /^v\d+\.\d+\.\d+$/;
const lire = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const sansCommentaires = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

// ---------- .gitlab-ci.yml ----------
const brut = lire('.gitlab-ci.yml');
let ci = {};
try { ci = yaml.load(brut) || {}; } catch (e) { ci = { _erreur: e.message }; }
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
function ssh(cmd) {
    const k = path.join(os.tmpdir(), 'cle-missions');
    fs.writeFileSync(k, lire(CLE).replace(/\r/g, '').trimEnd() + '\n', { mode: 0o600 });
    try {
        const out = execFileSync('ssh', ['-i', k, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null',
            '-o', 'ConnectTimeout=8', '-o', 'LogLevel=ERROR', `deploy@${env.SERVEUR}`, cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return { ok: true, out };
    } catch (e) { return { ok: false, err: String(e.stderr || e.message) }; }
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
async function imageExiste(tag) {
    try {
        const chemin = env.CI_REGISTRY_IMAGE.slice(env.CI_REGISTRY.length + 1);
        const auth = 'Basic ' + Buffer.from('gitlab-ci-token:' + env.CI_JOB_TOKEN).toString('base64');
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

// ---------- missions ----------
const JEUDI = [
    {
        titre: 'Le registre d\'images',
        besoin: 'Le pipeline doit pouvoir ranger l\'image de l\'application dans votre GitLab.',
        indice: 'Sur la VM gitlab : sudo bash preparer-gitlab.sh, puis sur la VM runner : sudo bash preparer-runner.sh (étape 2).',
        ok: async () => (env.CI_REGISTRY ? null : 'Le registre de votre GitLab n\'est pas activé.'),
    },
    {
        titre: 'L\'image dans le registre',
        besoin: 'À chaque push sur main, le pipeline construit l\'image et la range dans le registre, avec le numéro du commit comme étiquette.',
        indice: 'Ajoutez « - local: ci/build.yml » sous include (étape 3). Le job construire-image doit être vert : sinon, lisez la fin de son journal.',
        ok: async () => {
            if (!inclus('ci/build.yml')) return '.gitlab-ci.yml n\'inclut pas ci/build.yml.';
            if (!SUR_MAIN) return null;
            if (!env.CI_REGISTRY) return 'Le registre n\'est pas activé (mission 1).';
            if (!(await imageExiste(SHA))) return `L'image ${env.CI_REGISTRY_IMAGE}:${SHA} n'est pas dans le registre. Le job construire-image a-t-il réussi ?`;
            return null;
        },
    },
    {
        titre: 'Les variables du déploiement',
        besoin: 'Le pipeline doit savoir où déployer, et avoir la clé pour s\'y connecter, sans que la clé soit écrite dans le code.',
        indice: 'Settings > CI/CD > Variables : SERVEUR (l\'adresse de la VM serveur) et CLE_SSH (Type : File, Protect variable coché, tout le contenu de cle-deploy) (étape 5).',
        ok: async () => {
            if (/PRIVATE KEY/.test(brut)) return 'La clé privée est écrite dans .gitlab-ci.yml : tout le monde peut la lire. Retirez-la, et créez une nouvelle paire de clés.';
            if (!env.SERVEUR) return 'La variable SERVEUR n\'existe pas.';
            if (!/^[\w.-]+$/.test(env.SERVEUR)) return `SERVEUR vaut « ${env.SERVEUR} » : il faut seulement l'adresse, par exemple 192.168.80.140.`;
            if (!env.CLE_SSH) return SUR_MAIN ? 'La variable CLE_SSH n\'existe pas.' : 'CLE_SSH est protégée : elle n\'existe que sur main. Poussez sur main.';
            if (!CLE) return 'CLE_SSH doit être de type File, pas Variable.';
            const k = lire(CLE);
            if (/^ssh-ed25519 /m.test(k) && !/PRIVATE KEY/.test(k)) return 'CLE_SSH contient la clé publique (cle-deploy.pub). Il faut la clé privée (cle-deploy).';
            if (!/BEGIN OPENSSH PRIVATE KEY[\s\S]*END OPENSSH PRIVATE KEY/.test(k)) return 'CLE_SSH ne contient pas une clé privée complète : copiez tout, de -----BEGIN jusqu\'à -----END OPENSSH PRIVATE KEY-----.';
            return null;
        },
    },
    {
        titre: 'La connexion SSH',
        besoin: 'Le pipeline se connecte au serveur avec le compte deploy, sans mot de passe.',
        indice: 'Sur la VM serveur, la clé publique (cle-deploy.pub) doit être dans /home/deploy/.ssh/authorized_keys (étape 5).',
        ok: async () => {
            if (!CLE || !env.SERVEUR) return 'Il faut d\'abord les variables (mission 3).';
            const r = ssh('docker version --format "{{.Server.Version}}"');
            if (r.ok) return null;
            if (/Permission denied/i.test(r.err)) return 'Le serveur refuse la clé : la clé publique n\'est pas dans authorized_keys du compte deploy, ou ce n\'est pas la même paire que CLE_SSH.';
            if (/refused/i.test(r.err)) return 'Le serveur SSH ne répond pas sur la VM serveur : sudo apt install -y openssh-server.';
            if (/timed out|No route|resolve|unreachable/i.test(r.err)) return `${env.SERVEUR} ne répond pas : vérifiez l'adresse (hostname -I sur la VM serveur) et que la VM est allumée.`;
            if (/docker/i.test(r.err)) return 'La connexion fonctionne, mais deploy ne peut pas utiliser Docker : relancez preparer-serveur.sh sur la VM serveur.';
            return 'Connexion impossible : ' + r.err.split('\n')[0];
        },
    },
    {
        titre: 'Le job de déploiement',
        besoin: 'À chaque push sur main, un job envoie le script de déploiement sur le serveur et le lance.',
        indice: 'Étape 6 : le job deployer, dans le stage deploy, avec extends: .ssh, et « - local: ci/ssh.yml » sous include.',
        ok: async () => {
            if (!inclus('ci/ssh.yml')) return '.gitlab-ci.yml n\'inclut pas ci/ssh.yml.';
            if (!deploiements.length) return 'Aucun job ne lance deploy/deployer.sh.';
            const [n, j] = deploiements[0];
            if (!j.chaine.includes('.ssh')) return `Le job ${n} n'a pas extends: .ssh : il ne sait pas se connecter au serveur.`;
            if (j.stage !== 'deploy') return `Le job ${n} doit être dans le stage deploy.`;
            return null;
        },
    },
    {
        titre: 'L\'application en ligne',
        besoin: 'Sur http://<IP serveur>, la page de l\'application s\'affiche, dans la version que le pipeline vient de déployer.',
        indice: 'Complétez les deux « À compléter » de deploy/deployer.sh : supprimer l\'ancien conteneur (docker rm -f), puis lancer le nouveau (docker run -d --name … -p …:3000 -e … image).',
        ok: async () => {
            if (!CLE || !env.SERVEUR) return 'Il faut d\'abord les missions 3 et 4.';
            const prod = deploye('production');
            if (!prod.length) return 'Le serveur n\'a encore reçu aucun déploiement : le job deployer a-t-il tourné et réussi ?';
            const dernier = prod[prod.length - 1];
            const c = await config(80);
            if (c.erreur) return `Le job a déployé ${dernier.tag}, mais ${c.erreur}. Le conteneur est-il lancé ?`;
            if (c.version !== dernier.tag) return `Le dernier déploiement est ${dernier.tag}, mais le serveur fait tourner ${c.version} : l'ancien conteneur n'a pas été remplacé.`;
            if (c.environnement !== 'production') return `La page affiche « Environnement : ${c.environnement} » : le conteneur n'a pas reçu la variable ENVIRONNEMENT (option -e de docker run).`;
            return null;
        },
    },
];
const BONUS_JEUDI = [
    {
        titre: 'Bonus : vérifier après le déploiement',
        besoin: 'Un déploiement peut réussir alors que l\'application ne démarre pas. Le job doit échouer si la page ne répond pas.',
        indice: 'À la fin de deploy/deployer.sh : attendez quelques secondes (sleep 5), puis curl -fsS http://localhost:$PORT/config. Si la page ne répond pas, curl échoue, et le job aussi.',
        ok: async () => (/\b(curl|wget)\b/.test(script) ? null : 'deploy/deployer.sh ne vérifie pas que la page répond.'),
    },
    {
        titre: 'Bonus : des données qui survivent',
        besoin: 'À chaque déploiement, les tâches disparaissent : elles sont dans le conteneur, supprimé à chaque fois. Gardez-les.',
        indice: 'Dans docker run, ajoutez -v todo-$ENVIRONNEMENT:/app/data : Docker garde le dossier /app/data dans un volume, qui survit au conteneur.',
        ok: async () => (/docker run[^\n]*(-v|--volume|--mount)[^\n]*\/app\/data/.test(script) ? null : 'Le docker run de deploy/deployer.sh n\'a pas de volume pour /app/data.'),
    },
];
const VENDREDI = [
    {
        titre: 'L\'environnement d\'acceptation',
        besoin: 'Chaque nouvelle version doit pouvoir être essayée sur le serveur avant la production : port 8080, avec le bandeau « acceptation ».',
        indice: 'Étape 1 : le job acceptation, avec environment: name: acceptation et les variables ENVIRONNEMENT: acceptation et PORT: "8080".',
        ok: async () => {
            const a = jobEnv('acceptation');
            if (!a) return 'Aucun job ne déploie dans l\'environnement acceptation (clé environment).';
            const [n, j] = a;
            if (j.variables.ENVIRONNEMENT !== 'acceptation') return `Dans le job ${n}, la variable ENVIRONNEMENT doit valoir acceptation.`;
            if (String(j.variables.PORT) !== '8080') return `Dans le job ${n}, la variable PORT doit valoir "8080".`;
            if (manuel(j)) return `Le job ${n} est manuel : l'acceptation doit se déployer toute seule à chaque push sur main.`;
            const c = await config(8080);
            if (c.erreur) return `${c.erreur}. Le job ${n} a-t-il réussi ?`;
            if (c.environnement !== 'acceptation') return `Le port 8080 affiche l'environnement « ${c.environnement} ».`;
            if (SUR_MAIN && c.version !== SHA) return `L'acceptation fait tourner ${c.version}, pas le dernier commit ${SHA}.`;
            return null;
        },
    },
    {
        titre: 'La production, à la main, sur une version',
        besoin: 'La production ne reçoit que des versions numérotées (tag vX.Y.Z), et seulement quand quelqu\'un clique sur le bouton.',
        indice: 'Étapes 2 et 3 : le job production (rules sur $CI_COMMIT_TAG, when: manual), les tags v* protégés, le tag v1.0.0, puis ▶ dans le pipeline du tag.',
        ok: async () => {
            const p = jobEnv('production');
            if (!p) return 'Aucun job ne déploie dans l\'environnement production (clé environment).';
            const [n, j] = p;
            if (j.variables.ENVIRONNEMENT !== 'production' || String(j.variables.PORT) !== '80') return `Dans le job ${n}, il faut ENVIRONNEMENT: production et PORT: "80".`;
            const regles = reglesDe(j);
            if (!regles.some((r) => r && /CI_COMMIT_TAG/.test(String(r.if || '')))) return `Le job ${n} n'a pas de règle sur $CI_COMMIT_TAG.`;
            if (regles.some((r) => r && /CI_COMMIT_BRANCH/.test(String(r.if || '')) && r.when !== 'never')) return `Le job ${n} se déploie encore sur une branche : seulement sur les tags.`;
            if (!manuel(j)) return `Le job ${n} n'est pas manuel (when: manual).`;
            if (!deploye('production').some((l) => SEMVER.test(l.version))) return 'Aucune version numérotée n\'a encore été déployée en production. Avez-vous cliqué sur ▶ dans le pipeline du tag ?';
            const c = await config(80);
            if (c.erreur) return `${c.erreur}.`;
            return null;
        },
    },
    {
        titre: 'Le retour arrière',
        besoin: 'La nouvelle version a un défaut en production. Revenez à la version précédente depuis GitLab, sans toucher au code.',
        indice: 'Étape 4 : récupérez la nouvelle version, essayez-la en acceptation, livrez v1.1.0 en production, puis Operate > Environments > production > Rollback environment sur la version précédente.',
        ok: async () => {
            const prod = deploye('production');
            const bugs = prod.map((l, i) => (defectueux(l.tag) ? i : -1)).filter((i) => i >= 0);
            if (!bugs.length) return 'La production n\'a pas encore reçu la nouvelle version (v1.1.0).';
            // Retour arrière : après une version défectueuse, la production a reçu une version plus ancienne, sans le défaut
            const retour = bugs.some((i) => prod.slice(i + 1).some((l) => defectueux(l.tag) === false && ancetre(l.tag, prod[i].tag)));
            if (retour) return null;
            if (defectueux(prod[prod.length - 1].tag)) return `La production fait toujours tourner la version défectueuse (${prod[bugs[bugs.length - 1]].version}).`;
            return 'La production a reçu une version plus récente, pas la précédente : utilisez Rollback dans Operate > Environments.';
        },
    },
];
const BONUS_VENDREDI = [
    {
        titre: 'Bonus : corriger et livrer',
        besoin: 'Corrigez le défaut, puis livrez la correction en production avec un nouveau numéro de version.',
        indice: 'Annulez le commit fautif avec git revert, poussez, vérifiez l\'acceptation, puis créez le tag v1.1.1 et déployez-le avec ▶.',
        ok: async () => {
            const prod = deploye('production');
            const d = prod[prod.length - 1];
            if (!d || !SEMVER.test(d.version) || defectueux(d.tag) !== false) return 'La production ne fait pas tourner une version corrigée et numérotée.';
            const fautifs = (git('log', '--format=%h', '--', 'src/static/css/styles.css') || '').split('\n').filter((h) => h && defectueux(h));
            if (!fautifs.some((h) => ancetre(h, d.tag))) return 'La production fait tourner une version antérieure au défaut, pas une correction.';
            return null;
        },
    },
    {
        titre: 'Bonus : un seul modèle pour les deux déploiements',
        besoin: 'Les jobs acceptation et production répètent les mêmes lignes. Écrivez-les une seule fois.',
        indice: 'Un job caché .deployer (son nom commence par un point) avec extends: .ssh, stage et script. Les jobs acceptation et production font extends: .deployer et ne gardent que ce qui change.',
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

// ---------- affichage ----------
async function evaluer(liste) {
    const r = [];
    for (const m of liste) r.push({ m, pb: await m.ok() });
    return r;
}
function afficher(titre, res, debut) {
    console.log(`--- ${titre} ---`);
    res.forEach(({ m, pb }, i) => console.log(`${pb ? '[ À FAIRE ]' : '[ OK ]   '} ${m.titre.startsWith('Bonus') ? '' : `Mission ${debut + i} : `}${m.titre}`));
    console.log('');
}
function detail({ m, pb }, numero) {
    console.log(`${numero ? `Mission ${numero} : ` : ''}${m.titre}`);
    console.log(`Le besoin : « ${m.besoin} »`);
    console.log(`Ce qui manque : ${pb}`);
    console.log(`Indice : ${m.indice}`);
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
    let principales, bonus, titre;
    if (vendredi && jeudiFini) {
        principales = await evaluer(VENDREDI);
        bonus = await evaluer(BONUS_VENDREDI);
        titre = 'Vendredi';
    } else {
        principales = jeudi;
        bonus = await evaluer(BONUS_JEUDI);
        titre = vendredi ? 'Jeudi (à terminer avant les missions de vendredi)' : 'Jeudi';
    }
    afficher(titre, principales, 1);
    afficher('Pour aller plus loin', bonus, 1);
    console.log('========================================================');
    const suivante = principales.findIndex((r) => r.pb);
    if (suivante >= 0) {
        detail(principales[suivante], suivante + 1);
        console.log(`${principales.filter((r) => !r.pb).length} sur ${principales.length} réussies. Corrigez, faites un commit, poussez.`);
        console.log('========================================================\n');
        process.exit(1);
    }
    console.log('TOUTES LES MISSIONS SONT RÉUSSIES.');
    const b = bonus.find((r) => r.pb);
    if (b) { console.log('Pour aller plus loin :'); detail(b); } else console.log('Bonus compris. Bravo !');
    console.log('========================================================\n');
    process.exit(0);
}

main();

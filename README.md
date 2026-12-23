# Trail Planning

PWA hors ligne d'abord : `docs/` (servi par GitHub Pages), données synchronisées avec un Google Sheet par `apps-script/Code.gs`.

## 1. Mettre l'API en place (une fois, sur ordi)

1. Fais une copie du Google Sheet, par sécurité.
2. Dans le Sheet d'origine : Extensions → Apps Script. Remplace le contenu de `Code.gs` par celui de `apps-script/Code.gs`, puis enregistre.
3. Choisis la fonction `creerCle` en haut, puis Exécuter. La clé s'affiche dans le journal : copie-la, ne la mets jamais dans le dépôt.
4. Déployer → **Nouveau déploiement** → Application Web. Exécuter en tant que : **Moi**. Accès : **Tout le monde** (pas « tout utilisateur disposant d'un compte Google »). La clé protège les données.
5. Copie l'adresse qui finit par `/exec`. L'ouvrir doit afficher `{"ok":true,"app":"Trail Planning"}`.

L'ancienne app garde son adresse et continue de marcher. Ne modifie plus rien dedans une fois passé à la nouvelle : ses modifications ne sont pas datées pour les conflits.

Pour changer `Code.gs` plus tard : Déployer → Gérer les déploiements → modifier → Nouvelle version (l'adresse ne change pas).

## 2. Mettre l'app en ligne

GitHub → Settings → Pages → Deploy from a branch → `main`, dossier `/docs`.

## 3. Installer sur l'iPhone

1. Ouvre l'adresse GitHub Pages dans Safari.
2. Partager → Sur l'écran d'accueil.
3. Ouvre l'app **depuis l'écran d'accueil**, puis Réglages → Synchronisation : colle l'adresse `/exec` et la clé.

Safari et l'app installée ne partagent pas leurs données, et iOS peut effacer celles de Safari : utilise l'app installée. Ouvre-la une fois avec du réseau avant une course, et attends que tout soit envoyé.

## Développer

- À chaque mise en ligne, changer `VERSION` dans `docs/sw.js` (et `APPV` dans `docs/index.html`). Sinon les téléphones gardent l'ancienne version. La nouvelle apparaît à la deuxième ouverture.
- `docs/store.js` : stockage IndexedDB, file d'envoi, synchro. En cas de conflit, la modification la plus récente gagne, à l'échelle du plan entier.
- Tout est écrit sur le téléphone à chaque modification, puis envoyé à l'ouverture, au retour dans l'app, au retour du réseau et 1,5 s après une modification.

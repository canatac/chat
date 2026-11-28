# Sites ZIP et serveur web de test

Cette évolution complète les mini-apps temporaires. Elle importe un **site statique déjà prêt** : HTML, CSS, JavaScript, JSON, images, polices ou petits médias. Un build React/Vite est accepté ; son code JavaScript s’exécute dans le navigateur. Les questionnaires partagés avec des réponses persistées restent les mini-apps de type questionnaire/disponibilités.

## Utilisation

1. Ouvrir **Mini-apps** dans le bandeau, ou depuis le menu du compte sur mobile.
2. Choisir la durée de vie, sélectionner le ZIP, puis **Importer le site**. Une carte est publiée dans le salon après réussite de l’import.
3. Ouvrir le site. Activer **JavaScript du site** pour un build React/Vite ou une page interactive.
4. Cliquer sur **Démarrer le serveur de test** : l’URL temporaire apparaît, avec le site dans un aperçu isolé. **Actualiser le site** recharge l’aperçu ; **Ouvrir l’aperçu** ouvre sa page dans un nouvel onglet.
5. **Arrêter le serveur de test** ou fermer le panneau termine cette session. Une autre personne peut continuer son propre aperçu. Le véritable listener HTTP se ferme quand il ne reste plus de session.

L’import ne contacte pas le fournisseur IA. Le site reste disponible après redémarrage de la chatroom, jusqu’à l’expiration de la mini-app. Les serveurs de test se relancent à la demande et leurs sessions durent au plus **30 minutes**, sans dépasser l’expiration de l’app. Une session expirée peut être redémarrée. Le nettoyage du listener sans session valide tourne toutes les 30 secondes.

## Préparer l’archive

Le ZIP doit contenir un `index.html` à sa racine ou dans un dossier englobant (`dist/index.html`, par exemple). Des sous-pages sont acceptées. S’il existe plusieurs points d’entrée de même profondeur sans racine unique, l’import demande de simplifier l’archive.

Pour Vite, compiler localement avec une base relative (`base: './'` ou `vite build --base=./`), puis zipper **les fichiers produits dans `dist`**. Toutes les dépendances nécessaires doivent être incluses. Les URL absolues à la racine dans les attributs HTML, les styles CSS `url(...)` et `@import` sont adaptées à l’URL de test. Les imports de modules JavaScript relatifs sont conservés.

Les chaînes d’URL écrites dans le JavaScript ne sont pas réécrites : utiliser des chemins relatifs ou `import.meta.url`. Pour une SPA, privilégier un routeur par fragment (`HashRouter`). Les accès au stockage de l’origine du chat et les hypothèses sur l’URL `/` ne sont pas compatibles avec cet aperçu isolé. Une CSP ajoutée par le site lui-même peut imposer des contraintes supplémentaires.

Inclure uniquement le site prêt à servir. Un projet source à installer, `node_modules`, un serveur Node/PHP, les fichiers cachés (`.env`, `.git`, `.DS_Store`), `__MACOSX` ou d’autres fichiers non statiques font refuser l’archive. Retirer ces éléments lors de sa préparation. HTML et CSS doivent être en UTF-8.

## Isolation et accès

Les cartes, les informations de l’app, l’import et les commandes du serveur exigent une session autorisée dans le salon. La gestion du contenu et de l’expiration reste réservée au créateur et aux administrateurs.

Un aperçu utilise une **URL aléatoire de lecture**, limitée à ce site et à cette session. Toute personne possédant cette URL peut consulter ses fichiers pendant sa validité : la garder confidentielle. Pour partager dans l’équipe, utiliser le lien normal de la mini-app, qui demande une connexion et l’accès au salon. Les fichiers vérifient à chaque requête que la session du membre qui a ouvert l’aperçu et son accès au salon restent valides. Arrêt, suppression, expiration ou révocation retirent l’accès. Une page déjà affichée dans un autre onglet peut rester visible en mémoire ; les nouvelles requêtes sont refusées.

Le token de connexion du chat reste au serveur ; il n’est pas inclus dans le site. L’iframe et les réponses HTML imposent une origine opaque, même si l’URL est ouverte séparément. `allow-same-origin`, les fenêtres surgissantes, les formulaires natifs, les iframes imbriquées et les workers ne sont pas autorisés. La CSP restreint le chargement de scripts, styles, images et données au dossier de l’aperçu, en plus des ressources `data:`/`blob:` expressément permises. Les dépendances CDN ne sont donc pas chargées. Le serveur n’exécute ni scripts shell, ni `npm install`, ni backend fourni dans le ZIP.

Les chemins de l’archive ne servent jamais de chemins d’écriture : les fichiers temporaires portent des noms générés, puis leurs contenus sont publiés atomiquement en SQLite. Traversées de chemins, liens symboliques, fichiers spéciaux, chemins dupliqués, ZIP chiffrés et contrôles CRC invalides sont refusés. Une erreur ne publie pas de mini-app ; les fichiers temporaires sont supprimés. À l’expiration ou à la suppression, les fichiers du site sont purgés de la base active, avec les mêmes limites concernant les sauvegardes que pour les autres mini-apps.

## Plafonds pour la VM

| Ressource | Limite globale ou par site |
| --- | --- |
| ZIP reçu | 20 Mio |
| Taille décompressée déclarée et réelle | 50 Mio par archive |
| Entrées, dossiers compris | 500 par archive |
| Un fichier | 10 Mio ; HTML et CSS : 1 Mio |
| Rapport décompressé/compressé | 200 maximum par entrée |
| Import/décompression | Un seul pour toute la VM ; délai de 15 s |
| Stockage logique des fichiers ZIP | 128 Mio pour tous les salons réunis |
| Apps non expirées, tous types confondus | 8 par salon ; 32 pour la VM |
| Sessions d’aperçu | 128 maximum ; 30 minutes chacune |
| Réponses HTTP de test via le proxy | 8 simultanées ; refus temporaire au-delà |
| Stockage physique | Quota global existant, temporaires, base et journaux SQLite compris ; admission avec marge pour l’écriture |
| Processus et ports | Un listener HTTP partagé, lancé à la demande dans le backend existant, sur `127.0.0.1` et port éphémère |

Le proxy du backend expose l’aperçu sous `/_mini-sites/…` à travers l’URL habituelle du chat. Aucun port supplémentaire n’est à publier. Le proxy de développement Vite inclut aussi ce chemin. Le même plafond Docker de CPU et de mémoire s’applique à l’import et au serveur.

## Mise à jour et validation

Ce patch est basé sur **24c63eb**, la version livrée dans `chatroom-mini-apps.patch`, à appliquer d’abord. La migration SQLite est additive et automatique.

```sh
cd /root/chat
git am /chemin/vers/chatroom-sites-zip.patch
docker compose build chat
docker compose up -d --no-deps --force-recreate chat
```

Vérifications effectuées : compilation frontend/backend ; suite serveur ; import réel et requêtes HTTP via le proxy et directement au listener privé ; fermeture et réouverture de celui-ci ; protection entre salons ; révocation ; purge ; archives malformées ; plafonds ; verrou d’import global. Des interactions React sont aussi contrôlées sous jsdom.

Les scénarios Playwright à 360 et 1 440 px vérifient l’import, l’exécution des modules, les styles, un bouton JavaScript, l’impossibilité de lire `localStorage`/le document du chat et l’arrêt. **Ils restent à exécuter sur une machine disposant de Chromium fonctionnel** : le binaire n’est pas disponible derrière le lanceur installé dans cet environnement.

```sh
npm run build
npm test
npx playwright test tests/e2e/mini-apps.spec.ts
```

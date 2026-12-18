# CHAT-CALL-004 — Retrouver un enregistrement après la fin de l’appel

## Quand le fichier manque

Le navigateur de la personne qui a lancé **REC** envoie des morceaux audio indépendants, généralement toutes les minutes. À l’arrêt, il envoie la fin puis demande au serveur d’assembler et de publier le fichier. Si cette dernière étape échoue, des morceaux peuvent déjà être présents dans le salon sans fichier visible. La fermeture de la session d’un autre participant ne supprime pas les morceaux reçus.

1. Garder l’onglet ayant lancé REC ouvert, sans le recharger. Si l’appel est terminé, rouvrir le panneau avec l’icône téléphone et utiliser **Réessayer l’envoi de l’enregistrement** si proposé. Attendre la confirmation avant de quitter. Une réponse perdue peut correspondre à un fichier déjà publié.
2. Vérifier les fichiers du salon en cherchant `appel-`. Le format dépend du navigateur, par exemple WebM, M4A ou Ogg.
3. Avec la nouvelle interface, ouvrir **Téléphone → Enregistrements récents → Actualiser** après la fin de l’appel. Le panneau affiche les prises accessibles parmi les 20 plus récentes du salon, filtrées par réunion si le panneau a été ouvert depuis l’agenda. Les personnes autorisées voient l’auteur de la prise et peuvent télécharger le fichier final. Seul l’auteur peut **Récupérer une copie** des morceaux en attente, même depuis un nouvel onglet. Cette copie privée laisse possible l’envoi de la suite.

## Secours administrateur sur la VM

Le script fonctionne sur la version qui dispose déjà de l’enregistrement segmenté. Il utilise Node, SQLite et FFmpeg dans le conteneur `chat` en cours d’exécution. Aucune installation ni relance du service n’est nécessaire. Depuis un compte autorisé à administrer les enregistrements, dans le dossier du projet Compose, lancer le diagnostic.

```bash
cd ~/chat &&
git fetch origin fix/recuperation-enregistrements &&
git show FETCH_HEAD:deploy/secours-appel.sh > ~/secours-appel.sh &&
bash ~/secours-appel.sh
```

Après fusion dans `master`, remplacer le nom de la branche par `master`. Si le code est déjà installé, on peut aussi utiliser `bash deploy/secours-appel.sh` directement.

Le diagnostic affiche les appels commencés dans les 48 dernières heures, en heure de Paris, sans nom des personnes ni titre des réunions. Identifier le salon, l’appel et l’heure de démarrage de REC. Exécuter la commande proposée sous la bonne prise, toujours depuis le dossier Compose. Si on connaît les deux numéros et qu’il n’y a qu’une prise, `bash ~/secours-appel.sh NUMERO_SALON NUMERO_APPEL` suffit, même après 48 heures.

| Résultat | Interprétation et suite |
| --- | --- |
| Fichier disponible | Le fichier est déjà assemblé. Chercher dans les fichiers du salon ou exporter une copie privée. |
| Tous les segments référencés sont présents | Exporter puis comparer la durée décodée et la fin audible à la période enregistrée. |
| Aucun segment ou aucune prise | Vérifier le salon, l’appel et le navigateur de la personne qui a lancé REC. |
| Taille, empreinte ou ordre incorrect | Conserver les sources, relever le rang indiqué et vérifier les sauvegardes. |

L’export vérifie l’ordre, la taille et les empreintes SHA-256 des morceaux. Il lit le fichier final en priorité s’il existe. La sortie audio est un WebM, réassemblé sans réencodage pour du WebM ou converti en Opus pour les autres formats. Le script décode le résultat pour mesurer la durée audio, puis indique le chemin privé sous `$HOME` sur la VM. Chaque exécution crée un répertoire distinct. Conserver cette copie dans un emplacement protégé selon les règles de l’équipe.

Le diagnostic et l’export ne modifient ni les enregistrements ni les messages. Ils ne publient rien et ne déclenchent aucune transcription. La dernière heure de dépôt est une heure de réception. Un enregistrement lancé après le début de l’appel, un envoi retardé ou un onglet fermé peuvent expliquer des durées différentes. Les morceaux jamais transmis ne sont pas récupérables depuis le serveur. Si d’autres morceaux arrivent, refaire l’export.

## Déployer le panneau après fusion

Sauvegarder la copie nécessaire avant la mise à jour. Attendre la fin des appels, des envois et des traitements en cours. Vérifier que le volume de données et `.env` sont sauvegardés. Le service `chat` redémarre.

```bash
(
  set -eu
  cd ~/chat
  test -z "$(git status --porcelain)"
  git switch master
  git pull --ff-only origin master
  test -f web/src/components/RecentRecordings.tsx
  docker compose up -d --no-deps --build chat
  docker compose ps chat
)
```

Recharger le navigateur après le déploiement. Aucun changement de schéma ni de quota n’est nécessaire.

## Recette

- Lancer REC avec un compte invité. Terminer l’appel depuis un autre compte. Interrompre la première requête de clôture et vérifier la publication d’un seul fichier après nouvelle tentative.
- En cas d’échec persistant, vérifier l’avertissement de fermeture, puis la récupération depuis une nouvelle session. Un autre invité doit voir le statut sans pouvoir télécharger les morceaux. Un compte exclu de la réunion ne doit rien voir.
- Télécharger une copie, envoyer un dernier segment puis finaliser normalement. Vérifier la durée, l’absence de publication intermédiaire et la suppression du seul fichier temporaire.
- Exécuter `npm run build`, `npm test` et `npx playwright test -c playwright.calls.config.ts recording-recovery.spec.ts meeting-report.spec.ts --project=chromium --project=firefox`. Les scénarios de reprise utilisent un WebM synthétique. Le test du script simule le transport Compose et exécute SQLite et FFmpeg.

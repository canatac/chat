# CHAT-CALL-008 — Enregistrement serveur et pistes individuelles

## Démarrer à deux, terminer depuis un autre poste

1. Chaque participant ouvre la version à jour en HTTPS et rejoint l’appel. Prévenez les participants avant de cliquer sur **REC**.
2. Vérifiez **REC serveur · 2/2 micros**. Le compteur indique les flux reçus, même si le micro est volontairement coupé. Si une piste manque, vérifiez le nom affiché, la connexion et les permissions du navigateur concerné. Le bouton **Activer ma piste** permet de reprendre une capture suspendue.
3. La personne qui a lancé REC peut **quitter l’appel** ou fermer son ordinateur. Les autres continuent. **Terminer l’appel** arrête la réunion pour tout le monde.
4. Tout participant encore présent peut cliquer sur **Arrêter l’enregistrement**. Le dernier départ déclenche aussi l’assemblage. Suivez-le dans la cloche. Un seul WebM est publié par prise. Avec le service vocal configuré, le TXT suit. Le compte rendu automatique demande un modèle configuré, l’assistant activé et le contrôle MaelGard habituel.

Le volet **Direct** associe chaque passage au compte qui fournit le micro. L’étiquette `[Micro · Anne]` reste dans le TXT. Un micro partagé, un haut-parleur repris par un micro voisin ou une erreur du service vocal peuvent brouiller l’attribution. Les prises de parole simultanées sont ordonnées par première activité dans chaque fenêtre. Plusieurs interventions sur un même micro peuvent être regroupées. Le brouillon conserve les actions à confirmer jusqu’à un engagement écrit explicite à `@assistant` ou une validation dans le volet. Relisez le rapport final avant d’en diffuser les décisions.

## Installation sur la VM

La PR nº 54 est fusionnée dans `master`. Pour consulter ce guide sur la VM sans changer de branche ni redémarrer l’application, utilisez la commande suivante.

```bash
cd "$HOME/chat" && git fetch origin && git show origin/master:docs/tickets/CHAT-CALL-008.md
```

### Mettre à jour le service chat

Attendez la fin des appels et des transferts et assurez-vous d’avoir une sauvegarde récente du volume de données et de `.env`. La commande s’arrête si le dépôt contient des changements locaux.

```bash
(
  set -eu
  cd "$HOME/chat"
  if [ -n "$(git status --porcelain)" ]
  then
    git status --short
    exit 1
  fi
  git fetch origin
  git switch master
  git pull --ff-only origin master
  git log -1 --oneline
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose exec -T chat test -s /app/web/dist/recording-microphone.js
  docker compose logs --tail=50 chat
)
```

Le mode serveur est activé par défaut pour les clients à jour. Aucun ajout à `.env` n’est nécessaire si vous utilisez déjà la transcription. Demandez à **tous les participants** de recharger la page. Pour un appel à deux, vérifiez que la pastille affiche **REC serveur · 2/2 micros**. Les nouvelles tables SQLite sont créées à l’ouverture du salon. FFmpeg est déjà dans l’image du chat. Le proxy doit continuer à transmettre le WebSocket `/ws`. Aucun port ni service supplémentaire à déployer.

Pour revenir temporairement à la capture d’origine, définissez `CALL_RECORDING_MODE=browser` dans `.env` hors appel, exécutez `docker compose up -d --no-deps --force-recreate chat` puis rechargez les clients. Dans ce mode, l’onglet qui lance REC doit rester ouvert jusqu’au dépôt. Les anciens clients qui démarrent une prise sans préciser le mode utilisent eux aussi le protocole historique.

## Capacité et données

| Réglage facultatif | Défaut | Portée |
| --- | ---: | --- |
| `CALL_RECORDING_MODE` | `server` | Mode demandé par les clients à jour. `browser` force le mode historique |
| `CALL_RECORDING_MICS` | 8 | 1 à 16 micros par prise. Au-delà, démarrage refusé ou nouvelle piste signalée comme manquante |
| `CALL_SEGMENT_SECONDS` | 8 | 5 à 60 secondes entre deux écritures, hors fin ou renouvellement des participants |
| `RECORDING_MAX_MB` | 1 024 Mio | Mix temporaire et pistes privées d’une prise |
| `FILE_STORAGE_MAX_MB` | 2 048 Mio | Volume global partagé par tous les salons |
| `FILE_STORAGE_MIN_FREE_MB` | 512 Mio | Espace libre à préserver |

- La conversation reste en WebRTC pair-à-pair. Pendant REC, chaque client envoie uniquement son micro par WebSocket authentifié. Le serveur reçoit une trame PCM mono 16 kHz de 200 ms à la fois, soit environ 256 kbit/s supplémentaires par poste. L’identité provient de la session et de la présence dans l’appel. Une seule source par compte est acceptée. Caméra, écran et son système sont exclus.
- Comptez jusqu’à **110 Mio par heure et par micro actif**, plus 110 Mio par heure pour le mix temporaire. Le WebM final prend environ 22 Mio par heure. Les morceaux du mix sont supprimés après assemblage. Les extraits individuels utiles restent dans le volume privé pour les retranscriptions et disparaissent à la suppression du WebM dans l’application. Supprimer le seul TXT efface le cache de texte associé. Les autres documents publiés ont leur propre cycle de vie.
- Un segment de huit secondes représente jusqu’à 450 demandes STT par heure **par micro actif**. Les plages quasi silencieuses sont écartées avant l’envoi. Un bruit de fond continu peut suffire à déclencher des requêtes. Le service reçoit des fichiers WAV aux noms génériques. Les noms sont ajoutés localement. Un seul traitement FFmpeg ou vocal s’exécute à la fois sur la VM. Si le service prend du retard, les pistes attendent sur disque. Un échec conserve les textes réussis pour la reprise. La retranscription forcée relit toutes les pistes.
- Le serveur laisse six secondes pour reprendre une connexion perdue. Un micro absent ou interrompu peut laisser un blanc. Vingt secondes sans aucun flux arrêtent la prise. Si le quota est atteint, la capture s’arrête et le serveur tente de publier les fenêtres déjà sauvegardées avec un avertissement. En cas d’échec d’assemblage, la cloche signale l’erreur et les morceaux restent disponibles pour une nouvelle tentative au prochain démarrage.
- À l’arrêt normal du conteneur, le serveur tente de sauvegarder la dernière fenêtre. Après une coupure brutale, la fenêtre en mémoire et les trames en transit peuvent manquer. Au premier accès au salon après redémarrage, une prise serveur non assemblée avec des segments sur disque est reprise et signalée comme partielle. L’appel lui-même doit être relancé.

## Recette

```bash
npm ci
npm run build
npm test
npx playwright test -c playwright.calls.config.ts server-recording.spec.ts
```

Le test navigateur utilise deux tonalités, le vrai pipeline audio et des services de transcription et de génération simulés. Il vérifie les étiquettes, la fermeture du premier navigateur, la coupure et la reprise du second micro, le WebM décodé et les sources de la demande de rapport. Sur deux postes réels, prononcez chacun une phrase distincte, puis une dernière phrase après le départ de l’initiateur. Vérifiez les trois passages dans le WebM et le TXT, et l’absence d’attribution automatique pour une simple question.

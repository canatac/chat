# Appels et transcription des WebM

Cette mise à jour s’applique au dépôt `canatac/chat`. Elle part de `master` après la fusion de la PR 45, révision `e57dc84`. Les références de suivi locales sont CHAT-MEDIA-001, CHAT-STT-003 et CHAT-STT-004.

## Installation sur la VM

Copiez `chatroom-retranscription-webm.zip` dans votre dossier personnel, à côté du dépôt `~/chat`. Vérifiez que vous avez une sauvegarde récente du volume de données et de `.env`. Utilisez le même compte et le même projet Compose que pour l’installation actuelle. Le script importe les commits Git dans une branche dédiée et vérifie que les modifications locales sont protégées.

### Préparer et publier la branche

```bash
(
  set -eu
  cd "$HOME/chat"
  git status --short
  test -z "$(git status --porcelain)"
  git switch master
  git pull --ff-only origin master
  nom=chatroom-retranscription-webm
  dossier=$(mktemp -d "$HOME/maj-webm.XXXXXXXX")
  unzip -q "$HOME/$nom.zip" -d "$dossier"
  bash "$dossier/$nom/deploy/install-chatroom-updates.sh" .
  git log -1 --oneline
  branche=$(git branch --show-current)
  case "$branche" in
    update/fix/webm-retranscription-*) git push -u origin "$branche" ;;
    master) echo "Mise à jour déjà présente sur master" ;;
    *) echo "Vérifier la branche avant publication" >&2; exit 1 ;;
  esac
)
```

Si le dépôt contient des modifications, le bloc s’arrête avant le changement de branche. Conservez votre travail avant de reprendre. En cas de conflit, le script laisse le dépôt intact. Si la branche a été publiée, ouvrez la pull request sur GitHub vers `master`, vérifiez les changements et fusionnez-la.

### Déployer après fusion

Attendez la fin des appels, des transferts et des transcriptions. Le traitement d’une transcription en cours est interrompu si le processus serveur redémarre.

```bash
(
  set -eu
  cd "$HOME/chat"
  git switch master
  git pull --ff-only origin master
  test -f server/src/llm/audio-chunks.ts
  test -f web/src/components/TranscriptionProgress.tsx
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose logs --tail=80 chat
)
```

Rechargez la page de la chatroom. Le service `chat` utilise les volumes et la configuration en place. Les anciens WebM bloqués par l’extraction documentaire reçoivent leur statut audio à l’ouverture du salon. Le déploiement ne relance aucune transcription historique. Aucun changement de Tika ni nouvelle clé API ne sont nécessaires si la transcription fonctionnait déjà.

## Retraiter une réunion

1. Dans le chat, le menu d’un enregistrement de l’espace documentaire ou les documents d’une réunion, sélectionnez **Retranscrire depuis l’audio**. Il est inutile de redéposer le fichier.
2. Confirmez l’envoi de l’audio au service STT configuré. Le prestataire peut facturer cette nouvelle lecture. Le TXT précédent reste disponible. Une erreur laisse la dernière version utilisable intacte.
3. Suivez le nombre de parties traitées et la durée. L’interface récupère le traitement actif après réouverture des documents ou rechargement du navigateur. Les requêtes simultanées rejoignent la même lecture. Si les parties du direct sont encore en cours d’assemblage, attendez la fin avant de demander une relecture.
4. Le lecteur ouvre le nouveau TXT identifié par son numéro de fichier. Recherchez un mot ou utilisez **Fin du texte**. Depuis l’enregistrement, **Générer le compte rendu** prend la dernière transcription liée. Depuis un ancien TXT, la demande porte sur cette version précise.

![Exemple de progression dans Firefox, sur un fichier de test](images/progression-transcription.png)

**Transcrire** ouvre la dernière version si elle existe. Après un échec du direct, cette action peut reprendre les parties manquantes encore disponibles. Si le TXT a été supprimé, l’application relit le média au lieu de reconstituer une ancienne transcription complète à partir des fragments. La suppression d’un TXT lié efface les textes intermédiaires de cette prise. Les autres fichiers, les comptes rendus et les messages déjà publiés restent disponibles.

Le pourcentage suit les réponses reçues, pondérées par durée quand elle est connue. La barre reste animée pendant la préparation ou quand le fournisseur ne fournit aucune étape intermédiaire. La valeur de 100 % signifie que le traitement est terminé et le fichier enregistré. Des erreurs de reconnaissance restent possibles. L’application signale une réponse explicitement tronquée ou une durée renvoyée trop courte de plus de deux secondes. Un service qui renvoie du texte seul ne permet pas de vérifier chaque mot.

Si l’heure de fin de l’appel et la durée traitée sont connues, un écart d’au moins 30 secondes entre la fin estimée de la prise et la fin de l’appel est signalé à la relecture. Cet écart peut correspondre à un arrêt volontaire. Vérifiez les autres prises de la réunion. Une phrase qui continue au-delà de la fin physique de l’audio nécessite une autre source.

## Limites par défaut

| Paramètre | Valeur | Portée |
| --- | ---: | --- |
| `MAX_AUDIO_UPLOAD_MB` | 128 Mio | Envoi dans le salon ou les documents, borné par `RECORDING_MAX_MB`. Une piste audio lisible est exigée au-delà du plafond documentaire. |
| `MAX_UPLOAD_MB` | 10 Mio | Documents destinés à l’extraction et à l’OCR. |
| `RECORDING_MAX_MB` | 1 024 Mio | Prise audio créée pendant un appel. |
| `STT_MAX_FILE_MB` | 24 Mio | Limite par requête de transcription, avec plafond de 64 Mio. |
| `STT_CHUNK_MINUTES` | 10 min | Fenêtre de relecture, plafonnée à dix minutes pour la mémoire, ajustée au plafond par requête. |
| `FILE_STORAGE_MAX_MB` | 2 048 Mio | Quota de fichiers partagé entre les salons. |
| `FILE_STORAGE_MIN_FREE_MB` | 512 Mio | Espace libre à conserver. |

Les valeurs existantes de `.env` sont conservées. Pour un fournisseur qui coupe des réponses longues, vous pouvez définir `STT_CHUNK_MINUTES=5` puis redémarrer `chat` hors appel. Pour un refus HTTP 413 avant réception par l’app, vérifiez aussi la limite du proxy éventuel. Le découpage utilise une fenêtre PCM mono 16 kHz de moins de 20 Mio et un fichier Opus temporaire. La VM traite une tâche multimédia à la fois.

## Contrôles de recette

- Déposer un WebM audio supérieur à 10 Mio, puis vérifier que le fichier est classé comme média. Un faux WebM de même taille doit être refusé.
- Vérifier l’ouverture de la version existante sans requête STT et la relecture complète avec une version distincte.
- Fermer puis rouvrir l’espace documentaire en cours de traitement. Vérifier les compteurs, puis lire la dernière ligne et rechercher un mot connu.
- Sur une prise de test, supprimer les TXT liés. Vérifier que la demande suivante relit le média.
- Sur le poste de développement équipé de Node, FFmpeg et des navigateurs Playwright, exécuter les contrôles ci-dessous.

```bash
npm ci
npm run build
npm test
npx playwright test tests/e2e/meeting-report.spec.ts -c playwright.calls.config.ts --project=firefox --project=chromium
```

## Retour arrière

Depuis le dépôt, utilisez la révision précédemment déployée et reconstruisez uniquement `chat`. L’exemple reprend `e57dc84`. Vérifiez le numéro de votre version précédente dans `git reflog` si elle diffère.

```bash
(
  set -eu
  cd "$HOME/chat"
  test -z "$(git status --porcelain)"
  git switch --detach e57dc84
  docker compose up -d --no-deps --build chat
  docker compose ps chat
)
```

Les anciens clients ne connaissent pas l’étiquette `media`. Un retour à l’ancien code ne restaure pas le texte de fragments effacé lors d’une suppression volontaire. Conservez le volume de données et les enregistrements.

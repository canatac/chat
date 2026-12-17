# Appels, transcription et comptes rendus

Cette livraison concerne le dépôt canatac/chat. Elle part de la révision 2dc15d5 de master, après la fusion de la réinitialisation de mot de passe. Les références locales de suivi sont CHAT-CALL-003, CHAT-STT-002 et CHAT-CR-001.

## Installer la mise à jour

Copiez `chatroom-correctifs-appels.zip` dans le dossier personnel de la VM, à côté du dépôt `~/chat`. Attendez la fin des appels et des transferts avant de reconstruire le service. Conservez une sauvegarde récente du volume de données et de `.env`. La migration SQLite ajoute une relation facultative vers le fichier source et son index au démarrage. Aucun nouveau paramètre n’est requis.

Exécutez ce bloc sur la VM avec le compte qui gère le dépôt.

```bash
(
  set -eu
  cd "$HOME/chat"
  git status --short
  test -z "$(git status --porcelain)"
  git switch master
  git pull --ff-only origin master
  dossier=$(mktemp -d "$HOME/maj-appels.XXXXXXXX")
  unzip -q "$HOME/chatroom-correctifs-appels.zip" -d "$dossier"
  bash "$dossier/chatroom-correctifs-appels/deploy/install-chatroom-updates.sh" .
  git log -1 --oneline
  git status -sb
)
```

Le script importe les commits et prépare une branche `update/…`. Il vérifie la fusion dans une copie temporaire si le dépôt a avancé. Si le premier contrôle affiche des changements, conservez vos modifications avant de reprendre. En cas d’opération Git en cours, terminez-la d’abord. Si la mise à jour est déjà présente, passez directement au déploiement.

Sur la branche créée, publiez les commits avec cette commande.

```bash
cd "$HOME/chat"
git push -u origin "$(git branch --show-current)"
```

Ouvrez une pull request vers `master` dans [GitHub](https://github.com/canatac/chat/pulls). Après revue et fusion, déployez la version fusionnée.

```bash
(
  set -eu
  cd "$HOME/chat"
  git switch master
  git pull --ff-only origin master
  docker compose config --quiet
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose logs --tail=80 chat
)
```

Ce bloc suppose une installation déjà opérationnelle. Il ne recrée que le service `chat`. Conservez les volumes. Faites recharger la page à tous les participants avant le prochain appel pour qu’ils utilisent la nouvelle version du client.

Pour une recette sur une VM de test, vous pouvez également lancer les quatre lignes `docker compose` depuis la branche préparée avant la fusion. Pour revenir aux sources précédentes avant fusion, repassez sur `master` et reconstruisez le service. Après fusion, utilisez une branche de réversion des commits concernés, sans réécrire l’historique. La colonne ajoutée peut rester en base.

## Partage d’écran

- Le premier partage reçu occupe la zone principale. Le nom de la personne est affiché. Si une deuxième personne partage, choisissez son écran dans la barre au-dessus de la vidéo ou ouvrez la mosaïque.
- Votre propre partage démarre avec l’aperçu masqué. Cela évite de répéter la fenêtre de chat si vous avez sélectionné tout le bureau. **Afficher mon aperçu** permet de le contrôler. Partager une fenêtre distincte reste préférable si vous souhaitez garder l’aperçu ouvert.
- Les commandes de zoom et de plein écran restent disponibles. La caméra et le partage sont deux pistes distinctes. L’arrêt depuis le navigateur ou depuis l’application doit retirer uniquement le partage concerné.

## Récupérer un compte rendu coupé

1. Dans **Agenda**, ouvrez la réunion, puis **Documents de l’appel**. Sous la transcription correspondante, choisissez **Régénérer le compte rendu**. La nouvelle version s’ouvre et le fichier précédent reste disponible.
2. Pour une prise sans événement d’agenda, cliquez sur **Générer le compte rendu** sous l’audio dans le salon. Une transcription déjà liée est réutilisée. Si des morceaux ont échoué et sont encore conservés, **Transcrire** reprend les morceaux manquants.
3. Vous pouvez aussi envoyer `@assistant fais le compte rendu de la dernière réunion` ou `@assistant transcris le dernier appel`. Pour cibler un autre appel, indiquez [le jour, l’heure ou le numéro dans le chat](chatroom-cr-par-date.md). En présence de plusieurs prises, sélectionnez celle qui vous intéresse. Une demande sans cible ne remonte pas silencieusement à une réunion plus ancienne.
4. Si l’audio téléchargé ne contient pas la voix d’une personne, une nouvelle transcription ne peut pas la restituer. Vérifiez le son de l’appel et le relais TURN avant une nouvelle prise.

Les anciens fichiers ne sont pas retraités automatiquement. La régénération peut entraîner de nouveaux frais de modèle.

## Limites et contrôle

- La prise reste soumise aux plafonds de stockage existants. Chaque extrait audio est envoyé au service de transcription configuré. Le traitement multimédia reste séquentiel. Les réponses STT en JSON et en texte brut sont distinguées. Aucune synthèse automatique n’est publiée tant qu’un segment reste en échec.
- L’analyse documentaire conserve la limite de 200 000 caractères. Au-delà, l’application signale le dépassement. La protection contre les transcriptions de moins de 100 caractères reste active.
- Le serveur traite le texte long par parties de 24 000 caractères au maximum, puis rédige le compte rendu à partir de notes chronologiques. La date, les décisions et les actions demandent toujours une relecture. Le contexte écrit reste limité aux 100 derniers messages de l’appel et aux 24 000 derniers caractères.
- Chaque demande de notes, de rédaction ou de suite passe par LinGuard. Chaque réponse consomme le budget du modèle et est comptabilisée. La limite `LLM_MAX_TOKENS` continue à s’appliquer à chaque réponse. Quand le fournisseur signale une coupure, le serveur tente trois suites au maximum par étape. En cas de coupure persistante, de refus ou d’absence de progression, aucun fichier partiel n’est publié. Une omission non signalée par le modèle reste possible.

## Recette après déploiement

Ouvrez un appel sur deux machines. Faites partager une fenêtre Firefox avant l’arrivée du second participant, activez la caméra, arrêtez le partage via le navigateur puis relancez-le. Vérifiez la lisibilité du contenu et la disparition de l’ancienne vue. Testez le changement de présentateur, le zoom et la mosaïque avec un troisième participant.

Enregistrez au moins deux minutes. Faites prononcer un repère distinct par chaque personne au début, au milieu et à la fin, puis arrêtez l’enregistrement. Écoutez le fichier téléchargé et comparez la dernière décision dans l’audio, la transcription et le compte rendu. Vérifiez la régénération depuis l’agenda. Pour une validation réseau complète, refaites l’essai sur deux réseaux distincts.

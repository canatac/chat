# Compte rendu par date dans la conversation

## Demander un compte rendu

Dans le salon de l’appel, écrivez par exemple **@assistant Fais le compte-rendu du call d’hier 16/12/2026, rien d’autre**. L’assistant cherche la transcription dans ce salon. Le résultat apparaît dans le fil de discussion et le fichier Markdown reste téléchargeable.

| Message | Sélection |
| --- | --- |
| `@assistant Compte-rendu du jour #14` | Appel n° 14 s’il a commencé aujourd’hui dans le fuseau du salon |
| `@assistant CR appel #14` | Même appel, quel que soit le jour de la demande |
| `@assistant CR du call d’hier` | Jour précédent à la date du message |
| `@assistant CR du 16 décembre 2026` | Jour indiqué |
| `@assistant CR du call du 16/12/2026 à 14h30` | Heure de début à la minute près |
| `@assistant CR du 16/12/2026 à 14h` | Appels commencés entre 14 h et 14 h 59 |
| `@assistant CR appel #13` | Numéro d’appel proposé par l’assistant |
| `@assistant CR appel #13 prise #27` | Une prise précise lorsque plusieurs enregistrements existent |
| `@assistant transcris appel #13` | Demande explicite de transcription si seul l’audio existe |

Les numéros du tableau sont des exemples. Utilisez ceux que le chat vous propose. Pour une date sans année, l’application retient la dernière occurrence calendaire passée ou celle du jour. Une date explicite est prioritaire sur « hier » si le message est rejoué plus tard. Le jour est calculé d’après le début réel de l’appel dans `AGENDA_TIME_ZONE`, avec `Europe/Paris` par défaut. La date de création du TXT peut être postérieure de plusieurs jours.

## Cas particuliers

- Une pièce jointe explicitement sélectionnée est prioritaire. Sans cible, « dernier appel » conserve son comportement habituel, y compris la possibilité de transcrire un enregistrement.
- Pour un compte rendu daté, les appels terminés avec une transcription ou une transcription en cours sont prioritaires. Si plusieurs correspondent, choisissez dans le chat avec l’heure ou le numéro. Pour plusieurs prises distinctes, l’assistant demande laquelle traiter.
- La dernière version liée à la prise est utilisée. Une retranscription active est attendue. Une demande datée ou par numéro sans transcription indique comment la lancer. Le fournisseur STT peut facturer cette opération.
- La recherche porte sur les enregistrements et les transcriptions rattachés à l’appel dans la base du salon. Un TXT importé indépendamment peut être joint explicitement. Un fichier portant un nom semblable ne suffit pas à prouver ce rattachement.
- Le texte est soumis aux contrôles LinGuard et au traitement existant des réunions longues. La génération du compte rendu utilise le modèle configuré. Elle ne reconstitue pas les passages absents de la transcription.
- Pour un appel planifié, les droits de la réunion sont vérifiés avant la sélection, la restitution du texte et le téléchargement. Le message référence le rapport, ce qui évite de recopier le texte dans l’historique transmis au modèle. Supprimer le rapport retire aussi son contenu des prochains chargements de la conversation.

## Après réimportation d’une copie de secours

Quand la transcription existe déjà, envoyez directement `@assistant CR appel #14` en remplaçant 14 par le numéro de l’appel. Gardez le WebM, le TXT et les segments du serveur. La recherche fonctionne aussi pour les fichiers importés avant la mise à jour. Si le jour indiqué ne correspond pas au numéro, l’assistant vous propose de refaire la demande avec le numéro seul.

En l’absence de document déjà rattaché, le serveur recherche la copie de secours transcrite et vérifie sa piste audio avec les segments du salon. La vérification est locale. La génération du compte rendu utilise la dernière transcription et le modèle de langage configuré. Elle ne relance pas le service de transcription.

Si la copie ne peut pas être vérifiée, ouvrez **Espace documentaire**, puis le menu du TXT et **Demander le CR dans le chat**. Vérifiez le fichier et les destinataires avant de cliquer sur **Envoyer**. Ce choix partage la transcription et le rapport avec les membres du salon. Il ne crée aucun lien avec l’appel. [Détails et recette de CHAT-CALL-006](tickets/CHAT-CALL-006.md).

## Lire un compte rendu existant

Le chat et le lecteur **Lire le compte rendu** affichent les titres, le gras, les listes et les tableaux, même si le modèle a placé le rapport complet dans un bloc de code Markdown. Les extraits de code internes et le fichier téléchargeable restent intacts. Après la mise à jour, rechargez la page pour relire les anciens rapports. Aucune nouvelle demande à l’assistant ni retranscription ne sont nécessaires.

## Déployer depuis GitHub

Les correctifs sont préparés sur une branche dédiée de [canatac/chat](https://github.com/canatac/chat). Vérifiez la [pull request](https://github.com/canatac/chat/pulls) et les tests avant de fusionner la branche dans `master`. Sur la VM, utilisez le dépôt `~/chat` et le compte Git et Docker Compose habituels. Conservez une sauvegarde récente du volume de données et de `.env`.

### Après fusion

Attendez la fin des appels, des envois et des traitements STT ou IA. Le service `chat` redémarre.

```bash
(
  set -eu
  cd "$HOME/chat"
  test -z "$(git status --porcelain)"
  git rev-parse --short HEAD
  git switch master
  git pull --ff-only origin master
  test -f server/src/recordings/recovered-copy.ts
  grep -q 'Demander le CR dans le chat' web/src/components/DocDrawer.tsx
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose logs --tail=80 chat
)
```

Vérifiez un rapport existant dans la conversation et dans le lecteur. Pour un nouvel essai, indiquez une date à laquelle le salon dispose d’une transcription. Le déploiement conserve les volumes et la configuration en place.

## Vérification en développement

Avec Node.js, FFmpeg et les navigateurs Playwright installés, exécutez les commandes suivantes depuis le dépôt.

```bash
npm ci
npm run build
npm test
npx playwright test tests/e2e/meeting-report.spec.ts -c playwright.calls.config.ts --project=firefox --project=chromium
```

Le test de la demande datée utilise deux comptes, des données fictives et un fournisseur simulé. Il vérifie la sélection de la nouvelle transcription en présence d’un appel plus récent, la date transmise au modèle, le rendu Markdown dans le fil et le lecteur, la dernière ligne d’un rapport de plus de 4 000 caractères, les droits après rechargement et l’absence de requête audio.

## Retour arrière

Si la version précédemment déployée était `fe16ff4`, vous pouvez revenir temporairement à cette révision. Sinon, remplacez-la par la révision affichée avant le changement de branche.

```bash
(
  set -eu
  cd "$HOME/chat"
  test -z "$(git status --porcelain)"
  git switch --detach fe16ff4
  docker compose up -d --no-deps --build chat
  docker compose ps chat
)
```

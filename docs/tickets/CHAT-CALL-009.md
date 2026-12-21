# CHAT-CALL-009 — Suivre les flux et le coût de transcription

Dès **REC**, les participants voient **Suivi STT** sous le titre de l’appel. Le bandeau reste visible quand le volet **Direct** est fermé. Ouvrez-le pour voir, par micro, le nombre d’envois, le volume audio, les requêtes en cours ou en échec, la durée transcrite et le montant estimé. Le mode historique `browser` présente un seul flux **Audio mixé**.

Le compte rendu automatique et celui demandé à `@assistant` se terminent par **Transcription vocale (STT)**. Le serveur ajoute le bilan de la prise associée à la transcription. La génération du texte et le calcul du prix sont indépendants. Les montants individuels restent dans l’écran d’appel.

## Mettre à jour la VM après fusion dans master

Attendez la fin des appels et des transferts. Vérifiez que vous disposez d’une sauvegarde récente du volume de données et de `.env`. Les commandes suivantes s’arrêtent si le dépôt comporte des changements locaux ou si la mise à jour n’est pas encore dans `master`.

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
  git cat-file -e origin/master:docs/tickets/CHAT-CALL-009.md
  git switch master
  git pull --ff-only origin master
  git log -1 --oneline
  grep -E '^[[:space:]]*(export[[:space:]]+)?STT_COST_PER_AUDIO_MIN=' .env || true
)
```

### Configurer le tarif

Si la transcription fonctionne déjà, conservez vos paramètres STT. Vérifiez la ligne `STT_COST_PER_AUDIO_MIN` dans `~/chat/.env`. Si le tarif actuel est correct, passez à la reconstruction. Sinon, lancez `cd ~/chat && nano .env` et modifiez ou ajoutez **une seule** ligne active. Voici un exemple de calcul à adapter au contrat du fournisseur, en **USD par minute audio**, avec un point décimal.

```dotenv
STT_COST_PER_AUDIO_MIN=0.0032
```

- Si votre fournisseur facture en euros, convertissez le tarif en USD avant de l’inscrire. L’application n’effectue aucune conversion de devises.
- Laisser la ligne absente, vide ou commentée affiche **Tarif non renseigné**. Le suivi des envois et la transcription continuent. La valeur `0` correspond à un coût à la minute explicitement nul.
- Si l’écran indique **Transcription STT non configurée**, vérifiez `STT_PROVIDER`, `STT_MODEL`, `STT_BASE_URL` et la clé requise par votre fournisseur. Consultez le [guide des appels](../../README.md#appels-enregistrement-et-transcription-stt). Pour le rapport automatique, configurez le LLM et laissez **Assistant automatique** activé. Les contrôles MaelGard restent applicables.

### Reconstruire et contrôler

```bash
(
  set -eu
  cd "$HOME/chat"
  test -f server/src/recordings/stt-usage.ts
  docker compose config --quiet
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose exec -T chat node --input-type=module - <<'NODE'
import { loadConfigWithEnvFile } from './server/dist/config.js';
import { sttConfigured } from './server/dist/llm/stt.js';
const { config } = loadConfigWithEnvFile();
console.log('STT configuré', sttConfigured(config));
console.log('Tarif USD/min', config.STT_COST_PER_AUDIO_MIN ?? 'non renseigné');
NODE
)
```

Rechargez les navigateurs de tous les participants. Le serveur crée la table SQLite `recording_stt` à l’ouverture du salon. Il conserve une ligne de compteurs par prise et par micro. Aucun port supplémentaire, aucune autre copie audio et aucun nouveau service ne sont nécessaires. Pour une modification ultérieure du seul tarif, exécutez `docker compose up -d --no-deps --force-recreate chat` hors appel.

## Vérifier avec deux participants

1. Lancez **REC** et vérifiez les deux indicateurs. **REC serveur · 2/2 micros** indique les sources reçues par le serveur. **Suivi STT** indique les fichiers audio que le serveur a tenté de transmettre au service vocal. Une fenêtre silencieuse peut produire zéro envoi. Par défaut, la première fenêtre dure huit secondes.
2. Parlez tous les deux, puis ouvrez **Suivi STT**. Pour cinq secondes transcrites sur chacun des deux micros, le calcul avec le tarif d’exemple donne `(5 + 5) / 60 × 0,0032 = 0,000533 USD` après arrondi. Le serveur additionne les montants avant d’arrondir. Les silences retirés de la piste réduisent sa durée.
3. Coupez un micro pendant une fenêtre entière, puis réactivez-le. Le compteur de cette piste doit rester stable pendant les fenêtres entièrement silencieuses une fois les envois précédents terminés. Les autres micros peuvent continuer.
4. Faites arrêter REC par le second participant. Le dernier extrait peut encore modifier le total. Attendez la fin du traitement, puis comparez **Dernière prise** avec la rubrique **Transcription vocale (STT)** du rapport. Demandez ensuite `@assistant Compte rendu de l’appel #14` en remplaçant `14` par le numéro de l’appel. La réutilisation du TXT ne consomme aucune minute STT supplémentaire.

## Interpréter le montant

Le coût est une **estimation**. Pour un envoi direct, le serveur utilise la durée signalée par le fournisseur ou, à défaut, la durée mesurée localement. Pour un fichier découpé, il utilise la durée audio décodée de chaque partie. Une durée manquante ou un tarif manquant empêche d’afficher un total fiable. La génération par le LLM, les minimums de facturation, les arrondis propres au fournisseur et les éventuels frais pour requêtes échouées sont exclus.

- Le volume additionne les tailles des fichiers soumis à chaque tentative, sans les en-têtes HTTP. Un échec ou un repli vers un autre format de réponse compte comme une tentative. Seules les réponses validées entrent dans le montant.
- Une reprise ciblée réutilise les pistes déjà transcrites. **Retranscrire depuis l’audio** effectue de nouveaux envois qui s’ajoutent au cumul de cette prise. Les montants passés gardent le tarif appliqué à l’époque. Un rapport déjà publié reste inchangé.
- Un nouveau REC repart de zéro. Un rapport demandé plus tard suit le lien entre le TXT et sa prise, même si d’autres enregistrements ont suivi. Les anciens enregistrements sans relevé ne reçoivent aucun coût fictif. Supprimer le WebM depuis l’application supprime les compteurs associés.
- Seuls les participants présents et autorisés peuvent lire `GET /api/calls/:id/stt`. La socket annonce uniquement une mise à jour. Le suivi ne contient ni texte transcrit, ni clé, ni chemin de fichier.

## Recette de développement

```bash
npm ci
npm run build
npm test
npx playwright test -c playwright.calls.config.ts server-recording.spec.ts live-meeting.spec.ts meeting-report.spec.ts --project=chromium --project=firefox
npx playwright test -c playwright.calls.config.ts server-recording.spec.ts --project=webkit
```

Les tests navigateur utilisent des tonalités et des services STT et LLM simulés. Le contrôle sur la VM permet de rapprocher ensuite l’estimation des durées et des règles tarifaires du fournisseur réel.

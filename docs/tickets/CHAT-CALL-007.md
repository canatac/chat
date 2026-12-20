# CHAT-CALL-007 — Réunion en direct

> Les indications ci-dessous sur l’onglet d’origine et l’audio mixé concernent le mode navigateur historique. Pour les clients à jour, voir [Enregistrement serveur et pistes individuelles](CHAT-CALL-008.md).

## Suivre la réunion

Rejoignez l’appel et lancez **REC**. Sur ordinateur, en mode audio, le volet s’ouvre automatiquement. Le bouton **Direct** permet de le fermer et de le rouvrir sans arrêter l’enregistrement. Lors d’un partage ou d’un appel vidéo, le volet prend la place du chat à droite. Sur un petit écran, sélectionnez **Transcription** ou **Compte rendu**.

- Les horodatages indiquent le début approximatif d’un segment, estimé à partir du démarrage de REC et des dépôts successifs. Un envoi en retard décale cette estimation. Un clic sur la source d’une note affiche le passage associé.
- Le texte défile à mesure que le service vocal répond. Le volet présente les 120 derniers segments et les 20 dernières réponses à `@assistant`, avec les passages plus anciens encore cités. Le TXT complet est produit à la fin de chaque prise si toutes les parties ont été traitées.
- Les micros sont mélangés. **Audio mixé** indique que le locuteur est inconnu. Un nom cité oralement ne suffit pas pour affecter une action. Un engagement écrit explicite tel que « @assistant Je prends la vérification du pipeline lundi » peut être reconnu si le modèle le rattache au bon auteur et à une seule action. Vérifiez la source.
- Pour valider une décision, cliquez sur le crayon, modifiez le texte et validez. Pour vous attribuer une tâche, cochez **Je prends cette action**. Sans cette case, la correction laisse la tâche à attribuer. Seul un participant peut modifier une note pendant REC. Une révision IA conserve les lignes validées. Si une autre version a déjà été enregistrée, annulez la saisie et relisez la nouvelle version.
- Une fois REC arrêté, le brouillon passe en lecture seule. La cloche permet de suivre le traitement. Si vous restez en appel, le rapport Markdown de la dernière prise remplace le brouillon dès qu’il est disponible. La transcription complète reste accessible. Après avoir quitté l’appel, retrouvez les documents dans le salon, avec les droits de la réunion. Relisez les attributions avant diffusion.

## Configuration et charge

Les réglages STT, LLM et LinGuard existants sont réutilisés. Deux variables facultatives dans `.env` permettent d’adapter le coût et la latence.

| Variable | Défaut | Bornes | Effet |
| --- | ---: | ---: | --- |
| `CALL_SEGMENT_SECONDS` | 8 | 5 à 60 | Durée cible du segment autonome avec STT |
| `CALL_NOTES_SECONDS` | 40 | 30 à 180 | Délai minimal entre deux analyses du brouillon |

Le délai réel dépend du navigateur, du réseau, de la file média et des fournisseurs. Huit secondes représentent environ 450 segments par heure, hors dernier morceau et reprises. Vérifiez les quotas et l’éventuel minimum facturé par requête. Si la file prend du retard, essayez 15 ou 30 secondes. Une seule tâche audio s’exécute à la fois sur la VM. Chaque analyse du brouillon utilise la version précédente, une fenêtre récente et les passages cités. L’assistant attend de nouvelles données et n’exécute qu’une analyse à la fois par appel. Les interventions automatiques restent espacées d’au moins trois minutes après 600 caractères transcrits.

**Assistant automatique** pilote les analyses et le rapport. Le désactiver laisse la capture et la transcription actives. Sans STT, le navigateur conserve des segments de 60 secondes. Sans modèle de langage, seule la transcription est disponible. Les envois au LLM passent par le contrôle LinGuard. Si le contrôle échoue, le dernier brouillon reste disponible.

Le signal WebSocket `callLiveChanged` ne transporte aucun propos. Les routes `GET` et `PATCH /api/calls/:id/live` vérifient la participation active et les droits de réunion. Pour un appel sur invitation, les questions automatiques sont visibles dans le volet. Les messages rédigés dans le chat du salon restent visibles par le salon.

## Installation sur la VM

Attendez la fin des appels et des transferts. Gardez une sauvegarde récente du volume de données et de `.env`. Pour essayer la branche avant fusion, utilisez le dépôt de la VM.

```bash
(
  set -eu
  cd "$HOME/chat"
  test -z "$(git status --porcelain)"
  git fetch origin
  git switch feat/reunion-en-direct
  git pull --ff-only origin feat/reunion-en-direct
  test -f web/src/components/MeetingLive.tsx
  git log -1 --oneline
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose logs --tail=50 chat
)
```

Après fusion, utilisez `master` dans les deux commandes de changement de branche et de mise à jour. Aucun nouveau service ni changement obligatoire de `.env`. Rechargez la page de chaque navigateur. Pour revenir à la version antérieure, basculez sur la révision précédemment déployée et reconstruisez uniquement `chat`. Conservez les volumes.

## Recette

```bash
npm ci
npm run build
npm test
npx playwright test -c playwright.calls.config.ts live-meeting.spec.ts --project=chromium --project=firefox
```

Le test navigateur utilise deux comptes, des tonalités injectées, le MediaRecorder du navigateur et des fournisseurs STT et IA simulés. Il vérifie la révision d’une date, la protection d’une correction, l’affichage mobile, le partage, l’arrêt par un autre participant et la chaîne audio, transcription, rapport. Pour valider l’audio distant, utilisez aussi deux postes réels. Prononcez un repère distinct chacun, modifiez une date à voix haute, puis vérifiez les deux voix dans le fichier téléchargé et la dernière décision dans le rapport.

**Limite de cette version** — La capture reste dans le navigateur qui lance REC. Un autre participant peut l’arrêter si cet onglet est encore connecté. Gardez-le ouvert jusqu’à la confirmation du dépôt. Un test local d’assemblage de 465 segments WebM/Opus synthétiques de 8 secondes a donné 3 723,016 secondes au décodage pour 3 720 secondes nominales. Les raccords ont un effet mesurable sur la durée. Cet essai ne valide ni une heure de capture réseau ni la précision de la transcription réelle.

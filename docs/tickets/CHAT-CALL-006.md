# CHAT-CALL-006 — Compte rendu d’un WebM de secours

## Demande

Un membre a récupéré une prise dont la clôture a été interrompue. Après import et transcription du WebM dans le salon, il souhaite obtenir le compte rendu directement dans le chat, même si un autre participant a lancé REC et qu’un autre appel a eu lieu entre-temps.

## Utilisation

Après [mise à jour depuis GitHub](../chatroom-cr-par-date.md#après-fusion), envoyer `@assistant Compte-rendu du jour #14` le jour de l’appel ou `@assistant CR appel #14` à tout moment. Remplacer 14 par le numéro de l’appel. Le déploiement ne lance aucun traitement des fichiers existants. La première demande effectue la vérification.

1. L’assistant contrôle le salon, les droits, le jour et le numéro. Une pièce jointe explicite reste prioritaire.
2. En l’absence de prise ou de texte déjà rattaché, il recherche un WebM de secours nommé `appel-<numéro>.webm` ou `appel-<numéro>-copie-<horodatage>.webm` associé à une transcription produite par l’application.
3. Le serveur compare les empreintes SHA-256 des paquets audio en ordre de lecture avec ceux des segments conservés. FFmpeg traite un flux à la fois, sans réencodage ni nouvelle copie audio sur disque.
4. En cas de correspondance, une transaction relie le WebM et ses transcriptions à l’appel. Les droits de la réunion s’appliquent aux documents rattachés. Le journal du fichier conserve le rattachement. L’enregistrement d’origine reste ouvert aux derniers envois.
5. Le compte rendu utilise le dernier texte et les échanges associés à l’appel, avec les contrôles LinGuard habituels. Le résultat apparaît dans le chat. Seule la partie effectivement enregistrée peut être résumée.

Si plusieurs copies sont proposées, préciser la prise indiquée dans le chat. Si la vérification est impossible, utiliser **Demander le CR dans le chat** depuis le menu d’une transcription sans lien. Le brouillon référence le document existant. L’envoi explicite le partage avec le salon et laisse l’appel inchangé.

## Vérification

Depuis la racine du dépôt, avec Node.js, FFmpeg et les navigateurs Playwright installés, exécuter les tests suivants.

```bash
npm run build
npm test
npx playwright test -c playwright.calls.config.ts meeting-report.spec.ts recording-recovery.spec.ts file-notices.spec.ts --project=chromium --project=firefox
```

Les tests couvrent les numéros contradictoires, les dates locales, les copies homonymes, les demandes simultanées et les droits révoqués. La recette navigateur vérifie la réutilisation de la transcription après import, l’absence d’un second appel STT et la sélection manuelle d’un texte sans segments.

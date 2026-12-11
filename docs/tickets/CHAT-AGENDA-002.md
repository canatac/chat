# CHAT-AGENDA-002 — alimenter le calendrier depuis l’historique de la chatroom

Le calendrier ne proposait des ajouts que depuis une notification ouverte individuellement. Les messages déjà présents, notamment les messages humains et les réponses de l’assistante, ne pouvaient pas être repris en lot.

Le parcours **Agenda → Reprendre l’historique** analyse les messages stockés par pages indépendantes des messages affichés dans le chat. Les dates relatives sont ancrées à l’envoi. Chaque proposition conserve son auteur, son horodatage et son message source ; une lecture du contexte ne perd pas la sélection en cours. Les champs peuvent être corrigés avant confirmation par lot, conformément au choix utilisateur.

Les doublons et les appels déjà planifiés sont écartés. Les empreintes des éléments importés restent reconnues après correction et redémarrage. Les annulations, reports et hypothèses détectés dans le message courant sont signalés. Aucun événement n’est créé sans validation.

## Ressources et accès

Une analyse coopérative à la fois pour le serveur, 50 messages par page, 100 propositions par réponse, 200 à l’écran et 20 imports par transaction. Une passe automatique lit jusqu’à 1 000 messages, avec continuation explicite pour les plus anciens. Analyse locale sans LLM, quota global existant et accès normal au salon.

## Validation du 11 décembre 2026

- Build TypeScript/Vite réussi.
- 162 tests serveur/web réussis ; 3 tests optionnels ignorés.
- 5 parcours Chromium réussis : historique, notifications et agenda/appels sur ordinateur et écran de 320 px.
- Les tests de l’historique couvrent une date relative ancienne, plus de 50 messages, toutes les sources, snapshot, batch atomique, corrections, persistance, déduplication, plafond, contrôle des salons/tokens et sérialisation des analyses.

~~~bash
npm test
npm run build
npx playwright test tests/e2e/calendar-history.spec.ts tests/e2e/notification-calendar.spec.ts tests/e2e/agenda.spec.ts
~~~

Le script Bash de livraison conserve le fonctionnement du bundle et prépare une branche dédiée. Les nouveaux endpoints et les limites sont décrits dans le [guide](../chatroom-notifications-calendrier.md).

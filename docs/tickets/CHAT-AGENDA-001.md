# CHAT-AGENDA-001 — proposer les échéances des notifications dans le calendrier

Une notification d’application cliente contient une date de publication ou une échéance de validation, mais impose aujourd’hui une ressaisie dans un autre calendrier. Elle propose désormais un brouillon modifiable à ajouter à l’agenda du salon.

## Critères d’acceptation

- Bouton accessible depuis la conversation principale et le chat latéral d’un appel.
- Confirmation humaine, titre/date/fuseau/type modifiables, journée entière sans heure inventée.
- Dates précises prioritaires sur les fenêtres de rappel ; « 1/2 votes » et les URL ne deviennent pas des dates.
- Dates relatives ancrées à l’envoi ; année supposée et changement d’heure signalés.
- Plusieurs propositions dans un récapitulatif ; six maximum.
- Rappels du même élément dédupliqués après édition manuelle, requêtes concurrentes et redémarrage.
- Compatibilité avec les anciennes notifications et métadonnées calendarEvents facultatives.
- Échéances/événements visibles à côté des appels, modifiables/retirables par leur créateur ou un administrateur.
- Accès limité au salon, refus des access tokens de service pour confirmer ; stockage global et plafond de 1 000 éléments.
- Aucun LLM, service supplémentaire, appel planifié ou invitation créés par ce parcours.

## Validation

Validation exécutée le 10 décembre 2026 : build TypeScript/Vite réussi ; 156 tests serveur/web réussis et 3 ignorés ; 4 parcours Chromium réussis, dont le calendrier issu d’une notification et la planification/gestion des appels sur mobile et ordinateur.

Les tests serveur couvrent la capture LinkedInPosts, les métadonnées, les dates relatives, plusieurs liens, la stabilité des identifiants, les transitions été/hiver, les accès entre salons, l’idempotence, la persistance et les limites.

La recette Playwright couvre détection → modification du brouillon → confirmation → agenda → édition → rappel dédupliqué → ajout depuis un récapitulatif → retrait, sur ordinateur puis écran de 320 px.

~~~bash
npm ci
npm test
npm run build
npx playwright test tests/e2e/notification-calendar.spec.ts
~~~

Le navigateur Chromium doit être installé pour la recette ; **PLAYWRIGHT_CHROMIUM_PATH** permet d’utiliser un binaire existant. La compatibilité Safari réelle n’est pas évaluée par cette recette.

Voir le [guide d’utilisation et d’intégration](../chatroom-notifications-calendrier.md).

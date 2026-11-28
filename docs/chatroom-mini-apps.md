# CHAT-APP-001 — mini-apps temporaires à la demande

La chatroom peut créer des mini-apps depuis une demande à `@assistant` ou le panneau **Mini-apps**. Le contenu est proposé par le LLM, validé par un schéma, puis exécuté par des composants et moteurs de rendu maîtrisés. Cette première version fournit trois types d’apps. Elle ne démarre aucun processus ni conteneur par app : le backend Express existant sert les pages et conserve les réponses en SQLite.

| Type | Utilisation |
| --- | --- |
| Site statique | Présentation, objectifs, programme, FAQ, page projet. Aperçu isolé, lien pour les membres et téléchargement d’un HTML autonome. |
| Questionnaire | Champs texte, texte long, choix unique ou multiple, date et nombre ; champs obligatoires, réponse modifiable et export CSV. |
| Disponibilités | 2 à 24 créneaux, réponses oui/peut-être/non, comparaison des votes, choix d’un créneau, puis préparation de l’appel dans l’agenda. |

## Depuis le chat

Exemples :

- `@assistant Crée un site statique pour présenter notre projet et ses objectifs, à partir des échanges du salon, pendant 24 heures.`
- `@assistant Crée un questionnaire pour préparer notre rendez-vous : objectif, sujets à aborder, attentes et nombre de participants.`
- `@assistant Crée un sondage de disponibilités pour un appel de 30 minutes. Propose six créneaux pendant les jours ouvrés de la semaine prochaine, pour 3 jours.`

Une pièce jointe ou un document sélectionné peut servir de source, après extraction et contrôle LinGuard. Les douze derniers échanges sont également proposés comme contexte, dans une limite de 12 000 caractères. La génération passe par le même contrôle LinGuard que les autres appels au LLM. Le modèle doit demander une précision si des informations indispensables manquent. Dans ce cas, compléter la demande « @assistant Crée… » ou modifier le texte dans le panneau Mini-apps, puis relancer.

Une création réussie publie une **carte dans le chat**. Elle permet d’ouvrir l’app, de voir son expiration et de partager son lien avec les autres membres. Le panneau Mini-apps reste accessible depuis l’en-tête sur ordinateur et depuis le menu du compte sur mobile. Les cartes fonctionnent également dans le chat latéral d’un appel.

## Réponses et rendez-vous

Chaque membre peut envoyer une réponse et la modifier tant que les réponses ne sont pas closes. Pour un questionnaire, chaque membre voit sa propre réponse ; le créateur et les administrateurs du salon voient les réponses détaillées et peuvent exporter le CSV. Pour un sondage, les votes et leurs auteurs sont visibles par les membres du salon.

Les créneaux sont classés selon les « oui », puis les « non » et les « peut-être ». Le nombre de répondants reste affiché : un accord des répondants ne signifie pas que tous les membres ont répondu. Le créateur ou un administrateur peut **retenir un créneau**, ce qui clôt les réponses et annonce le choix dans le chat.

**Préparer l’appel dans l’agenda** reprend l’instant exact, la durée et les répondants disponibles encore membres du salon. Le panneau Agenda présente un brouillon dans le fuseau du navigateur. Le créneau n’est réellement planifié qu’après validation dans l’agenda ; l’app ne réserve ni ne notifie automatiquement un événement externe.

## Expiration et accès

Les sites existants peuvent aussi être [importés en ZIP et testés sur un serveur web temporaire](chatroom-sites-zip.md). Ce nouveau type conserve les mêmes cartes et durées de vie. Les plafonds spécifiques et le fonctionnement des URL d’aperçu sont détaillés dans ce guide.

Les liens nécessitent une session et l’accès au salon concerné. Ils ne sont pas des liens publics anonymes. Un utilisateur d’un autre salon ne peut accéder ni au contenu, ni aux votes, ni aux exports, même s’il connaît l’identifiant de l’app.

La durée par défaut est de **7 jours**, réglable de **1 heure à 30 jours**. Une durée numérique indiquée dans la demande (`pendant 24 heures`, `pour 3 jours`) est prise en compte pour une création depuis le chat. Dans le panneau, le sélecteur de durée prévaut. Le créateur ou un administrateur peut prolonger une app non expirée, clore ses réponses ou supprimer son contenu et ses réponses immédiatement après confirmation.

À expiration, le serveur supprime le contenu et les réponses de la base active. Les endpoints de lecture et d’export deviennent indisponibles immédiatement ; un nettoyage tourne aussi chaque minute. L’aperçu ouvert est masqué à son échéance. Une référence historique peut subsister dans le chat et le catalogue, avec le titre et l’état « expirée » ou « supprimée ». Ces métadonnées sont plafonnées à 1 000 anciennes apps au total. Les pages SQLite libérées sont réutilisables ; l’expiration n’efface pas les sauvegardes existantes ni les fichiers déjà exportés par les membres.

## Budgets pour la VM de 2 CPU / 8 Go

| Ressource | Limite |
| --- | --- |
| Génération LLM | Une à la fois pour la VM, 60 s maximum côté fournisseur, 5 000 tokens de sortie demandés |
| Tentatives de génération | 6 par heure et par utilisateur, tous salons confondus |
| Apps non expirées, closes comprises | 8 par salon, 32 pour le serveur |
| Définition d’une app | 64 Kio ; 12 sections ou questions, 24 créneaux |
| Réponses | 200 membres par app ; une ligne modifiable par membre ; 8 Kio par réponse |
| Stockage logique mini-apps | 32 Mio pour les définitions et réponses du serveur entier |
| Stockage physique | Quota global et réserve disque existants, bases et journaux SQLite compris |
| Serveur web | Backend existant ; aucun port, conteneur, installation npm ou serveur généré par app |

Le site est rendu à partir de textes et liens validés. Le LLM ne fournit pas de JavaScript à exécuter. Le HTML est échappé, sans scripts ni ressources externes chargées automatiquement ; l’iframe ne reçoit ni `allow-scripts` ni `allow-same-origin`. Le téléchargement HTML conserve sa politique CSP. Les liens HTTP(S) s’ouvrent sur action de l’utilisateur. Les questionnaires utilisent des composants applicatifs de confiance ; les valeurs sont validées au serveur. Les exports CSV neutralisent les cellules susceptibles d’être interprétées comme formules.

Les tokens et coûts de génération apparaissent dans les compteurs existants sous `miniapp-generate`. Le plafond Docker de la chatroom et les limites documentaires/audio restent inchangés.

## Mise à jour

Le patch est basé sur `8a28966`, c’est-à-dire la version fournie dans **chatroom-appels-assistant.patch**. Appliquer d’abord ce précédent patch s’il ne l’a pas encore été. Les ajouts SQLite sont idempotents et les volumes existants sont conservés. Utiliser la procédure habituelle de sauvegarde avant mise à jour.

```sh
cd /root/chat
git am /chemin/vers/chatroom-mini-apps.patch
docker compose build chat
docker compose up -d --no-deps --force-recreate chat
```

Aucun changement d’environnement n’est obligatoire. Options dans le `.env` existant :

```dotenv
MINIAPP_TTL_HOURS=168
MINIAPP_TIME_ZONE=Europe/Paris
```

Le fuseau sert aux demandes faites dans le chat ; les sondages conservent explicitement le leur. Les votes restent stockés en SQLite après redémarrage, jusqu’à expiration ou suppression.

## Validation

- Compilation frontend/backend réussie.
- Tests serveur : schémas et dates, contenu HTML échappé, session obligatoire, séparation des salons, réponses privées et permissions d’export, votes modifiables, sélection et préparation d’agenda sans événement implicite, purge à expiration, quotas, génération depuis une pièce jointe et contrôle LinGuard, verrou de génération global.
- Essai d’interaction React sous jsdom : création, vote, sauvegarde, choix du créneau, préparation d’agenda, aperçu isolé et masquage à expiration.
- Scénarios Playwright fournis à 360 et 1 440 px, plus un scénario de vote à deux membres. Ils ne sont pas exécutés ici : le lancement de Chromium échoue dans cet environnement. La vérification visuelle réelle reste à faire sur la VM.

```sh
npm run build
npm test
npx playwright test tests/e2e/mini-apps.spec.ts
```

Références : [isolation des iframes](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe), [CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox).

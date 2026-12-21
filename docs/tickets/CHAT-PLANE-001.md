# CHAT-PLANE-001 — De la réunion au prochain cycle Plane

**Étude de conception • 21 décembre 2026 • Décision proposée**

Périmètre étudié sur [la version 2aab8f5 de la chatroom](https://github.com/canatac/chat/tree/2aab8f5a1869ce2f74b46cd8fa1f5ad8e0909d72) et dans la documentation publique de Plane. La version, les droits et les routes de l’instance auto-hébergée restent à vérifier. Cette étude ne modifie aucun service.

## 1. Décision produit

**Proposer automatiquement les actions, laisser l’équipe choisir ses engagements en une fois.** À la fin de la réunion, une carte du salon donne accès à la liste à relire. Les actions suffisamment précises sont présélectionnées pour le backlog. Le pilote de réunion coche les actions retenues pour le nouveau cycle, vérifie les responsables et publie le lot. Une action incertaine peut attendre sans bloquer les autres.

**Une action donne au plus un ticket par projet.** « À faire » est la vue des tickets du cycle qui attendent de démarrer. Les actions planifiées restent trouvables dans le projet et dans l’historique de réunion. Les maintenir aussi dans le backlog non planifié fausserait la charge. [Plane distingue le projet, l’état et le cycle](https://docs.plane.so/introduction/core-concepts). Un ticket peut appartenir à un seul cycle à la fois.

| Choix dans la chatroom | Effet attendu dans Plane | Où retrouver l’action |
| --- | --- | --- |
| Backlog | Ticket sans cycle, état du groupe `backlog` | Vue « Backlog à prioriser » |
| À faire | Même ticket, cycle choisi et état du groupe `unstarted` | Vue « À faire » du cycle et vue personnelle si affecté |
| Relier | Référence locale vers un ticket existant, sans écriture sur ce ticket | Fiche de réunion et ticket existant |
| À clarifier | Brouillon dans la chatroom, aucune donnée exportée | Liste « À revoir » de la réunion |
| Écarter | Décision mémorisée pour cette action | Historique de revue, sans relance automatique |

Une vue transverse « Actions de réunion » peut regrouper les créations à l’aide d’une étiquette existante, si elle est autorisée. Pour la liste personnelle, filtrer le cycle par responsable et état. Prévoir aussi une vue de cycle sans filtre d’état pour suivre le travail démarré. [Vues Plane](https://docs.plane.so/core-concepts/views) · [États](https://docs.plane.so/core-concepts/issues/states)

### Exemple de revue fictive

Réunion du 21 décembre. Projet **Chatroom**. L’équipe a retenu le cycle **Reprise**, du **4 au 8 janvier 2027**, heure de Paris. Les noms et les identifiants sont fictifs.

| Action | Indice disponible | Décision du pilote | Résultat |
| --- | --- | --- | --- |
| Alerter l’équipe quand le pipeline échoue | Hugo a pris l’action par écrit et son compte est relié | À faire, Hugo, 6 janvier | CHAT-185, cycle Reprise |
| Documenter la procédure de reprise | Travail décidé, aucun volontaire | Backlog sans responsable | CHAT-186, hors cycle |
| Changer de fournisseur de transcription | Hypothèse « si le coût augmente » | À clarifier | Aucune création |
| Vérifier le son sous Safari | Un ticket similaire existe | Relier après comparaison | CHAT-184 inchangé |

**Bilan attendu** — 4 propositions, 2 créations dont 1 dans le cycle, 1 lien, 1 question ouverte. En cas de panne après la création de CHAT-185, le bouton « Reprendre la planification » réutilise CHAT-185.

[Maquette du parcours](../prototypes/CHAT-PLANE-001.html) — dans une copie locale du dépôt, ouvrir le fichier HTML dans un navigateur. Choisir « Charger l’exemple », « Vérifier le lot », confirmer puis « Reprendre la planification ». Les données de démonstration sont fictives et disparaissent au rechargement. Aucune connexion à Plane n’est nécessaire.

## 2. Parcours proposé

### Une fois par salon

1. Un administrateur sélectionne une connexion Plane enregistrée côté serveur, puis l’espace de travail et le projet. Un salon cible un projet pour le pilote. Montrer le nom, le code et l’audience du projet. Avertir si elle dépasse celle de la réunion.
2. « Tester la connexion » vérifie le compte, les lectures et la version de l’API sans créer de ticket. Afficher séparément « Lecture vérifiée » et « Écriture à tester ». Choisir les états réels du projet, le type de ticket si nécessaire, le fuseau et les personnes autorisées à publier. Un test d’écriture distinct se fait sur un projet de recette.
3. Chaque membre peut lier son compte Plane. Une correspondance vérifiée relie deux identifiants stables. Un homonyme, une voix ou un nom affiché ne suffisent jamais. Les non-membres du projet restent hors de la liste d’affectation.

### Pendant et après l’appel

1. **Pendant REC.** Dans le volet Direct, ajouter « Je prends », « Corriger » et « À clarifier ». L’acceptation écrite ou le clic authentifié enregistre le compte de l’auteur. Une mention orale fournit un indice à vérifier. Aucun ticket ne part à chaque mise à jour des notes.
2. **Après REC.** Une seule carte « Actions de la réunion » apparaît sous le compte rendu. Pendant la finalisation, indiquer « Derniers passages en cours de transcription ». À la fin, mettre à jour la même carte et la cloche. Rendre la revue accessible depuis l’agenda, le compte rendu et le salon, même après reconnexion. La notification respecte les droits de la réunion.
3. **Réviser.** Afficher en priorité les éléments litigieux, sans cacher la sélection prête. Chaque ligne présente titre modifiable, responsable, échéance, destination et « Voir la source ». Le passage horodaté ou le message s’ouvre sur place, sans copier la citation dans Plane. Autoriser ajout manuel, scission et fusion avant validation. Une correction humaine prévaut sur la prochaine proposition du modèle.
4. **Préparer le cycle.** Le bandeau rappelle le projet, les dates, le nombre de tâches retenues par personne et les actions sans responsable. Sélection multiple et « Mettre dans le cycle ». N’exiger un responsable confirmé que pour l’engagement dans le cycle, règle proposée pour cette équipe. Ne jamais inventer une échéance de fin de sprint. Signaler une date hors cycle, exiger un arbitrage. Afficher le nombre de tickets déjà prévus si accessible, sans en déduire une capacité en jours.
5. **Publier en une fois.** Le bouton annonce « Créer 2 tickets et relier 1 existant ». Le récapitulatif nomme le projet, l’audience et les champs qui sortiront. Une seule confirmation pour le lot. Aucun message par ticket. L’envoi continue côté serveur même si l’onglet est fermé.
6. **Suivre.** Sur la même carte, afficher les numéros cliquables, « Ouvrir le cycle », les éléments en attente et les seules étapes à reprendre. Une action du backlog pourra ensuite être planifiée par son identifiant. Après publication, Plane fait foi pour le statut et les modifications. Au prochain appel, proposer « Revoir les engagements précédents » sur lecture à la demande. Pour un point récurrent, afficher le ticket encore ouvert et demander si le nouvel engagement relève du même travail.

Sur mobile, remplacer le tableau par une liste de cartes. La source et l’édition s’ouvrent dans un panneau. Conserver le total et l’action principale accessibles au bas de l’écran. Libellés explicites, navigation clavier et état textuel en plus de la couleur.

### Quel « nouveau cycle » ?

| Situation constatée | Réponse de l’interface |
| --- | --- |
| Un prochain cycle daté et ouvert à la planification | Afficher sa proposition avec les deux dates dans le fuseau du projet. Validation du lot nécessaire. |
| Plusieurs cycles parallèles ou sans dates | Exiger un choix explicite. Afficher les dates et le nom, conserver l’UUID. |
| Aucun cycle à venir | « Rester au backlog » ou « Créer un cycle » si autorisé. Faire confirmer nom et dates, puis relire la liste avant création. |
| Cycle devenu indisponible après la revue | Suspendre les lignes concernées. Laisser choisir un autre cycle ou conserver le ticket au backlog. |

Consulter toutes les pages et écarter archives et cycles achevés. Ne déduire ni la cadence ni le numéro du prochain cycle à partir du seul calendrier. Vérifier les réglages de [création automatique et de cycles parallèles](https://docs.plane.so/projects/project-settings). Une création de cycle est une opération distincte, jamais un effet implicite de « Publier ».

## 3. Ce que la chatroom permet déjà

| Point vérifié dans le dépôt | Conséquence pour l’intégration |
| --- | --- |
| [Notes et preuves](../../server/src/recordings/live.ts#L11-L91) — texte, responsable, échéance, confirmation, source, révision, corrections. Maximum 12 actions dans le brouillon. | Réutiliser les éléments confirmés, ajouter un UUID d’action durable et l’identifiant du volontaire. Un index de liste peut changer. |
| [Stockage par appel](../../server/src/recordings/store.ts#L245-L290) et [production du compte rendu](../../server/src/llm/derive.ts#L42-L80) — plusieurs prises possibles et documents dérivés. | Conserver le lien appel, prise, document, passage ou message. Un nouveau compte rendu demandé à `@assistant` rouvre la même revue. |
| [Contrôle de lecture](../../server/src/app.ts#L1432-L1440) et [édition en direct](../../server/src/app.ts#L1549-L1595) liés au contexte de l’appel. [Le volet](../../web/src/components/MeetingLive.tsx#L211-L225) évolue une fois le rapport prêt. | Créer une revue persistante après l’appel avec contrôle des droits à chaque lecture et écriture. Conserver les restrictions des réunions sur invitation. |
| [Suggestions d’agenda](../../server/src/calendar/routes.ts#L26-L80), [notifications entrantes](../../server/src/integrations/routes.ts), [contrôle IA](../../server/src/security/ai-guard.ts). | Reprendre la validation par lot. Prévoir un connecteur sortant et un contrôle des données propres à Plane. |

**Éviter une perte silencieuse au-delà de 12 actions.** À la finalisation, rapprocher les notes corrigées des transcriptions finales par prise, en fenêtres bornées avec recouvrement. Conserver les références sources et faire réviser les rapprochements ambigus. Utiliser le texte déjà transcrit, sans réenvoyer l’audio au STT. Si une extraction IA complémentaire est autorisée, lui appliquer les contrôles existants et mesurer son coût séparément. Le Markdown du compte rendu reste une présentation.

En cas de transcription partielle, signaler les plages manquantes, laisser ajouter une action manuellement et n’autoriser que les lignes revues individuellement. Un nouveau texte propose des différences sans renvoyer les actions déjà publiées. Pour un ancien appel sans source exploitable, repartir d’une saisie manuelle. Si une source est supprimée, invalider son accès, les propositions non vérifiables et les publications en attente qui en dépendent. Rappeler que les tickets déjà approuvés ont leur propre cycle de conservation dans Plane.

## 4. Architecture et contrat d’API

**Choix recommandé** — connecteur léger dans le serveur Node de la chatroom. SQLite conserve la revue et les opérations à reprendre. Un seul traitement d’export à la fois au départ, en dehors du traitement audio. Sur la VM de 2 CPU et 8 Go, éviter un nouveau service d’automatisation et une interrogation continue. Le navigateur communique uniquement avec la chatroom. Les ouvertures de tickets se font sous l’identité Plane du lecteur.

| Option | Intérêt | Limite et décision |
| --- | --- | --- |
| Connecteur REST côté serveur | Maîtrise des droits, des reprises et de l’historique par action | Choix du pilote. Maintenir un adaptateur testé sur la version installée. |
| Automatisation externe | Utile pour distribuer ensuite les événements vers d’autres outils | Ajoute un intermédiaire contenant des données de réunion. La validation et le rapprochement restent nécessaires. |
| Agent IA autorisé à écrire directement | Peu de clics | Une transcription incertaine pourrait engager une personne et créer des tâches en double. Garder la décision humaine et des écritures déterministes. |

### Vérifier la VM avant de développer l’adaptateur

1. Relever édition, version ou image déployée et URL de base depuis la VM Plane. Avec Docker Compose, `docker compose images` dans le dossier du déploiement. Ne jamais transmettre de clé dans le chat.
2. Depuis le réseau du serveur chat, vérifier DNS, certificat et accès HTTPS au nom prévu. Identifier la version servie avec des requêtes authentifiées de lecture. Un `401`, un `403` ou du HTML de proxy ne prouvent pas l’absence d’une API.
3. Inventorier états, utilisateurs du projet, cycles, type par défaut, champs obligatoires, règles de transition et possibilités de filtrage. Vérifier le lien d’ouverture d’un ticket sur l’instance réelle. Geler le contrat validé pour cette connexion.
4. Dans un projet de recette, vérifier création sans responsable malgré un responsable par défaut, planification, relecture après coupure et droits réels. En l’absence d’un contrat fiable, garder les propositions locales et désactiver la publication.

### Chemin v2 à valider

Adresse sur la VM Plane, avec barre finale. `GET /api/v2/users/me/` pour l’identité. Les routes projet ci-dessous commencent par `/api/v2/workspaces/{slug}/projects/{project_id}/`. [Introduction](https://developers.plane.so/api-reference/v2/introduction) · [Authentification](https://developers.plane.so/api-reference/v2/authentication) · [Migration v1 vers v2](https://developers.plane.so/api-reference/v2/migrating-from-v1)

| Étape | API projet | Vérification |
| --- | --- | --- |
| Préparer | GET [members/](https://developers.plane.so/api-reference/v2/members/list-project-members), [states/](https://developers.plane.so/api-reference/v2/states/list-states), [cycles/](https://developers.plane.so/api-reference/v2/cycles/list-cycles) | Résoudre les UUID du projet, du compte utilisateur, des états et du cycle. Paginer et vérifier à nouveau avant écriture. |
| Créer le cycle sur demande | POST [cycles/](https://developers.plane.so/api-reference/v2/cycles/create-cycle) | `name`, `start_date`, `end_date`, `timezone`. Valider les dates affichées et droits. En cas de conflit, relire et faire choisir. |
| Rechercher un envoi précédent | GET [work-items/](https://developers.plane.so/api-reference/v2/work-items/list-work-items) avec `external_source`, `external_id` et `archived=true` | Inclure les éléments hors liste courante. Un titre similaire appelle une comparaison, jamais un rapprochement automatique. |
| Créer si absent | POST [work-items/](https://developers.plane.so/api-reference/v2/work-items/create-work-item) | État backlog explicite. Enregistrer immédiatement l’UUID et le code lisible reçus. |
| Planifier si retenu | POST [cycles/{cycle_id}/work-items/](https://developers.plane.so/api-reference/v2/cycles/manage-cycle-work-items) avec `{"add":["<uuid-ticket>"]}` | Vérifier le cycle et l’état réels. Si le ticket appartient déjà à un autre cycle, arrêter avant déplacement. |
| Passer à « À faire » | PATCH [work-items/{uuid}/](https://developers.plane.so/api-reference/v2/work-items/update-work-item) avec `{"state_id":"<uuid-à-faire>"}` seulement si nécessaire | Respecter le workflow du projet. Relire `id,identifier,state_id,cycle_id,assignee_ids,target_date`. Confirmer la ligne uniquement après vérification. |

Exemple de création d’une action laissée au backlog, avec valeurs fictives à remplacer par les identifiants du projet.

```json
{
  "name": "Documenter la procédure de reprise",
  "state_id": "c0843479-c91c-45ea-9b96-b19ad858660a",
  "assignee_ids": [],
  "external_source": "chatroom",
  "external_id": "688ddfdb-0c1a-4a14-8fcf-8bd5f7c37a92"
}
```

En v2, omettre `assignee_ids` peut appliquer le responsable par défaut du projet. Envoyer `[]` en cas de non-affectation volontaire. Sinon envoyer l’UUID utilisateur vérifié. Transmettre `target_date` en `YYYY-MM-DD` après validation. Demander de raccourcir tout titre dépassant 255 caractères. Si une description est nécessaire, utiliser uniquement les critères d’acceptation validés, encodés et assainis.

Cette séquence rend chaque étape vérifiable et permet de promouvoir ensuite un ticket du backlog. Elle peut laisser un ticket partiellement planifié. L’[upsert v2](https://developers.plane.so/api-reference/v2/work-items/upsert-work-item) accepte aussi `cycle_id` et peut réduire les appels. Il peut modifier un ticket existant et deux requêtes simultanées peuvent toutes deux créer. Ne l’utiliser que si le contrat et la protection des modifications humaines sont testés.

**Si seule la v1 est disponible**, prévoir un adaptateur distinct. [Création v1](https://developers.plane.so/api-reference/issue/add-issue) sous `/api/v1/workspaces/{workspace_slug}/projects/{project_id}/work-items/` avec `state` et `assignees`. [Ajout au cycle](https://developers.plane.so/api-reference/cycle/add-cycle-work-items) par `POST cycles/{cycle_id}/cycle-issues/` et `{"issues":["<uuid-ticket>"]}`. Vérifier le comportement de la non-affectation et la recherche par référence externe sur cette version. Aucune bascule de version au milieu d’un envoi.

## 5. Reprise, confidentialité et exploitation

### Garanties à construire

Une transaction SQLite enregistre la révision approuvée et les opérations à exécuter. Le serveur attribue un UUID stable à l’action indépendamment de son titre et de l’ordre des lignes. Un lot peut être rouvert sur un autre ordinateur. Le navigateur envoie la révision relue et les choix par UUID. Le serveur résout les identifiants Plane depuis la configuration du salon.

| Donnée locale proposée | Contenu minimal |
| --- | --- |
| Action | UUID, appel, prise, référence de source, titre, version, décision, volontaire vérifié, échéance et auteur de validation |
| Lien Plane | Connexion, projet, UUID d’action, UUID et code Plane, dernière version distante observée. Unicité sur connexion + projet + action. |
| Opération | Lot, révision, étape, cible, empreinte de la demande validée, tentatives, prochain essai, verrou temporaire et motif d’arrêt |

Prévoir une empreinte de la sélection et une clé de requête interne pour restituer le même lot après un double clic. Rejeter une validation concurrente sur une ancienne révision. Sérialiser les envois par action et conserver l’intention avant l’appel réseau. En cas de redémarrage, traiter d’abord les opérations d’issue inconnue. Après une réponse perdue, rechercher la paire externe ou relire l’UUID connu. Un résultat actif et conforme permet de reprendre. Zéro résultat après délai de vérification, plusieurs résultats, archive ou désaccord nécessitent une réconciliation humaine. **Ne jamais rejouer une création à l’aveugle.** Aucune transaction distribuée ne garantit ici une exécution unique sur les deux VM.

| Incident | Indication et action possible |
| --- | --- |
| Coupure après la création, avant le cycle | « CHAT-185 créé, cycle à confirmer ». Relire et ne reprendre que l’association et l’état manquants. |
| Refus de transition après ajout au cycle | Montrer l’état réel et le cycle réel. Corriger la règle ou l’état cible avant de reprendre. |
| Ticket avancé, réaffecté ou archivé dans Plane | Afficher la différence. Préserver les changements et demander une décision. Ne jamais rétrograder un travail démarré. |
| Cycle clos ou membre retiré | Suspendre la ligne. Proposer un autre choix, sans substitution silencieuse. |
| `400` ou `409` | Montrer la correction requise. Relire le projet ou la révision. |
| `401` ou `403` | Suspendre les écritures concernées et signaler le problème à l’administrateur. |
| [`429`](https://developers.plane.so/api-reference/v2/errors), indisponibilité ou délai dépassé | Respecter `Retry-After` si fourni. Attente croissante bornée, puis reprise manuelle. Résoudre toute écriture incertaine avant nouvel essai. |

Aucun échec ne doit supprimer automatiquement un ticket ni annuler les lignes déjà réussies. La cloche affiche un seul suivi par lot, avec compteurs et dernier état vérifié. Les métriques d’exploitation se limitent aux durées, volumes, codes d’erreur et identifiants techniques.

### Frontière entre les deux VM

- Autoriser uniquement le serveur chat à joindre l’hôte Plane configuré en HTTPS, si possible sur le réseau privé. Vérifier le certificat, bloquer les redirections imprévues, borner les délais et la taille des réponses. Aucun webhook entrant requis pour le pilote.
- Utiliser un compte dédié limité au projet et un secret `X-Api-Key` côté serveur. Un jeton personnel porte les droits de son propriétaire. Prévoir rotation et révocation. Le jeton Bearer des notifications de salon reste réservé aux appels entrants.
- Exiger à la fois l’accès à la réunion et la délégation de publication vers ce projet. Revérifier les droits lors de l’exécution. Réserver la recherche de tickets et les détails distants aux membres autorisés du projet. Si l’identité ne peut être vérifiée, masquer ces données.
- N’exporter que les champs approuvés. Afficher l’audience et appliquer la politique locale de protection à la charge finale après toute édition. Bloquer les lignes sensibles. Aucun audio, verbatim, nom de locuteur supposé, compte rendu complet, coût STT ou lien public. Conserver les preuves dans la chatroom sous contrôle d’accès.
- Le texte de la réunion est une donnée non fiable. Le modèle ne choisit ni la connexion, ni le projet, ni les droits, ni l’appel réseau. Conserver la trace des décisions sans consigner les secrets ni les extraits. Dans une installation à plusieurs salons, isoler les recherches, les files et les caches par salon et par projet.

## 6. Pilote et critères de décision

| Lot proposé | Valeur livrée | Condition de sortie |
| --- | --- | --- |
| CHAT-PLANE-002 | Diagnostic sur la VM, projet de recette, droits et contrat REST | Lire les identifiants et prouver création sans affectation, planification et relecture |
| CHAT-PLANE-003 | Revue après appel, sources, rapprochement et corrections | Retrouver la 13e action, la dernière prise et les corrections après reconnexion |
| CHAT-PLANE-004 | Publication au backlog, planification d’un cycle existant, lien et reprise | Rejouer le lot fictif sans doublon et vérifier les résultats dans Plane |
| CHAT-PLANE-005 | Création explicite du cycle, alertes et recette mobile | Couvrir cycles parallèles, règles de projet et reprise multi-utilisateur |

Ces références sont des propositions de travail. Aucune tâche n’a été créée dans Plane. Commencer sur un salon et un projet de recette, puis activer par salon. Garder un interrupteur permettant de suspendre les écritures tout en conservant les revues. Reporter la synchronisation bidirectionnelle et les automatismes de report de cycle.

### Recette avant ouverture

- **Nominal** — quatre lignes de l’exemple, exactement deux créations, un lien local et une question ouverte. La vue personnelle de Hugo reçoit un seul ticket.
- **Concurrence** — double clic, deux validateurs, fermeture d’onglet et redémarrage entre création et rattachement. Vérifier le même UUID et aucun doublon.
- **Qualité** — micro partagé, homonymes, « si on avait le temps », date relative, 13 actions, transcription incomplète et compte rendu régénéré. Aucune affectation déduite d’une voix.
- **Confidentialité** — réunion sur invitation, droits retirés après validation, titre sensible ajouté manuellement et projet à audience élargie. Vérifier refus, visibilité des liens et absence de verbatim sortant.
- **Plane** — responsable par défaut, état personnalisé, plusieurs cycles, cycle clôturé entre deux étapes, limitation de débit et changement humain dans Plane. Vérifier la reprise ciblée et l’absence d’écrasement.

**Objectifs proposés pour cinq réunions pilotes** — moins d’une minute médiane pour valider cinq actions simples, zéro doublon, zéro affectation sans accord, chaque ligne approuvée avec un résultat vérifié ou un motif d’arrêt visible. Comparer les propositions à une relecture humaine pour mesurer les actions manquées. Les seuils restent à mesurer sur le terrain.

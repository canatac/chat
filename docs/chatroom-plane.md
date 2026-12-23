# Envoyer les actions de réunion dans Plane

Le pilote relie **un salon à un projet Plane Community 1.5.1**. Le serveur de la chatroom utilise l’API REST v1 de la VM Plane. L’équipe relit les propositions et confirme le lot. La transcription seule ne crée aucun ticket.

## 1. Préparer Plane

1. Choisir un projet de recette avec les cycles activés et une audience adaptée aux titres des actions. Vérifier le fuseau horaire. Préparer un compte technique avec les droits de lire le projet, les membres, les états, les cycles et les tickets, puis de créer et modifier les tickets et de les inscrire dans un cycle. Le droit de créer un cycle sert uniquement à la commande **Nouveau cycle**.
2. Créer une clé API pour ce compte dans Plane. Elle sert au serveur de chat via `X-API-Key`. Garder la clé dans le `.env` privé de la VM. Ne jamais la saisir dans un message, le navigateur de la chatroom, un ticket ou le dépôt Git.
3. Relever le nom d’hôte, le slug de l’espace et l’UUID du projet dans l’URL du projet. Dans `https://plane.example.org/equipe/projects/11111111-2222-4333-8444-555555555555/issues/`, le slug est `equipe`. Le code court des tickets est distinct de l’UUID.
4. Autoriser le trafic HTTPS sortant depuis la VM chat vers la VM Plane. Utiliser l’origine finale, sans chemin, redirection ou page de connexion intermédiaire. Pour une autorité de certification interne, monter son certificat PEM en lecture seule dans le conteneur `chat` et définir `NODE_EXTRA_CA_CERTS` avec son chemin **dans le conteneur**. Conserver la validation TLS. Aucun port supplémentaire à exposer sur la VM chat.
5. Si le backlog doit accepter des actions sans responsable, désactiver le responsable par défaut du projet. Si ce réglage est actif ou inconnu, la chatroom bloque ces créations pour éviter une attribution involontaire.

## 2. Mettre à jour la VM chat

Attendre la fin des appels et des traitements audio. Vérifier la sauvegarde du volume de données habituel. La mise à jour ajoute des tables SQLite par salon au démarrage. Aucun service supplémentaire à installer.

```bash
cd ~/chat
git status --short
git fetch origin
```

Si Git signale des modifications locales, les conserver avant le changement de branche. Pour tester la PR avant fusion, utiliser ce bloc.

```bash
git switch feat/actions-reunion-plane
git pull --ff-only origin feat/actions-reunion-plane
```

Après fusion de la PR, utiliser celui-ci.

```bash
git switch master
git pull --ff-only origin master
```

Sauvegarder et éditer le fichier existant sans remplacer les réglages STT, IA, TURN et stockage.

```bash
umask 077
cp .env "$HOME/chat-env-avant-plane-$(date +%Y%m%d-%H%M%S)"
chmod 600 .env
nano .env
```

Ajouter ou mettre à jour ces variables. Les valeurs sont fictives. Relever le numéro du salon dans `?room=…`. Commencer avec les écritures suspendues.

```dotenv
PLANE_ROOM_ID=3
PLANE_URL=https://plane.example.org
PLANE_WORKSPACE=equipe
PLANE_PROJECT_ID=11111111-2222-4333-8444-555555555555
PLANE_API_KEY=remplacer_sur_la_VM
PLANE_READ_ONLY=1
PLANE_PUBLISHERS=
PLANE_BACKLOG_STATE_ID=
PLANE_TODO_STATE_ID=
```

Les administrateurs et superadministrateurs autorisés à lire la réunion peuvent publier. Pour déléguer, mettre dans `PLANE_PUBLISHERS` les **numéros des comptes de la chatroom**, par exemple `7,12`. Ces numéros figurent dans l’écran de liaison. Seuls les administrateurs peuvent relier les comptes ou créer des cycles. Un appel sur invitation garde ses contrôles d’accès.

Reconstruire uniquement la chatroom. La commande conserve le volume et les services annexes déjà en marche.

```bash
docker compose config --quiet
docker compose up -d --no-deps --build --force-recreate chat
docker compose ps chat
docker compose logs --tail=40 chat
```

## 3. Tester la lecture et relier les personnes

1. Recharger la chatroom, ouvrir le salon configuré puis **Administration → Plane · Tester et relier les comptes**. Vérifier le projet et les deux états. Le test effectue des lectures, sans créer de ticket.
2. Si plusieurs états existent dans le même groupe, recopier les UUID affichés dans `PLANE_BACKLOG_STATE_ID` pour le groupe `backlog` et `PLANE_TODO_STATE_ID` pour `unstarted`. Si le groupe est vide, le configurer dans Plane.
3. Relier chaque compte humain du salon à l’utilisateur correspondant du projet, y compris les personnes hors ligne. Les membres actifs du projet avec rôle au moins égal à 15 sont proposés. Vérifier les identifiants en cas d’homonymie, puis **Enregistrer les liens**. Une même identité Plane ne peut pas être reliée à deux comptes du salon. Aucune invitation automatique.
4. Relier aussi le compte de la personne qui prépare les lots pour qu’elle puisse consulter les suggestions de tickets existants. Un membre non relié peut être sélectionné dans le brouillon. Le laisser **À clarifier** jusqu’à la liaison pour poursuivre avec les autres lignes.
5. Vérifier que le service local MaelGard LinGuard est opérationnel. L’analyse des titres et du nom d’un nouveau cycle bloque l’envoi si le contrôle échoue ou détecte une donnée sensible.

Pour autoriser les écritures, passer `PLANE_READ_ONLY=0` dans `.env` puis recréer le service. Faire de même après tout changement de configuration.

```bash
cd ~/chat
nano .env
docker compose up -d --no-deps --force-recreate chat
```

## 4. Recette sur le projet de test

Ouvrir **Actions de la réunion · Plane** depuis un compte rendu, la transcription, les enregistrements récents ou le volet Direct après REC. La revue est commune à l’appel. Elle est aussi accessible via les documents de l’agenda.

Les notes du direct et les listes ou tableaux de la section « Actions à suivre » du compte rendu indexé alimentent les propositions. Vérifier les sources, particulièrement après une prise incomplète. Les actions commencent **À clarifier**. Une prise en charge authentifiée peut proposer le compte de son auteur. Une voix ou un nom prononcé ne suffisent jamais. Les échéances sont saisies lors de la revue.

Pour un ancien appel, **Ajouter une action** permet une saisie manuelle. **Compléter depuis la transcription** est une analyse facultative par le modèle configuré, potentiellement facturée. Elle applique les contrôles IA existants, conserve les propositions avec un extrait retrouvé et ne renvoie aucun audio au STT. Une seule analyse à la fois, au maximum 24 fenêtres de texte et 100 actions par appel. Relire le résultat et conserver les actions manquantes manuellement.

| Choix | Résultat à vérifier |
| --- | --- |
| Backlog | Un ticket sans cycle. **Planifier ce ticket** permet ensuite de l’attribuer et de l’inscrire dans un cycle en gardant son numéro. |
| À faire | Un seul ticket, un responsable du salon, le cycle choisi et l’état du groupe `unstarted`. Une échéance éventuelle doit se trouver dans le cycle. |
| Relier un ticket | Une référence locale à un ticket existant du projet, par exemple `CHAT-77`. Aucune modification du ticket. |
| À clarifier ou Écarter | La décision reste dans la chatroom. |

Sélectionner un cycle daté et non terminé. **Nouveau cycle** crée immédiatement le cycle dans Plane après confirmation du nom et des dates. Le connecteur refuse les chevauchements à la création. Il peut sélectionner un cycle parallèle déjà créé dans Plane. En cas de coupure pendant la création du cycle, actualiser la liste avant de réessayer.

Tester les quatre lignes ci-dessus puis **Vérifier le lot**. Relire le projet destinataire, les libellés, les personnes et les dates. Confirmer puis **Publier dans Plane**. Le résultat attendu est de deux créations, un lien et une action conservée localement. Fermer puis rouvrir le suivi par la cloche. Vérifier directement les numéros, les responsables, les dates et le cycle dans Plane avant d’ouvrir aux utilisateurs.

Le compte technique transmet le titre validé, les identifiants nécessaires, l’échéance éventuelle et une référence externe par action. Les extraits, l’audio, le compte rendu et les coûts restent hors de Plane. Les collaborateurs autorisés à la réunion voient le bilan du lot. Les liens de ticket et les erreurs détaillées sont réservés aux personnes habilitées à publier. Ouvrir un lien nécessite son propre accès Plane.

## 5. Reprise et désactivation

La file SQLite traite les actions l’une après l’autre et reprend les lignes en attente après redémarrage. La cloche affiche un suivi par lot, avec le nombre de réussites et d’erreurs. **Reprendre cette action** vérifie le ticket avant de terminer les étapes manquantes. Après une réponse perdue, la recherche utilise `external_source=chatroom` et l’UUID de l’action. Si Plane ne confirme aucune création, vérifier cette référence avant toute décision manuelle. Un ticket modifié ou déjà placé dans un autre cycle nécessite une vérification dans Plane.

| Symptôme | Vérification |
| --- | --- |
| Bouton absent | Vérifier le salon actif, `PLANE_ROOM_ID` et la reconstruction du conteneur. |
| Erreur 401 ou 403 | Vérifier la clé du compte technique, sa participation au projet et les droits locaux du valideur. |
| Erreur 404 ou réponse inattendue | Vérifier l’origine, le slug, l’UUID, la version de Plane et le routage de `/api/v1/`. |
| Erreur 429 | Attendre le délai indiqué avant de relancer. Les tickets réussis restent en place. |
| Comptes ou revue modifiés | Actualiser puis vérifier les choix du collègue avant de reprendre. |
| Titre identique | Comparer les tickets suggérés puis relier ou confirmer une création distincte. La comparaison porte sur les titres normalisés de la première page, jusqu’à 100 tickets, et les tickets de la revue. |

Pour suspendre les écritures et conserver les revues, remettre `PLANE_READ_ONLY=1`. Les opérations encore en file seront reprises à la réactivation. Pour désactiver complètement le connecteur, vider `PLANE_ROOM_ID` et retirer la clé. Recréer `chat` comme à l’étape 3. Les tickets déjà créés restent dans Plane. Un changement de projet verrouille les anciennes revues afin d’empêcher un envoi vers une autre destination. Utiliser un appel distinct pour la recette.

## Vérification développeur

```bash
npm ci
npm run build
npm test
npx playwright test tests/e2e/plane-actions.spec.ts tests/e2e/plane-review.spec.ts
```

Les tests utilisent une API Plane simulée et ne nécessitent aucune clé réelle. La validation sur la VM cible reste nécessaire. Voir [l’étude et les critères de recette CHAT-PLANE-001 à 005](tickets/CHAT-PLANE-001.md) et le [code de l’API de la version cible](https://github.com/makeplane/plane/tree/v1.5.1/apps/api/plane/api).

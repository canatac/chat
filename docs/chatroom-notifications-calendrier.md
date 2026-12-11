# Calendrier depuis les messages et les notifications du salon

Une notification envoyée par une application cliente peut proposer une échéance ou un événement dans l’agenda existant. L’ajout demande toujours un clic de confirmation d’un membre. Les éléments sont partagés avec le salon et restent distincts des appels planifiés.

## Reprendre l’historique de la conversation

Dans **Agenda → Reprendre l’historique**, l’application recherche aussi les dates présentes dans les messages déjà stockés, au-delà des 50 messages affichés dans la conversation. Le parcours inclut les messages humains, les réponses de l’assistante et les anciennes notifications.

1. Laisser l’analyse parcourir les messages, du plus récent au plus ancien. Le compteur indique la progression et les éléments déjà présents ou regroupés.
2. Filtrer les propositions entre **Toutes les dates**, **À venir** et **Passées**. Aucune proposition n’est cochée au départ.
3. Vérifier l’auteur, la date d’envoi et le contexte. **Voir le message d’origine** ouvre son emplacement dans la conversation ; revenir dans ce parcours conserve la sélection.
4. **Contexte et corrections** permet de modifier le titre, le type, la date, la journée entière, le fuseau et la durée.
5. Cocher les propositions puis **Importer la sélection**. Les éléments confirmés alimentent l’agenda du salon. Un lien ouvre la semaine de la première date importée.

L’import évite les rappels identiques, les éléments déjà confirmés et les appels planifiés portant le même titre normalisé au même horaire. Une empreinte de la proposition d’origine est conservée après correction du titre ou de la date, afin de ne pas reproposer le même événement lors d’une autre analyse ou après redémarrage.

Les mentions d’annulation, de report et d’hypothèse sont signalées ; les dates issues d’une réponse ordinaire de l’assistante reçoivent aussi un avertissement. Cette détection porte sur le message courant. Elle ne rapproche pas automatiquement une annulation exprimée dans un autre message : vérifier le contexte avant confirmation.

**Écarter la sélection de cette analyse** retire les propositions de l’import en cours sans modifier la conversation. **Libérer les propositions traitées** permet de poursuivre quand un lot est rempli. **Nouvelle analyse** reprend au message le plus récent, y compris les messages arrivés depuis le début de l’analyse précédente. Les décisions d’écarter ne sont pas mémorisées entre deux analyses.

L’extraction porte sur le texte des messages, jusqu’à 6 500 caractères et six dates par message. Les pièces jointes et les liens ne sont pas ouverts. La reconnaissance des dates reste locale et limitée aux formats décrits ci-dessous ; elle ne constitue pas une interprétation complète des engagements ou récurrences de la conversation.

### Limites adaptées à une petite VM

- Une seule analyse serveur à la fois, tous salons confondus.
- 50 messages maximum par requête, avec restitutions régulières de la main à la boucle HTTP.
- 100 propositions maximum par réponse et 200 propositions conservées dans le parcours affiché.
- Au plus 20 pages, soit 1 000 messages, par passe automatique ; le bouton de continuation permet d’atteindre les messages plus anciens.
- Import par lots de 20 maximum, chacun atomique. Si un lot échoue, il ne crée aucun élément ; les lots précédemment validés restent conservés et les propositions non importées restent sélectionnées.

Aucun appel au LLM ni tâche permanente n’est ajouté. Les quotas de stockage et de 1 000 éléments confirmés par salon continuent de s’appliquer.

## Utilisation

1. Sous une notification contenant une date, cliquer sur **Ajouter au calendrier**. Les anciennes notifications restent compatibles.
2. Vérifier le titre, le type (échéance ou événement), la date, le fuseau et les notes. Sans heure indiquée, le brouillon propose une journée entière. La durée d’un événement est modifiable.
3. Confirmer l’ajout. **Voir dans l’agenda** ouvre la semaine concernée, à côté des appels. La fiche conserve le lien vers la source.
4. Le créateur et les administrateurs peuvent modifier ou retirer l’élément. Les autres membres peuvent le consulter.

Un récapitulatif contenant plusieurs dates propose un sélecteur, limité à six éléments. Un rappel répété retrouve l’élément déjà ajouté, même après modification manuelle de son titre ou de son horaire. Il ne le recrée pas et ne l’actualise pas silencieusement.

## Lecture des dates

La détection est locale, sans appel au LLM ni téléchargement des liens. Elle reconnaît les dates ISO, les dates françaises numériques, les mois français complets ou abrégés, demain, après-demain, aujourd’hui, les jours de semaine et les expressions « dans N jours » / « sous N jours ».

Les dates précises ont priorité sur les délais généraux du message : « sous 7 jours » ne crée pas une deuxième échéance si le texte contient déjà « 17 déc., 08:00 ». Les compteurs comme « 1/2 votes » et les dates incorporées aux URL sont exclus.

Les délais sont calculés depuis l’horodatage d’envoi, jamais depuis la date de consultation. Sans année, l’année donnant la date la plus proche de l’envoi est proposée. Les hypothèses apparaissent dans le brouillon, ainsi que les incohérences entre date et jour de semaine. Une date passée reste visible et modifiable.

Le fuseau par défaut est **AGENDA_TIME_ZONE=Europe/Paris**. Il est mémorisé avec chaque nouvelle notification ; modifier le réglage ne déplace pas les anciens envois. Pour les notifications antérieures à cette mise à jour, le réglage courant sert de référence. Les journées complètes respectent les journées de 23 ou 25 heures. Une heure inexistante au changement d’heure est refusée ; une heure répétée est signalée.

La reconnaissance textuelle reste volontairement limitée. Un texte sans date exploitable demande une précision. Pour un contrat fiable entre applications, utiliser les métadonnées ci-dessous.

## Métadonnées facultatives de l’API

L’API actuelle reste compatible. L’application émettrice peut ajouter **calendarEvents** au JSON de **POST /api/v1/rooms/{roomId}/notifications** :

~~~json
{
  "title": "Post LinkedIn à valider",
  "message": "Les données de santé — jeu. 17 déc., 08:00",
  "recipients": "all",
  "calendarEvents": [
    {
      "externalId": "linkedin-post-4-validation",
      "title": "Valider le post « Les données de santé »",
      "start": "2026-12-17T08:00:00+01:00",
      "timeZone": "Europe/Paris",
      "kind": "deadline",
      "url": "https://linkedin.example/#/post/4"
    }
  ]
}
~~~

**start** est une date YYYY-MM-DD pour une journée entière ou un horodatage ISO avec décalage explicite (Z ou +01:00, par exemple). Un horaire sans fuseau est refusé. **timeZone** est un fuseau IANA facultatif ; sans valeur, le fuseau du salon à l’envoi sert à afficher l’horaire. **kind** vaut deadline par défaut, ou event ; **durationMinutes** vaut 30 par défaut pour un événement à heure précise (1 à 1 440 minutes). L’URL et **externalId** sont facultatifs.

Les métadonnées prennent priorité sur la reconnaissance du texte. Elles proposent toujours un brouillon ; l’access token ne permet pas de confirmer l’ajout. Une modification de ces données avec la même **Idempotency-Key** provoque un 409, comme pour les autres champs de la notification.

Réutiliser le même **externalId** pour les rappels du même élément, et des identifiants distincts pour une publication et sa validation si les deux doivent être planifiées. Les identifiants sont regroupés par nom d’application émettrice : choisir des noms distincts pour des applications distinctes. Si la date change, une proposition avec le même identifiant retrouve l’élément existant et signale l’écart ; un membre peut le modifier depuis l’agenda.

Sans externalId, la prévention des doublons utilise le lien source et l’horaire original (ou le jour et le fuseau pour une journée entière). Les fragments des liens sont conservés : /#/post/3 et /#/post/4 sont deux sources distinctes. Sans lien ni identifiant stable, seule la même proposition du même message est dédupliquée.

## Stockage, droits et endpoints internes

La migration SQLite est additive et automatique, dans la base de chaque salon. Aucune dépendance, tâche périodique ni service supplémentaire. Le budget de stockage global existant s’applique aux notifications et aux ajouts/modifications ; l’agenda accepte au plus 1 000 échéances/événements par salon. Les appels conservent leurs limites et leur fonctionnement.

Les endpoints suivants utilisent la session utilisateur habituelle et contrôlent l’accès au salon :

- **POST /api/calendar/history/scan** : lecture paginée de l’historique avec before, through et draftLimit facultatifs. Le curseur through fige le dernier message de l’analyse.
- **POST /api/calendar/history/import** : tableau items de 1 à 20 propositions avec messageId, draftId et changes facultatif. Le serveur recalcule chaque proposition et vérifie les corrections avant une transaction atomique.
- **GET /api/messages/{id}/calendar-drafts** : propositions et éventuel élément déjà ajouté.
- **POST /api/messages/{id}/calendar-items** : confirmation avec draftId, title, description, kind, localStart, allDay, timeZone, durationMinutes. Renvoie 201 pour un ajout ou 200 si la proposition existe déjà.
- **GET /api/calendar/items?from={timestamp}&until={timestamp}** : échéances et événements, période maximale de 370 jours.
- **PATCH /api/calendar/items/{id}** et **DELETE /api/calendar/items/{id}** : modification et retrait par créateur ou administrateur.

Les changements sont diffusés par l’événement temps réel **agendaChanged**. Aucune invitation à un appel, alerte de rappel future ni envoi au LLM n’est déclenché par l’ajout d’un élément.

## Mise à jour

Cette version part de master après la fusion de la PR #41 (f499a26), qui contient déjà les notifications par API et les correctifs audio.

Après fusion de la PR de cette fonctionnalité :

~~~bash
cd ~/chat
git status --short
git pull --ff-only origin master
docker compose up -d --build chat
docker compose logs --tail=80 chat
~~~

Le répertoire de travail doit être propre avant git pull. La configuration et les volumes de données existants sont conservés. Le fuseau par défaut convient à une installation en France ; sa modification se fait dans le .env monté par Compose.

Pour tester avant fusion, utiliser la branche **feat/notification-calendar** dans un environnement de recette. Ne pas superposer cette version à un ancien dépôt qui n’aurait pas encore reçu les mises à jour de la PR #41.

### Installation par le script de l’archive corrigée

Depuis le dépôt existant, si le dossier extrait est son voisin :

~~~bash
cd ~/chat
bash ../chatroom-notifications-calendrier/deploy/install-chatroom-updates.sh .
~~~

Le script détecte le bundle, refuse les opérations Git en cours et les changements locaux non enregistrés, puis prépare une branche **update/notification-calendar-<identifiant>**. Il préserve les commits plus récents grâce à une fusion vérifiée dans un worktree temporaire. En cas de conflit, les fichiers et HEAD du dépôt actif restent inchangés. Relancer sur une version déjà installée ne crée pas une nouvelle branche.

Il conserve la configuration et les volumes de l’application et ne lance ni Docker ni un push automatiquement. Après réussite :

~~~bash
git push -u origin "$(git branch --show-current)"
~~~

Créer et fusionner la pull request de la branche affichée, puis reprendre la mise à jour de master et la reconstruction Compose décrites plus haut.

Les anciennes archives audio/API restent compatibles avec leur manifeste de patchs. La première archive calendrier du 10 décembre contenait seulement cet ancien parcours ; utiliser l’archive corrigée pour l’installation par script.

### Installation manuelle depuis l’archive avec conservation de Git

L’archive livrée contient les sources et **notification-calendar.bundle**, qui transporte les commits de la fonctionnalité. Cette méthode permet de créer la branche et de la publier depuis une VM disposant déjà de ses accès GitHub, sans recopier les sources sur le dépôt ni employer git am.

Décompresser l’archive en dehors du dépôt existant :

~~~bash
unzip ~/chatroom-notifications-calendrier.zip -d ~/maj-chatroom-calendrier
cd ~/chat
git status --short
~~~

Continuer uniquement si le dépôt est propre et sans opération Git en cours. Si la fonctionnalité a déjà été fusionnée, utiliser seulement la méthode git pull précédente. Sinon :

~~~bash
git switch master
git pull --ff-only origin master
git bundle verify ~/maj-chatroom-calendrier/chatroom-notifications-calendrier/notification-calendar.bundle
git fetch ~/maj-chatroom-calendrier/chatroom-notifications-calendrier/notification-calendar.bundle refs/heads/feat/notification-calendar
git switch -c feat/notification-calendar FETCH_HEAD
git push -u origin feat/notification-calendar
~~~

Si une branche locale porte déjà ce nom, la création est refusée : vérifier son contenu avant de la réutiliser ; aucune commande de cette procédure ne force son remplacement.

Ouvrir ensuite la pull request depuis [la comparaison GitHub](https://github.com/canatac/chat/compare/master...feat/notification-calendar?expand=1). Après sa fusion, reprendre les commandes de mise à jour et de reconstruction Compose ci-dessus. La vérification du bundle échoue si les prérequis manquent, avant toute modification de branche.

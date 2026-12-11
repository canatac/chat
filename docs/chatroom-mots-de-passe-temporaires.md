# Réinitialisation par mot de passe temporaire

Ticket : **CHAT-AUTH-001**.

Un membre qui a perdu son mot de passe conserve son compte. L’administration peut lui remettre un mot de passe temporaire, sans suppression ni nouvelle invitation.

## Utilisation

1. Ouvrir **Compte → Administration → Contacts du salon**.
2. Sur le membre concerné, cliquer sur **Mot de passe temporaire**.
3. Vérifier le compte et cliquer sur **Générer le mot de passe temporaire**.
4. Copier l’identifiant et le mot de passe affichés, puis les transmettre directement à cet utilisateur par un canal privé.
5. L’utilisateur se connecte avec ce mot de passe, choisit son mot de passe personnel et se reconnecte avec celui-ci.

Le temporaire est valable **24 heures**. Il n’est affiché que dans le résultat de génération ; après fermeture, en générer un nouveau s’il a été perdu. Une nouvelle génération remplace immédiatement la précédente.

Le changement personnel est obligatoire avant tout accès au chat, aux documents ou aux appels. Le formulaire de changement reste autorisé pendant dix minutes au maximum ; s’il expire, se reconnecter avec le temporaire encore valable.

Le compte, ses identifiants, ses messages, ses fichiers et ses invitations aux réunions sont conservés. Le mot de passe précédent et toutes les sessions ouvertes sont révoqués dès la génération. Une personne en appel sera donc déconnectée ; les invitations aux réunions sont conservées.

## Permissions

| Acteur | Compte réinitialisable |
| --- | --- |
| Membre | Aucun |
| Administrateur du salon | Un autre membre de son salon |
| Superadmin | Un membre ou un administrateur du salon sélectionné |

Cette action ne réinitialise ni le propre compte de l’acteur ni un compte superadmin. Les boutons suivent les mêmes règles que l’API. Un salon archivé reste soumis aux restrictions d’administration existantes.

## Installer sur la VM

L’archive contient les sources, les commits dans **chatroom-update.bundle**, ce guide et le script d’installation. La mise à jour est cumulative : les évolutions calendrier précédemment livrées sont incluses. Le dépôt doit contenir la base audio/API f499a269fc26e71853da3fae05ad01ea1343b0c6 ou un descendant.

Depuis la VM, avec le ZIP dans le dossier personnel et le dépôt existant dans ~/chat :

~~~bash
unzip ~/chatroom-mot-de-passe-temporaire.zip -d ~/maj-chatroom-mot-de-passe
cd ~/chat
git fetch origin
bash ~/maj-chatroom-mot-de-passe/chatroom-mot-de-passe-temporaire/deploy/install-chatroom-updates.sh .
~~~

Le script vérifie les prérequis, refuse une opération Git en cours ou des changements locaux non enregistrés, puis prépare une branche **update/temporary-password-<identifiant>**. Il conserve les commits plus récents par une fusion vérifiée dans un worktree temporaire. Un conflit laisse HEAD et les fichiers du dépôt actif inchangés. Relancer sur une version déjà installée ne modifie rien.

Publier ensuite la branche depuis la VM disposant des accès GitHub :

~~~bash
git push -u origin "$(git branch --show-current)"
~~~

Créer et fusionner la pull request vers master, puis reconstruire l’application :

~~~bash
cd ~/chat
git switch master
git pull --ff-only origin master
docker compose up -d --build chat
docker compose logs --tail=80 chat
~~~

La configuration et les volumes existants sont conservés ; aucune nouvelle variable d’environnement n’est nécessaire. Le script ne pousse pas et ne redémarre pas les conteneurs lui-même.

## Contrat API et stockage

- **POST /api/rooms/:roomId/members/:memberId/temporary-password**, session d’administration habituelle et corps vide : retourne member, login, temporaryPassword et expiresAt. Le serveur génère le secret ; le client ne peut pas le choisir. Réponse privée et non mise en cache.
- **POST /api/auth/login** avec le temporaire : retourne passwordChangeRequired=true, changeToken et expiresAt, sans jeton de session ni accès au salon.
- **POST /api/auth/password/complete** avec changeToken et password : retourne **204**, puis une connexion habituelle est nécessaire.
- Le mot de passe personnel doit contenir au moins huit caractères et au maximum 72 octets UTF-8. Il doit différer du temporaire et ne peut pas être uniquement composé d’espaces.
- Les autorisations de changement portent un usage distinct, sont vérifiées côté serveur et sont refusées par l’authentification des routes normales et des WebSockets. Expiration, nouvelle génération, suppression du compte ou changement réussi les invalident. Une confirmation concurrente ne peut pas les consommer une seconde fois.
- Le secret temporaire contient 144 bits aléatoires et est stocké uniquement sous forme de hash bcrypt. Le jeton de changement reste en mémoire dans l’interface ; il n’est pas enregistré comme session dans localStorage.
- Migration additive de directory.db au démarrage : colonne nullable temporary_password_expires_at et table password_reset_audit. Les comptes existants n’exigent aucun changement de mot de passe. Les anciennes sessions JWT sans champ purpose restent compatibles si leur version n’a pas été révoquée.
- Le journal consigne l’émission et l’achèvement, les identifiants des acteurs et les dates, sans secret ni jeton. Il est plafonné à 5 000 entrées et nettoyé des entrées de plus de 90 jours à chaque nouvelle écriture.

Le parcours suit les principes de l’[OWASP pour la récupération de mot de passe](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html) : secret aléatoire expirant, autorisation limitée au changement, consommation unique, invalidation des sessions et connexion habituelle après modification.

## Validation

Les tests serveur couvrent les permissions, l’expiration, la révocation HTTP/WebSocket, la persistance après redémarrage, la nouvelle génération, les confirmations concurrentes, la conservation de l’identité et des messages/invitations, ainsi que l’échec sans mutation quand le quota de stockage est atteint.

Le scénario navigateur vérifie la génération par l’administrateur, la déconnexion du membre, le changement obligatoire, la confirmation du nouveau mot de passe, la reconnexion avec la même identité et l’affichage sur un écran de 320 pixels. Les tests de l’installeur couvrent les dépôts propres, les modifications locales, les conflits, les commits plus récents et la relance sans effet supplémentaire.

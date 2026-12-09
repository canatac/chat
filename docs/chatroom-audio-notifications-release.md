# Mise à jour audio et API de notification

Cette livraison ajoute la gestion fiable des refus de lecture audio, les reprises de pistes et un diagnostic de réception, ainsi qu’une API de notification avec access token limité à un salon. Elle reprend aussi les prérequis appels/mentions, mini-apps et sites ZIP lorsqu’ils manquent.

Télécharger `chatroom-audio-notifications.zip`, le copier dans le dossier parent du dépôt (par exemple `/root` pour `/root/chat`), puis :

```bash
cd /root/chat &&
unzip ../chatroom-audio-notifications.zip -d .. &&
bash ../chatroom-audio-notifications/installer.sh . &&
docker compose build chat &&
docker compose up -d --no-deps --force-recreate chat
```

Si une ancienne tentative `git am` est encore interrompue, la terminer d’abord. Pour abandonner une tentative en échec, utiliser `git am --abort`, après avoir conservé les éventuelles corrections manuelles faites depuis cet échec.

L’installateur exige un dépôt propre, détecte les patchs équivalents dans l’historique puis vérifie ceux qui manquent dans un worktree temporaire. Une erreur pendant cette vérification conserve le code du dépôt principal. Les commandes Docker ne sont exécutées que si l’installation réussit. Les migrations SQLite sont additives et automatiques. Aucune nouvelle variable d’environnement ni port public n’est requis.

L’installateur doit être exécuté depuis le paquet, à côté de son dossier `patches`. Le fichier suivi dans `deploy` est sa source, utilisée pour composer ce paquet.

## Audio

Le participant qui n’entend rien peut cliquer **Activer le son**, puis **Vérifier le son**. Un refus de lecture laisse le bouton disponible. Le diagnostic indique si la lecture est bloquée, si la liaison réseau manque ou si des données audio ont déjà été reçues. La fermeture du panneau ne retire plus les lecteurs audio du document.

La recette Safari sur Mac reste nécessaire. La [matrice navigateurs](chatroom-navigateurs.md) distingue les vérifications faites des environnements non testés. Ici, les tests unitaires et le scénario Chromium de refus/reprise passent ; l’appel à deux avec validation RTP ne produit pas de candidats ICE dans le navigateur disponible et n’est donc pas déclaré validé.

## API

Ouvrir **Compte → Administration → API de notification · Applications clientes**. Créer un token et le copier immédiatement dans la configuration privée du serveur de l’application cliente. Le message envoyé sera visible du salon entier ; seuls les destinataires choisis recevront l’alerte.

- `GET /api/v1/rooms/{roomId}/members` : noms et identifiants du salon, sans e-mails.
- `POST /api/v1/rooms/{roomId}/notifications` : `title`, `message`, `recipients` (liste d’identifiants ou `"all"`) et `url` facultative.
- Authentification : `Authorization: Bearer ACCESS_TOKEN`.
- `Idempotency-Key` : réutiliser la même clé lors d’une nouvelle tentative du même événement pour éviter les doublons.

La création, l’expiration, la révocation, l’étanchéité des salons, le ciblage, les quotas, la persistance et l’idempotence après redémarrage sont testés. Le parcours d’administration et une notification ciblée ont aussi été exécutés sous Chromium. Voir le [guide API](chatroom-api-notifications.md) et le contrat `docs/api/notifications.openapi.json`.

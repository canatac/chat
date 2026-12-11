# API de notification des salons

Cette API s’utilise **depuis le serveur de l’application cliente**. Son access token est un secret : le conserver dans une variable d’environnement ou un gestionnaire de secrets, sans le distribuer dans une page web publique. Le serveur ne fournit pas de CORS permissif pour exposer ce secret à un navigateur tiers.

## Créer le token

Dans **Compte → Administration**, choisir le salon, puis **API de notification · Applications clientes**. Donner un nom à l’application et choisir la validité (7, 30, 90 ou 365 jours dans l’interface ; 1 à 365 jours par API). Copier immédiatement le token, affiché une seule fois. La liste présente ensuite son préfixe, sa validité et son dernier usage ; elle permet de le révoquer après confirmation.

Seuls les administrateurs autorisés peuvent créer, lister ou révoquer les tokens de leur salon. Un superadmin peut gérer les autres salons. Chaque token est limité à un salon et aux permissions `notifications:write` et `members:read`. Retirer le compte administrateur émetteur ou archiver le salon rend aussi le token inutilisable. Un access token n’est pas un JWT de session utilisateur et ne donne pas accès aux fichiers, messages ou fonctions d’administration.

## Endpoints pour l’application

Les exemples supposent que `CHATROOM_URL`, `CHATROOM_API_TOKEN` et `ROOM_ID` sont déjà définis dans l’environnement privé du processus. Éviter de saisir un vrai token en clair dans l’historique du terminal.

Lire les identifiants et noms des destinataires ; aucune adresse e-mail n’est renvoyée :

```bash
curl --fail-with-body "$CHATROOM_URL/api/v1/rooms/$ROOM_ID/members" \
  -H "Authorization: Bearer $CHATROOM_API_TOKEN"
```

Publier une notification ciblée :

```bash
curl --fail-with-body -X POST "$CHATROOM_URL/api/v1/rooms/$ROOM_ID/notifications" \
  -H "Authorization: Bearer $CHATROOM_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: traitement-2026-001' \
  --data '{"title":"Traitement terminé","message":"Le rapport est disponible.","recipients":[12,15],"url":"https://application.example/rapports/123"}'
```

Remplacer `12` et `15` par des identifiants renvoyés par le premier endpoint. Pour notifier tous les membres, envoyer `"recipients":"all"` au lieu du tableau. Le choix des destinataires est obligatoire. L’URL est facultative et doit être HTTP(S), sans identifiants incorporés ; elle n’est pas téléchargée par le serveur.

**Le message est publié dans le salon, donc visible de tous ses membres. Les alertes individuelles sont envoyées uniquement aux destinataires choisis.** Il s’agit des notifications internes et des événements temps réel existants de la chatroom, pas d’un SMS, e-mail ou service de push mobile. Les membres hors ligne retrouvent la notification à leur prochaine connexion. Le contenu `@assistant` d’un appel API ne déclenche pas l’IA ; une utilisation ultérieure par un membre reste soumise au contrôle LinGuard habituel.

Réponse de création (`201`) :

```json
{"roomId":1,"messageId":42,"notifiedUsers":2,"replayed":false}
```

Avec la même `Idempotency-Key` et le même contenu normalisé, une nouvelle requête renvoie `200`, le même `messageId` et `replayed:true`, sans créer de message ni d’alerte supplémentaire. L’ordre des destinataires ne change pas cette comparaison. Une clé réutilisée avec un autre contenu renvoie `409`. La mémoire d’idempotence conserve au plus 2 000 événements par salon, pendant 24 heures au maximum, même après redémarrage. Utiliser une clé d’événement opaque, de 1 à 128 caractères ASCII parmi lettres, chiffres, `.`, `_`, `:`, `-`. Sans clé, chaque POST est un nouvel événement.

## Plafonds et erreurs

Une notification contenant une date propose un ajout au calendrier du salon après confirmation d’un membre. Le champ facultatif **calendarEvents** (1 à 6 éléments, dans le budget JSON de 16 Kio) permet de fournir des dates explicites et des identifiants stables. Voir le [contrat et les exemples](chatroom-notifications-calendrier.md). Les clients existants restent compatibles.

| Ressource | Plafond |
| --- | --- |
| Requêtes de service, lectures incluses | 30/min/token ; 60/min/salon ; 120/min pour le serveur entier |
| Tokens actifs | 10/salon ; 100/serveur |
| Notification JSON | 16 Kio ; titre 160 caractères ; texte 4 000 caractères ; URL 2 000 caractères |
| Destinataires | 1 à 100 membres du même salon ; refus de `all` si le salon dépasse ce plafond |
| Stockage | Admission dans le quota global existant avant publication ; les messages suivent la gestion habituelle du salon |

Les compteurs de débit sont persistés et utilisent des fenêtres d’une minute. Un dépassement renvoie `429` et `Retry-After` en secondes : attendre ce délai avant de réessayer avec la même clé. Les requêtes invalides authentifiées consomment aussi du débit.

| HTTP | Signification |
| --- | --- |
| 400 | JSON, champs ou clé d’idempotence invalides |
| 401 | Token invalide, expiré ou révoqué |
| 403 | Autre salon, salon archivé ou administrateur émetteur inactif |
| 409 | Quota de tokens ou clé d’idempotence déjà utilisée avec un autre contenu |
| 413 | Notification trop volumineuse |
| 422 | Destinataire absent/étranger ou audience hors limites ; aucun envoi partiel |
| 429 | Débit dépassé |
| 507 | Quota de stockage ou réserve disque insuffisants |

## Administration par API

Ces endpoints utilisent le JWT habituel d’un administrateur humain, jamais l’access token de service :

- `GET /api/rooms/{roomId}/api-tokens` : métadonnées des tokens, sans secret ni empreinte.
- `POST /api/rooms/{roomId}/api-tokens` : `{"name":"Mon application","expiresInDays":90}` ; renvoie `token` et `integration` une fois.
- `DELETE /api/rooms/{roomId}/api-tokens/{tokenId}` : révocation immédiate pour les nouveaux appels, réponse `204`.

La migration SQLite est additive et automatique. Aucun paramètre d’environnement ni port supplémentaire n’est requis. Le contrat lisible par les outils est dans `docs/api/notifications.openapi.json`.

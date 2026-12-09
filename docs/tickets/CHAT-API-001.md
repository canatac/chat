# CHAT-API-001 — notification d’un salon depuis une application cliente

L’administrateur crée un token opaque propre à une application et à un salon. Son secret est affiché une seule fois et stocké uniquement sous forme d’empreinte SHA-256. L’application peut lire les noms/identifiants des membres de ce salon et publier un message accompagné d’alertes aux destinataires explicitement choisis. Le message est visible du salon entier ; les alertes ne sont adressées qu’à la liste demandée.

La notification est persistée dans les messages et la boîte de notifications existante, puis diffusée en temps réel. Elle n’exécute pas de commande IA. Les comptes retirés, tokens expirés/révoqués, salons archivés et destinataires étrangers sont refusés. Le token ne donne aucun accès aux messages, documents ou fonctions d’administration. Les quotas de débit et de stockage s’appliquent à toute la VM. L’idempotence est conservée après redémarrage.

Livraison : administration des tokens dans chaque salon, API versionnée, contrat OpenAPI et exemples d’intégration. Voir le [guide API](../chatroom-api-notifications.md).

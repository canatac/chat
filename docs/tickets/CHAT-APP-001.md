# CHAT-APP-001 — générer des mini-apps temporaires dans la chatroom

Objectif : transformer une demande à @assistant en app utilisable et partagée dans le salon, avec une durée de vie contrôlée et sans multiplier les processus sur la VM.

Livraison : site statique à contenu généré, questionnaire et sondage de disponibilités. Les réponses sont persistées en SQLite, cloisonnées par salon et soumises à des droits de consultation/gestion. Un créneau choisi peut alimenter un brouillon de l’agenda ; sa planification reste explicite. Les cartes restent liées aux messages et peuvent être ouvertes depuis l’historique ou le chat latéral.

Le catalogue et les quotas sont partagés par tous les salons, avec une seule génération à la fois. Les données expirées sont purgées automatiquement. Aucun code fourni par le LLM n’est exécuté ; seuls les trois formats déclaratifs validés sont pris en charge dans cette version.

Critères vérifiés : création réelle avant annonce, persistance de la carte, contrôle LinGuard avant fournisseur, réponses privées des questionnaires, droits créateur/admin, impossibilité d’accès depuis un autre salon, HTML sans script exécutable, refus des champs arbitraires, votes sans doublon, absence de réservation implicite, disponibilité exacte du brouillon, suppression et expiration sans réactivation des données.

Voir [le guide de fonctionnement et de mise à jour](../chatroom-mini-apps.md) pour les plafonds et les étapes de validation navigateur.

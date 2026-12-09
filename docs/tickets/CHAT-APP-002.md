# CHAT-APP-002 — importer et tester des sites ZIP temporaires

Demande : charger un site depuis un ZIP dans la chatroom et lancer un serveur web léger pour le tester, avec des limites adaptées à la VM de 2 CPU et 8 Go de RAM.

Livraison : import sans appel LLM, carte persistante dans le salon, sélection du build racine, fichiers HTML/CSS/JavaScript/médias, démarrage et arrêt explicites d’un véritable serveur HTTP local, aperçu isolé et URL de lecture temporaire. Le JavaScript nécessite une activation explicite et s’exécute dans le navigateur. Le serveur ne lance aucune commande fournie par l’archive. Aucun port public ni conteneur supplémentaire n’est nécessaire.

Critères couverts par les tests serveur : imports valides et invalides ; modules, CSS, médias et sous-pages ; fermeture du port au dernier arrêt ; droits par salon et propriétaire d’aperçu ; révocation d’un membre ; suppression et expiration ; CRC ; liens symboliques ; traversées de chemins ; quotas et ratio de compression ; verrou global ; absence de cartes ou de fichiers temporaires après un échec.

Le guide [Sites ZIP](../chatroom-sites-zip.md) décrit les plafonds, la préparation des builds, les étapes de déploiement et la validation navigateur à effectuer sur la VM.

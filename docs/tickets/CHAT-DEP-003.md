# CHAT-DEP-003 — rendre le script d’installation compatible avec le bundle calendrier

L’archive calendrier contient un bundle Git, mais son script d’installation hérité attendait un manifeste de patchs absent. Le point d’entrée détecte désormais le bundle et utilise un installateur adapté, tout en conservant le parcours des anciennes archives.

L’installateur refuse un dépôt modifié ou une opération Git en cours. Il importe les commits et prépare une branche dédiée, en conservant les éventuels commits plus récents par une fusion dans un worktree temporaire. Un conflit interrompt la préparation avant tout changement des fichiers et de la branche active. Aucun push ni déploiement Docker automatique.

Validation exécutée le 11 décembre 2026 :

- Syntaxe Bash des deux scripts vérifiée.
- Quatre tests d’intégration Git réussis : installation de la base, préservation des commits/configuration/données et relance idempotente, refus des modifications locales, conflit sans changement du dépôt actif.
- Le paquet final contient le script, le bundle et les instructions cohérentes.

~~~bash
bash -n deploy/install-chatroom-updates.sh deploy/install-calendar-bundle.sh
python3 -m unittest discover -s tests/deploy -p 'test_calendar_installer.py' -v
~~~

Le code applicatif du calendrier reste inchangé. Ses résultats de tests du 10 décembre sont conservés dans le manifeste de livraison, distincts des vérifications de cet installateur.

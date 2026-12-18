# CHAT-CALL-005 — Suivi des fichiers et transcription des WebM récupérés

## Utiliser la cloche

Ouvrir **Notifications** dans le chat ou dans la fenêtre d’appel. Chaque dépôt compte pour un fichier, y compris pour la personne qui l’a ajouté. Le même élément évolue pendant le traitement. Une mention reste une notification distincte.

| État | Indication |
| --- | --- |
| Envoi, assemblage, analyse ou rédaction | Étape en cours et barre d’activité |
| Transcription | Parties traitées, durée et pourcentage lorsque le total peut être estimé |
| Réussite | Coche verte et accès au fichier ou au document produit |
| Échec | Croix rouge et indication pour reprendre le traitement |

Un traitement reste compté jusqu’à son terme. Le résultat apparaît dans le panneau ouvert ou dans une alerte temporaire. Ouvrir le résultat, choisir **Marquer comme lu** ou **Tout marquer comme lu** pour retirer les résultats consultés du compteur. La lecture se synchronise entre les onglets du même utilisateur. Elle ne modifie pas les notifications des autres participants.

Les dépôts ordinaires sont signalés aux membres du salon. Pour les enregistrements, le suivi inclut les participants de l’appel et les invités autorisés de la réunion planifiée. Les droits sont contrôlés à nouveau à la consultation. Le panneau conserve les 100 derniers résultats par personne et par salon, en plus des opérations en cours. Les dépôts passés ne déclenchent pas une série d’alertes à la mise à jour.

Si l’envoi reste sans nouveau morceau pendant deux minutes après l’arrêt de REC et que l’assemblage n’a pas commencé, la cloche signale une interruption. L’onglet d’origine peut encore envoyer la suite. Voir la [procédure de secours](CHAT-CALL-004.md) pour télécharger une copie privée. Ce délai ne limite pas la durée de l’appel.

## Reprendre une transcription WebM

L’import audio lance la transcription si le service est configuré. Après une erreur, conserver le WebM et sa copie privée. Une fois la mise à jour installée, sélectionner le fichier déjà importé dans **Documents**, puis **Transcrire**. Si un ancien texte existe et doit être remplacé par une nouvelle lecture, choisir **Retranscrire depuis l’audio**. Une nouvelle demande peut être facturée par le fournisseur. Pour réutiliser un TXT existant, [demander le compte rendu de la copie de secours](CHAT-CALL-006.md).

Certains WebM assemblés ont des horodatages répétés aux jonctions. Le décodeur recalcule le temps des échantillons après conversion en mono à 16 kHz. Un flux sans durée dans son en-tête utilise, lorsque possible, la somme des durées des paquets pour estimer l’avancement. La lecture se poursuit jusqu’à la fin effective de la piste. Une erreur de décodage ou une fin prématurée détectée bloque toujours la publication d’un texte partiel.

## Installer après fusion dans master

Attendre la fin des appels et des traitements. Sauvegarder le volume des données et la configuration habituelle. Les tables de suivi sont créées au démarrage du service, sans script de migration manuel.

```bash
(
  set -eu
  cd ~/chat
  test -z "$(git status --porcelain)"
  git switch master
  git pull --ff-only origin master
  test -f server/src/file-notices.ts
  test -f web/src/components/FileNotifications.tsx
  git log -1 --oneline
  docker compose up -d --no-deps --build chat
  docker compose ps chat
)
```

Recharger le navigateur avec **Ctrl + Maj + R** une fois le service disponible. La mise à jour ne relance aucune transcription précédemment échouée.

## Recette

- Avec deux comptes, importer un WebM de plus d’une tranche de traitement. Vérifier que les deux cloches indiquent un seul fichier, y compris après reconnexion.
- Consulter la progression et ouvrir le texte final depuis la cloche. Vérifier que la lecture chez un participant conserve le compteur de l’autre.
- Provoquer une indisponibilité du fournisseur de test. Vérifier la croix rouge et la reprise sur la même carte, sans divulguer les détails du fournisseur.
- Vérifier qu’un membre exclu d’une réunion ne reçoit aucune notification de son enregistrement et qu’une mention reste lisible indépendamment.

```bash
npm run build
npm test
npx playwright test -c playwright.calls.config.ts file-notices.spec.ts recording-recovery.spec.ts meeting-report.spec.ts --project=chromium --project=firefox
```

# Copier et partager dans le salon

## Utilisation

- Sous un message du salon ou du chat latéral, les icônes **Copier** et **Partager** agissent sur son texte. Dans le lecteur, elles s’appliquent au compte rendu, au résumé ou à la transcription en entier.
- **Copier** conserve les titres, le gras, les listes et les tableaux lorsque le navigateur et la destination prennent en charge le texte enrichi. La version en texte brut reste lisible. Le bouton au-dessus d’un extrait copie uniquement le code.
- **Coller du texte**, à côté du trombone, insère le texte à la position du curseur ou remplace la sélection. Le message reste en brouillon. Au-delà des 4 000 caractères autorisés, le texte reste disponible pour modification.
- En cas de refus du navigateur, utilisez la copie manuelle, les raccourcis clavier ou un appui long. L’application lit le presse-papiers uniquement sur demande.

## Coller dans WhatsApp

Sous une réponse de l’assistant ou dans le lecteur d’un compte rendu ou d’un résumé, cliquez sur l’icône WhatsApp **Copier pour WhatsApp**. La coche confirme la copie locale. Ouvrez la conversation WhatsApp de votre choix et collez le texte. Le raccourci ne contacte aucun service et ne déclenche aucun envoi.

La chatroom utilise le Markdown déjà interprété à l’écran, y compris pour les anciens comptes rendus. Les titres passent en gras. Les listes, les citations, les cases à cocher, l’italique, le barré et les extraits de code conservent leur structure. Chaque ligne de tableau devient un groupe de champs pour rester lisible sur téléphone.

Exemple de texte prêt à coller dans WhatsApp

```text
*Revue du projet*

*Décisions*

- Valider le pipeline _vendredi_
- Préparer la démonstration

*Action* : Vérifier la livraison
*Responsable* : Anne
*Échéance* : vendredi
```

Le champ de partage montre les caractères transmis. Le rendu final dépend du client WhatsApp. Le bouton de copie classique reste adapté aux éditeurs de texte enrichi. Les messages des participants et les transcriptions en texte brut restent tels quels.

## Partage externe

1. Cliquez sur **Partager** pour relire et modifier le texte avant de quitter le salon. **Format WhatsApp** est activé si la conversion apporte une mise en forme. Désactivez-le avant la première modification pour retrouver le texte brut.
2. Retirez les éléments confidentiels. Dès la première modification, le choix du format se verrouille pour éviter de rétablir les passages supprimés. L’original reste intact dans le salon.
3. Utilisez **Copier pour WhatsApp** ou choisissez **WhatsApp** pour ouvrir un message prérempli. À l’ouverture du lien, le texte figure dans l’URL transmise à WhatsApp et peut apparaître dans l’historique du navigateur. Vous sélectionnez le destinataire et confirmez l’envoi dans WhatsApp.
4. Sur un appareil compatible, **Autres applications** ouvre le menu de partage du système. La copie, le lien et le partage système utilisent tous le texte relu dans l’aperçu.

Les pièces jointes, le lien du salon, les métadonnées et les liens masqués du rendu Markdown ne sont pas ajoutés au texte. Les URL présentes en clair dans le message restent visibles dans l’aperçu. Vérifiez le contenu avant de quitter le salon. Cette action manuelle ne passe pas par le contrôle des requêtes au modèle IA.

Le lien prérempli est proposé jusqu’à 2 000 caractères après encodage, adresse comprise. C’est un seuil choisi dans la chatroom pour éviter les liens trop longs. Pour un texte plus long, utilisez **Choisir une application** si disponible ou copiez le texte entier et collez-le dans WhatsApp. Le contenu n’est pas raccourci.

## Déploiement après fusion

Depuis le dépôt de la VM, en dehors des appels et des traitements en cours, exécutez les commandes suivantes.

```bash
(
  set -eu
  cd "$HOME/chat"
  test -z "$(git status --porcelain)"
  git switch master
  git pull --ff-only origin master
  test -f web/src/whatsapp.ts
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose logs --tail=80 chat
)
```

Rechargez le navigateur avec Ctrl+Maj+R et ouvrez un compte rendu existant. Vérifiez la présence de **Copier pour WhatsApp** entre les boutons de copie et de partage. Aucun jeton WhatsApp, service supplémentaire ou changement de schéma n’est nécessaire.

## Recette

- Copier un message contenant un tableau dans un brouillon et vérifier les lignes. Remplacer une sélection sans envoyer.
- Comparer le raccourci WhatsApp et le texte du partage depuis le chat et le lecteur. Vérifier les titres, les listes, les tableaux et la dernière ligne.
- Dans l’aperçu, basculer en texte brut puis revenir au format WhatsApp. Retirer une phrase, copier et vérifier que cette phrase reste absente du collage et présente dans le message initial.
- Avec des données fictives, vérifier le texte prérempli dans WhatsApp, puis annuler. Vérifier aussi le parcours de copie manuelle sur un compte rendu long.
- Vérifier le refus du presse-papiers et l’annulation du partage système. Les tests de navigateur interceptent les actions externes pour éviter tout envoi.

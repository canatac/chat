# Copier et partager dans le salon

## Utilisation

- Sous un message du salon ou du chat latéral, les icônes **Copier** et **Partager** agissent sur son texte. Dans le lecteur, elles s’appliquent au compte rendu, au résumé ou à la transcription en entier.
- **Copier** conserve les titres, le gras, les listes et les tableaux lorsque le navigateur et la destination prennent en charge le texte enrichi. La version en texte brut reste lisible. Le bouton au-dessus d’un extrait copie uniquement le code.
- **Coller du texte**, à côté du trombone, insère le texte à la position du curseur ou remplace la sélection. Le message reste en brouillon. Au-delà des 4 000 caractères autorisés, le texte reste disponible pour modification.
- En cas de refus du navigateur, utilisez la copie manuelle, les raccourcis clavier ou un appui long. L’application lit le presse-papiers uniquement sur demande.

## Partage externe

1. Cliquez sur **Partager** pour ouvrir un aperçu modifiable. Retirez les éléments qui doivent rester confidentiels. L’original dans la conversation reste intact.
2. Choisissez **WhatsApp** pour ouvrir un message prérempli. Dès cette action, le texte figure dans l’URL transmise à WhatsApp et peut apparaître dans l’historique du navigateur. Vous sélectionnez le destinataire et confirmez l’envoi dans WhatsApp.
3. Sur un appareil compatible, **Autres applications** ouvre le menu de partage du système. La destination reçoit uniquement le texte de l’aperçu.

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
  test -f web/src/components/ContentActions.tsx
  docker compose up -d --no-deps --build chat
  docker compose ps chat
  docker compose logs --tail=80 chat
)
```

Rechargez le navigateur et ouvrez un compte rendu existant. Les boutons sont disponibles sans régénérer le rapport. Aucun jeton WhatsApp, service supplémentaire ou changement de schéma n’est nécessaire.

## Recette

- Copier un message contenant un tableau dans un brouillon et vérifier les lignes. Remplacer une sélection sans envoyer.
- Ouvrir puis fermer l’aperçu de partage. Vérifier que le message initial reste inchangé.
- Avec des données fictives, vérifier le texte prérempli dans WhatsApp, puis annuler. Vérifier aussi le parcours de copie manuelle sur un compte rendu long.
- Vérifier le refus du presse-papiers et l’annulation du partage système. Les tests de navigateur interceptent les actions externes pour éviter tout envoi.

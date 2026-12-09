# Appels : compatibilité et absence de son

Le signalement concerne la réception : Safari macOS n’entendait pas les autres participants. Le correctif traite un refus de lecture asynchrone mal suivi dans l’interface et la reprise des pistes. Il ne prouve pas rétrospectivement la cause de cet appel précis.

## État de la vérification

| Navigateur | Appel audio/vidéo | Points examinés | Validation réalisée ici |
| --- | --- | --- | --- |
| Chrome / Chromium | API WebRTC standards ; codecs négociés par le moteur | `play()`, lecture interrompue, HTTPS, capture | Chromium 158 : scénario de lecture refusée puis relancée et tests unitaires ; transport RTP non validé |
| Edge | Même famille Chromium | Même parcours et détection de capacités | Version Microsoft Edge à recetter |
| Firefox | API WebRTC standards ; codecs négociés par le moteur | Permissions, lecture, capture, enregistrement choisi dynamiquement | Audit du code et scénario Playwright fourni ; navigateur non exécuté ici |
| Safari macOS | API WebRTC et lecture MediaStream avec règles de lecture automatique | Action utilisateur, promesses de `play()`, retour à l’onglet, pistes tardives | Audit et correctif ; recette Safari sur Mac nécessaire |
| Safari iPhone/iPad | Capacités à détecter sur l’appareil | Lecture inline ; partage d’écran conditionnel | Appareils réels à recetter |

Les API de partage d’écran et d’enregistrement sont indépendantes de la possibilité de participer à un appel. Le conteneur d’enregistrement est choisi avec `MediaRecorder.isTypeSupported()` ; aucun SDP ni codec RTP audio n’est imposé. Safari 18.4 a notamment ajouté l’enregistrement WebM/Opus : il serait incorrect de supposer systématiquement que Safari n’utilise que MP4.

Les tests navigateur ne désactivent pas globalement la politique de lecture automatique. Le test de refus injecte un refus déterministe uniquement sur le lecteur distant, puis autorise la lecture et vérifie la reprise. Les microphones des tests sont des tonalités Web Audio, pas des périphériques physiques. Le scénario RTP à deux participants vérifie aussi des octets audio entrants ; il a été tenté ici mais échoue faute de candidats ICE dans le navigateur disponible. Il n’est pas remplacé par un faux test de transport. Les distributions Firefox/WebKit n’ont pas pu être téléchargées dans cet environnement (accès réseau refusé). WebKit sous Playwright ne constituerait de toute façon pas une certification de Safari/macOS.

## Recette sur les postes

1. Utiliser l’adresse HTTPS de la chatroom. Relever navigateur et version du système.
2. Autoriser le microphone dans les réglages du site et du système. Sur Mac, vérifier aussi la sortie audio active, notamment avec un casque Bluetooth ou un écran externe.
3. Tester Safari ↔ Chrome, Safari ↔ Firefox, Chrome ↔ Firefox et Edge ↔ Chrome, avec parole dans les deux sens.
4. Si « Activer le son » apparaît, cliquer. Un nouveau refus doit laisser ce bouton disponible. « Vérifier le son » distingue lecture interdite, liaison réseau absente et données déjà reçues.
5. Fermer puis rouvrir le panneau d’appel, changer d’onglet, couper/rétablir le micro et faire rejoindre un troisième participant.
6. Vérifier caméra, réception du partage et enregistrement court selon les capacités. Tester deux réseaux distincts : un appel local réussi ne valide pas les traversées de NAT/pare-feu.

Une liaison ICE qui échoue peut nécessiter un serveur TURN correctement configuré et joignable. Un changement de codec ou du bouton audio ne corrige pas ce défaut réseau. Les variables TURN existantes restent celles du déploiement.

## Commandes de validation

```sh
npm run build
npm test
npx playwright install chromium firefox webkit
npx playwright test -c playwright.calls.config.ts
```

Sources primaires : [lecture MediaStream dans WebKit](https://webkit.org/blog/7763/a-closer-look-into-webrtc/), [gestion des refus de lecture](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay), [codecs WebRTC](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/WebRTC_codecs), [MediaRecorder Safari 18.4](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/), [plateformes Playwright](https://playwright.dev/docs/browsers).

# CHAT-CALL-001 / CHAT-AI-001 — appels et assistant du salon

Les enregistrements sont découpés dans le navigateur en segments audio autonomes de 8 secondes avec le STT configuré et de 60 secondes sinon, par défaut, avec un débit cible de 64 kbit/s. Chaque segment est envoyé en flux vers le disque et acquitté avant sa libération côté navigateur. Les renvois du même segment sont idempotents ; un renvoi avec un contenu différent est refusé. Un échec d’envoi reste réessayable tant que l’onglet est ouvert. Un retard supérieur à 32 Mio déclenche l’arrêt de l’enregistrement pour limiter l’accumulation ; l’appel continue. Un événement MediaRecorder retardé par le navigateur peut être plus volumineux que la durée cible.

Le plafond par prise passe à **1 Gio par défaut**, configurable par `RECORDING_MAX_MB` jusqu’à 5000 Mio. Les segments ont un plafond réseau de 64 Mio. Le quota global de données (2 Gio par défaut), la réserve de disque libre (512 Mio), les deux écritures simultanées et les limites CPU/RAM Docker restent applicables. L’assemblage conserve les segments jusqu’à sauvegarde du résultat et nécessite temporairement de la place pour les deux versions. Le quota peut donc être atteint avant le plafond par prise si le stockage contient déjà d’autres fichiers. Le contrôle des champs textuels de 16 Kio reste actif, avec un message qui distingue désormais un champ trop long d’un fichier trop gros.

La transcription traite les segments individuellement, sans retranscrire les segments déjà reconnus. Une seule tâche ffmpeg/STT s’exécute à la fois pour toute la VM. Les fichiers historiques volumineux sont découpés avec un seul segment temporaire, sans conversion intégrale préalable. Le STT conserve le fournisseur configuré ; il peut être distant. Le montage temporaire Docker n’est pas utilisé pour accumuler des heures d’audio.

## Assistant automatique

Le mode automatique est activé au démarrage d’une prise. Un participant à l’appel peut le désactiver avec **Assistant automatique**. Il nécessite une configuration STT et LLM fonctionnelle. Le [volet Direct](tickets/CHAT-CALL-007.md) affiche les derniers passages et le brouillon. Une première synthèse est possible dès 100 caractères de transcription ou dès une réponse écrite avec du texte transcrit. De nouvelles données déclenchent une révision après au moins 40 secondes par défaut. Les interventions dans le chat restent espacées de trois minutes et nécessitent 600 caractères de transcription. Il conserve une synthèse, les décisions et les actions proposées, puis décide si le contexte justifie un commentaire ou une question. Il est explicitement invité à rester silencieux plutôt que de poser une question générique ou déjà traitée. Ces consignes ne garantissent pas l’exactitude d’un modèle ; les propositions restent à valider.

On s’adresse uniquement à **@assistant**, avec complétion au clavier (flèches, Entrée) ou à la souris. Taper **@** propose l’assistant, les membres et le salon entier. Les anciennes commandes IA avec `/`, y compris `/reply`, ne déclenchent plus d’IA. Exemples :

- `@assistant Qui doit confirmer ce budget ?`
- `@assistant Alice confirme le budget vendredi.`
- `@assistant Résume ce document.` avec une pièce jointe ou un document sélectionné.

Les questions de l’assistant et les échanges écrits des participants pendant l’appel sont associés à l’appel. Les réponses par mention précisent le contexte pour les réponses suivantes et le compte rendu. Le contrôle LinGuard s’applique aux requêtes LLM, y compris automatiques. Une défaillance de l’IA ou de LinGuard ne supprime pas l’audio.

Après finalisation de la prise, la transcription cumulée est sauvegardée. Si elle est complète et suffisamment longue et que le mode automatique reste activé, un compte rendu avec décisions, questions et actions à suivre est généré. Responsable et échéance restent « à confirmer » si les participants ne les ont pas précisés. Le document est publié dans le chat et relié à l’appel. Si l’appel est encore en cours, ce compte rendu reste provisoire. Les documents peuvent être régénérés depuis l’espace documentaire ; une réponse ultérieure ne remplace pas silencieusement un compte rendu déjà publié.

## Affichage pendant l’appel

Le premier écran reçu s’ouvre en grand. L’aperçu local reste masqué tant que vous ne choisissez pas **Afficher mon aperçu**. Les autres écrans partagés restent accessibles individuellement ou en mosaïque.

Chaque vidéo ou partage dispose des boutons **Agrandir**, **Zoomer**, **Dézoomer** et **Ajuster**. Le zoom va de 50 à 300 %, avec défilement pour parcourir l’image agrandie. **Retour à la mosaïque** restaure les vignettes.

Le bouton **Plein écran** agrandit l’ensemble de l’appel, chat compris, avec repli sur une fenêtre étendue si le navigateur refuse son API plein écran. Le chat reste à droite sur ordinateur. Sur mobile, il se déploie comme volet latéral superposé. Il peut être rétracté et réouvert sans quitter l’appel ni arrêter le partage. Le brouillon du volet reste monté lorsqu’il est rétracté.

## Mise à jour

Pour la version actuelle, suivre [les instructions du ZIP de correction des appels](chatroom-correctifs-appels.md).

### Ancienne installation par patch

Base du patch : `c5d1e66` (PR 40, accès réseau Tika). Sauvegarder les données selon la procédure habituelle ; les nouvelles tables SQLite sont créées au démarrage.

```sh
cd /root/chat
git am /chemin/vers/chatroom-appels-assistant.patch
```

Dans le `.env` existant, **remplacer l’ancienne valeur 50** pour appliquer le nouveau plafond :

```dotenv
RECORDING_MAX_MB=1024
```

Puis :

```sh
docker compose build chat
docker compose up -d --no-deps --force-recreate chat
```

Actualiser la page. Vérifier un appel à deux participants : lancer REC, attendre au moins un segment, arrêter depuis l’autre participant, puis retrouver l’audio et la transcription. Tester le zoom, la mosaïque, le plein écran et le chat rétractable, y compris sur mobile. Pour l’assistant, tenir une conversation suffisamment longue avec STT/LLM configurés, répondre avec `@assistant`, puis contrôler les décisions et actions du compte rendu.

## Validation et limites

La compilation frontend/backend et les tests serveur sont exécutés. Les tests dédiés couvrent l’ordre des segments, les renvois idempotents, l’assemblage audio réel avec ffmpeg, la finalisation après fin d’appel, un fichier de plus de 50 Mio et le passage de l’assistant par le contrôle préalable au fournisseur. Les tests navigateur MediaRecorder/WebRTC n’ont pas pu être exécutés dans cet environnement : Chromium est absent et son téléchargement échoue. Les interactions réelles plein écran, micro et partage nécessitent donc la vérification à deux navigateurs indiquée ci-dessus.

**Actions de réunion dans Plane** — [Installer le connecteur Community 1.5.1, relier les membres du salon, publier au backlog et préparer un cycle](docs/chatroom-plane.md).

**Suivi STT** — [Voir les envois par micro, configurer le tarif et retrouver le coût dans le compte rendu](docs/tickets/CHAT-CALL-009.md).

**Enregistrement serveur** — [Pistes par participant, départ de l’initiateur, capacité et installation](docs/tickets/CHAT-CALL-008.md).

**Réunion en direct** — [Transcription, compte rendu évolutif, corrections et installation](docs/tickets/CHAT-CALL-007.md).

**Suivi des fichiers dans la cloche** — [Voir la progression, retrouver le résultat et relancer une transcription WebM](docs/tickets/CHAT-CALL-005.md).

**Enregistrement introuvable** — [Récupérer les segments reçus et vérifier la durée sans redémarrage](docs/tickets/CHAT-CALL-004.md).

**Copier et partager** — [Messages, comptes rendus, WhatsApp et partage depuis le téléphone](docs/chatroom-copier-partager.md).

**Déploiement depuis GitHub** — [Mettre à jour la VM après fusion dans master](docs/chatroom-cr-par-date.md#déployer-depuis-github).

**Compte rendu dans le chat** — [Retrouver une réunion par date ou par numéro avec @assistant](docs/chatroom-cr-par-date.md).

**Partages, transcription et comptes rendus** — [Installation, reprise des enregistrements et régénération des anciens comptes rendus](docs/chatroom-correctifs-appels.md).

**Mini-apps temporaires :** demander à `@assistant` de créer un site, un questionnaire ou un sondage de disponibilités. Voir le [guide et la mise à jour](docs/chatroom-mini-apps.md). Les [sites ZIP et leur serveur de test](docs/chatroom-sites-zip.md) s’importent depuis le panneau Mini-apps.

**Appels et assistant :** voir le [guide de mise à jour](docs/chatroom-appels-assistant.md) pour les enregistrements longs, le plein écran, le chat latéral et les mentions `@assistant`. Les anciennes commandes IA avec `/` sont retirées.

**Messages et calendrier :** les dates des notifications et de l’historique de la conversation peuvent alimenter l’agenda du salon après confirmation. Parcours **Agenda → Reprendre l’historique**, corrections et import par lot avec prévention des doublons. Voir le [guide](docs/chatroom-notifications-calendrier.md).

**Mot de passe oublié :** l’administration peut fournir un mot de passe temporaire valable 24 h, avec changement obligatoire avant l’accès au salon. Le compte et ses contenus sont conservés. Voir le [guide et l’installation](docs/chatroom-mots-de-passe-temporaires.md).

# Chat d'équipe

**V2 documentaire :** extraction locale Tika + Tesseract, états d’analyse et quotas communs aux salons, adaptés à 2 CPU / 8 Go. Voir le [guide de mise à jour](docs/chatroom-v2-documents.md).

Messagerie de chatroom unique, minimaliste et **auto-hébergeable**, pensée pour une petite
entreprise qui veut faire tourner la discussion sur **ses propres serveurs** (par ex. une VM
Scaleway), avec une **intégration LLM configurable** : la chatroom profite du modèle de votre
choix pour faire des comptes-rendus de réunion ou proposer des solutions aux problèmes soulevés.

## Mode d'emploi (utilisateur)

**Envoyer un fichier (audio, PDF, doc…) dans la conversation**
1. Bouton **trombone** à gauche de la zone de message → choisir le fichier (le texte saisi sert de légende).
2. Le fichier est posté dans la chat (chip cliquable pour le télécharger/relire) **et** déposé dans
   l'**espace documentaire** (icône **dossier** en haut à droite : recherche, dépôt, téléchargement).
3. **Fichier audio** (`.webm`, `.mp3`, `.wav`…) : il est **transcrit automatiquement** si le STT est
   configuré → la transcription `.txt` apparaît dans l'espace documentaire. Sinon, bouton
   **🎙️ Transcrire** sur la ligne du fichier dans l'espace documentaire.

**Gérer les documents (explorateur de fichiers)** — icône **dossier** en haut à droite :
- **Arborescence** de dossiers/sous-dossiers : bouton *Nouveau dossier*, clic pour entrer dans un dossier,
  fil d'Ariane cliquable en haut, recherche globale dans tous les dossiers.
- Menu **⋮** sur chaque dossier/fichier : *Renommer*, *Déplacer…* (sélecteur d'arborescence, anti-cycle),
  *Supprimer* (dossier : case « récursif » si non vide, avec compteurs), *Télécharger*, *Transcrire* (audio),
  *Résumé / Compte-rendu* (transcription), *Détails & historique*.
- **Métadonnées** : auteur, date/heure de création **et de dernière modification**, taille, type, dossier courant.
- **Journal de modifications** (table `file_events`, append-only) : déposer / renommer / déplacer / supprimer /
  transcrire / dériver un fichier, créer / renommer / déplacer / supprimer un dossier — avec qui, quoi, quand.
  Consultable par fichier (⋮ → *Détails & historique*) et via `GET /api/events`.
- Les modifications sont **diffusées en temps réel** (`{type:"docsChanged"}` sur le WebSocket) : l'explorateur
  des autres membres se rafraîchit tout seul.

**Télécharger et résumer un média distant (émission radio, podcast…)**
- Colle simplement le lien dans la chat (ex. un `.m4a` de 1 h) → il est téléchargé automatiquement, ou
  utilise la commande **`@assistant importe <url> [titre]`**. Le bot poste un récap : média original déposé,
  transcription (STT), copie **webm/opus** (archivage léger, via ffmpeg), et **compte-rendu** généré par le LLM.
- Garde-fous : `LINK_FETCH_ALLOWED_DOMAINS` (liste blanche de domaines, `*.` supporté), IP privées/localhost
  bloquées (anti-SSRF), plafond `MAX_LINK_FETCH_MB` (50 Mio par défaut).

**Démarrer / rejoindre un appel (audio + caméra optionnelle + partage d'écran)**
1. Bouton **📞 téléphone** en haut → « Démarrer l'appel » (titre optionnel). Les autres voient une
   pastille rouge sur le 📞 et peuvent « Rejoindre l'appel ».
2. Dans l'appel : micro on/off, **📷 caméra** (optionnelle), **🖥️ partage d'écran**, **REC**
   (enregistrement audio partagé, pastille `REC serveur · 2/2 micros` pour deux pistes reçues), « Quitter l'appel » ou « Terminer l'appel » (pour tout le monde).

3. **Direct** ouvre la transcription et le compte rendu pendant REC. Cliquez sur un horaire pour relire la source, ou sur le crayon pour corriger une décision ou prendre une action. Le volet reste disponible pendant un partage.

> **Appels depuis un téléphone / entre réseaux différents (4G ↔ box)** : le serveur **TURN (coturn)**
> tourne dans `docker-compose`. Réglage obligatoire dans le `.env` de la VM :
> `TURN_EXTERNAL_IP=<IP publique de la VM>`, `TURN_URLS=turn:<IP publique>:3478`,
> `TURN_USERNAME` / `TURN_CREDENTIAL`. Security group Scaleway : ouvrir **UDP 3478** et **UDP 49160-49200**.
> Sans TURN, la signalisation passe (la session « démarre ») mais **aucun média ne circule** (pas de son ni
> d'image) entre deux réseaux NAT différents — symptôme classique.
> **iOS** : Safari iPhone/iPad ne supporte pas `getDisplayMedia` → partage d'écran impossible depuis un iPhone
> (message explicite affiché) ; PC ou Android requis pour partager son écran. Caméra et audio OK sur iOS.
> **Contexte sécurisé requis** : micro/caméra/écran exigent HTTPS (`https://…`) ou `http://localhost`
> (tunnel SSH `ssh -L 4000:127.0.0.1:4000 root@<IP>`).

**Enregistrer → transcrire → archiver → résumer → relire**
1. REC pendant l'appel, second clic pour arrêter (tout participant peut arrêter) : l'audio est envoyé au serveur, posté dans la chat
   et déposé dans l'espace documentaire (lié à l'appel).
2. Si le STT est configuré, la **transcription brute** est déposée automatiquement dans l'espace
   documentaire (et indexée par le RAG : interrogeable avec `@assistant`).
3. Sur la ligne de la transcription dans l'espace documentaire : icônes **Résumé** et
   **Compte-rendu** → génèrent un fichier `.md` déposé à son tour (coût tracé dans le dashboard admin).
4. Relire : bouton **télécharger** sur n'importe quel fichier de l'espace documentaire.

**Planifier un appel dans l’agenda**

1. Ouvre **Agenda** puis **Planifier**. Indique le début, la durée prévue, l’ordre du jour et les membres à inviter. L’organisateur figure automatiquement parmi les participants.
2. Les invités retrouvent les demandes en attente dans **Invitations** et peuvent accepter, refuser ou répondre « Peut-être ». Un changement de date, d’heure ou de durée leur demande de confirmer à nouveau.
3. **Suggérer des créneaux** tient compte des invitations du salon et des réponses. **Exporter en .ics** permet d’ajouter la réunion à un calendrier externe.
4. Ouvre l’appel depuis sa fiche pour y rattacher l’enregistrement, la transcription et le compte rendu. À partir d’une transcription, **Générer le compte rendu** utilise le LLM configuré. **Lire le compte rendu** ouvre le document dans la fiche.

**Gérer les participants et les contacts**

- Dans la fiche de la réunion ou la fenêtre de l’appel, l’organisateur et l’administration du salon peuvent ouvrir **Gérer les participants**. Recherche un contact par alias et ajoute-le. Si l’appel est en cours, le membre connecté reçoit un bouton pour l’ouvrir.
- **Retirer** déconnecte le participant d’un appel en cours et retire son invitation à cette réunion. Il reste dans les contacts du salon. Les autres invités conservent leurs réponses et l’historique des présences est conservé.
- Les administrateurs peuvent inviter un nouveau contact par e-mail depuis cette fenêtre. Copie et transmets le lien à usage unique. Quand la personne rejoint le salon, elle est ajoutée aux réunions auxquelles le lien était rattaché. Elle peut y répondre depuis **Agenda → Invitations**.
- Dans **Membres**, recherche un contact par alias. **Gérer les contacts** ouvre l’administration pour modifier l’alias, l’e-mail ou l’avatar, renouveler ou révoquer une invitation et retirer un membre du salon. Renouveler un lien invalide l’ancien lien et conserve ses réunions associées.

L’assistant de l’agenda utilise le `LLM_MODEL` du salon. Dans le chat, `panneau Agenda` ouvre le panneau et `panneau Agenda <demande>` y affiche la réponse en privé.

- `panneau Agenda Planifie une revue avec Camille demain à 14 h pendant 45 minutes. Ordre du jour : démo et décisions.` ouvre un brouillon à valider.
- `panneau Agenda Combien de réunions ai-je eues avec Camille ce mois-ci ?` compte les réunions réellement tenues avec cette personne.
- `panneau Agenda Ai-je un compte rendu pour la réunion du 16 novembre 2026 ?` indique les comptes rendus disponibles et permet d’ouvrir les réunions correspondantes.

## Fonctionnalités

- Salons privés en **temps réel** (WebSocket), interface **Material UI** responsive
- **Présence** : pastilles des membres en haut à droite (vert = en ligne, gris = hors ligne), avec détail au clic
- Création d’un salon privé depuis l’accueil, invitations individuelles et gestion des profils
- Connexion par e-mail et mot de passe, avec reprise des identifiants historiques (bcrypt et JWT)
- Historique persistant en **SQLite**, avec une base et un répertoire de fichiers par salon
- **Fichiers** : pièce jointe à n'importe quel message (bouton trombone) + **espace documentaire façon explorateur**
  (dossiers/sous-dossiers, renommer, déplacer, supprimer, métadonnées, journal de modifications, recherche).
  Les fichiers texte/PDF sont indexés automatiquement, les fichiers audio transcrits (STT)
- **@assistant importe** : médias distants (émissions radio…) téléchargés, transcrits, CR auto, copie webm
- **RAG** : `@assistant` et `@assistant Propose des solutions` fouillent les documents déposés et citent leurs sources
- **Statistiques du salon** (admin et superadmin) : volume de tokens
  (entrée/sortie/total), **estimation du coût** en USD, activité par jour/commande/modèle, volumétrie
  messages/membres/documents/appels
- **Appels d'équipe** (bouton téléphone en haut) : WebRTC en mesh, audio + caméra optionnelle + partage
  d'écran, enregistrement partagé (REC synchronisé), TURN coturn pour les appels cross-réseaux
- **Transcription des appels et notes vocales** : transcription brute déposée automatiquement dans
  l'espace documentaire — indexée par le RAG ; boutons **Résumé** et **Compte-rendu** (LLM) sur chaque
  transcription
- **VPN WireGuard** intégré pour donner au PC et au téléphone une IP fixe (filtrage par IP possible)
- **Commandes LLM** dans la chatroom et assistant privé de l’agenda
- **Markdown** : titres, gras, listes, citations, tableaux et code dans les réponses de l’assistant et les comptes rendus, y compris les messages historiques. Sur mobile, les tableaux et blocs de code défilent horizontalement. Le HTML est ignoré et les images sont proposées sous forme de liens.

| Commande | Effet |
| --- | --- |
| `@assistant Résume [n]` | Compte-rendu des `n` derniers messages (50 par défaut) : thèmes, décisions, actions à suivre, questions ouvertes |
| `@assistant Propose des solutions <problème>` | 2 à 4 pistes de solution concrètes pour un problème soulevé dans la chatroom |
| `@assistant <question>` | Réponse à une question, en s'appuyant sur la chatroom **et les documents déposés (RAG)** |
| `@assistant importe <url> [titre]` | Télécharge le média, le transcrit (STT), génère un CR, archive une copie webm (ffmpeg) |
| `panneau Agenda [demande]` | Ouvre l’agenda, prépare un brouillon ou affiche une recherche dans le salon |
| `@assistant aide` | Liste des commandes |

## Stack

- **Backend** : Node.js 22 + TypeScript, Express (REST), `ws` (WebSocket), `node:sqlite`, `bcryptjs`, `jsonwebtoken`, `multer` (upload), `ffmpeg` (transcodage webm)
- **Frontend** : React 18 + Vite + TypeScript + Material UI (`@mui/material`) + WebRTC natif (appels mesh)
- **Déploiement** : conteneurs Docker (`chat` + `coturn` TURN + `wireguard` VPN + `caddy` optionnel HTTPS), volume `chat-data` pour les données

## Configuration du LLM

Le backend utilise le service local LinGuard sur l’hôte Linux avant les envois
de textes à l’IA. Pour le raccordement Docker et les politiques de détection,
consulter le [guide MaelGard](server/src/security/README.md).

En cas de détection, le dialogue indique si les données viennent de la question,
de l’historique ou des documents. Lorsque la politique autorise le choix
utilisateur, **Mémoriser ce masquage** évite de confirmer à nouveau les mêmes
données pour ses prochaines demandes dans le salon. **Mes masquages** permet
d’oublier ce choix. LinGuard continue de contrôler chaque envoi et les originaux
restent consultables dans la chatroom.

Tout se configure par variables d'environnement (voir `.env.example`). Aucune dépendance à un
fournisseur précis : choisissez le vôtre.

| Fournisseur | `LLM_PROVIDER` | `LLM_BASE_URL` (défaut) | `LLM_API_KEY` | Exemple de `LLM_MODEL` |
| --- | --- | --- | --- | --- |
| OpenAI | `openai` (ou `openai-compatible`) | `https://api.openai.com/v1` | oui | `gpt-4o-mini` |
| Anthropic | `anthropic` | `https://api.anthropic.com` | oui | `claude-sonnet-4-5` |
| Mistral AI | `mistral` | `https://api.mistral.ai/v1` | oui | `mistral-small-latest` |
| OpenRouter | `openrouter` | `https://openrouter.ai/api/v1` | oui | `openai/gpt-4o-mini` |
| Groq | `groq` | `https://api.groq.com/openai/v1` | oui | `llama-3.3-70b-versatile` |
| Ollama (local, gratuit) | `ollama` | `http://127.0.0.1:11434/v1` | non | `llama3.2` |
| Autre compatible OpenAI (vLLM, LM Studio…) | `openai-compatible` | **votre URL** (requis) | selon le serveur | votre modèle |

Autres variables : `LLM_TEMPERATURE` (0.4), `LLM_MAX_TOKENS` (1024), `LLM_CONTEXT_MESSAGES`
(nombre de messages envoyés comme contexte au LLM, 50).

### Salons et administration

| Rôle | Accès |
| --- | --- |
| Superadmin | Tous les salons et leurs statistiques. Création, renommage, archivage, réactivation et gestion des membres. Peut inviter un admin dans un salon. |
| Admin | Administration de son salon depuis **Compte → Administration**. Renommage, invitations de membres, modification des profils et retrait des membres. Peut consulter les statistiques de son salon. |
| Membre | Conversation, appels et documents de son salon. |

**Créer un compte** sur la page d’accueil crée un salon privé et attribue le rôle d’admin
au titulaire du compte. Un invité ouvre le lien transmis par l’admin, choisit un alias et
un mot de passe, puis rejoint le salon associé à l’invitation. Le lien expire après sept jours,
il est révocable et utilisable une seule fois. Transmettez-le directement à son destinataire.
L’admin peut modifier l’e-mail, l’alias ou l’avatar. Le retrait d’un membre révoque sa session
et conserve les messages et fichiers dont il est l’auteur.

Pour une installation existante, indiquer dans `.env` les identifiants de connexion à
promouvoir avec `SUPERADMIN_NAMES`. Utiliser l’identifiant historique avec sa casse exacte
ou, pour un compte créé par e-mail, l’adresse utilisée lors de sa création. Sur une installation
neuve, `SUPERADMIN_PASSWORD` permet d’initialiser le premier identifiant configuré.
Cette variable ne change pas le mot de passe d’un compte existant et peut être retirée après
l’initialisation. L’inscription publique ne peut pas utiliser un identifiant réservé au superadmin.

Avant la mise à jour, sauvegarder le volume `chat-data` en entier. Le premier démarrage
crée `directory.db` dans ce même volume, importe les comptes et applique `ADMIN_NAMES`
aux admins du salon historique. Les anciens identifiants, le salon « Chat d'équipe »,
`chat.db` et `uploads/` sont conservés. Chaque nouveau salon utilise
`rooms/<id>/chat.db` et `rooms/<id>/uploads/`. Un compte ordinaire appartient à un salon.
L’archivage suspend l’accès et révoque les invitations en attente. La réactivation rend les
données du salon accessibles à ses membres. Les futurs comptes, profils et invitations
sont gérés dans l’annuaire SQLite.

Les statistiques LLM utilisent les prix par modèle intégrés. Les variables
`LLM_INPUT_PRICE_PER_1M` et `LLM_OUTPUT_PRICE_PER_1M` permettent de spécifier des prix.
Les commandes, modèles, tokens, coûts estimés et erreurs sont enregistrés par salon.

### VPN WireGuard (IP fixe pour le PC et le téléphone)

Un service `wireguard` (image `linuxserver/wireguard`) tourne dans `docker-compose` :

```bash
# .env : WG_SERVERURL=chat.tonentreprise.fr   (ou IP publique ; auto = détection)
docker compose up -d --build
# récupérer la config du téléphone (QR code à scanner avec l'app WireGuard iOS/Android) :
docker compose logs wireguard
# ou dans le volume : wg-config/peer_telephone/peer_telephone.conf (+ .png)
```

- Réseau du tunnel : `10.66.66.0/24` (PC = 10.66.66.2, téléphone = 10.66.66.3, VM = 10.66.66.1), `ALLOWEDIPS=0.0.0.0/0` (tunnel complet : tout le trafic du téléphone sort par la VM).
- **Security group** : ouvrir **UDP 51820** à 0.0.0.0/0 (le handshake WG doit être joignable de partout). Le trafic HTTPS du téléphone vers la VM arrive ensuite par l'interface `wg0` : il n'est **pas** re-filtré par le security group, donc la règle TCP 443 peut rester limitée à l'IP publique de ton PC (/32) — le téléphone y accède quand même via le VPN.
- Garder TCP 80 ouvert à tous pour le renouvellement Let's Encrypt (défi HTTP-01 de Caddy).

### Appels, enregistrement et transcription (STT)

- L’appel WebRTC fonctionne en **pair-à-pair**. Le WebSocket transporte la signalisation, l’état de l’appel et, pendant REC serveur, une copie de chaque micro local. Le partage d’écran et la vidéo restent hors de l’enregistrement.
  Cette architecture convient à environ 5 ou 6 participants.
  Au-delà, prévoir un SFU (LiveKit, mediasoup, Jitsi). Le partage d'écran utilise `getDisplayMedia`.
- **ICE** : `GET /api/rtc-config` renvoie les serveurs ICE (STUN public + TURN coturn si `TURN_URLS` est défini).
  Le TURN est **indispensable** pour les appels entre réseaux différents (mobile 4G/5G ↔ box) : sans lui,
  pas de média (son/image) même si la session démarre. `coturn` est déployé par `docker-compose`
  (ports UDP 3478 + 49160-49200 à ouvrir dans le security group Scaleway).
- **REC serveur** continue si la personne qui l’a lancé quitte l’appel. Un participant présent peut l’arrêter. Le serveur finalise le WebM au dernier départ et garde les pistes privées pour la transcription jusqu’à la suppression du WebM. Chaque navigateur fournit uniquement son propre micro. Vérifiez le compteur de pistes au démarrage.
- Les clients historiques et le réglage `CALL_RECORDING_MODE=browser` utilisent le mélange MediaRecorder dans l’onglet d’origine. Gardez cet onglet ouvert jusqu’à la fin du transfert si l’interface indique ce mode.
- Transcription via un provider **OpenAI-compatible** (`/audio/transcriptions`) — **m4a/mp3/webm acceptés
  directement, pas besoin de convertir en webm pour transcrire** :

| Fournisseur | `STT_PROVIDER` | `STT_BASE_URL` | `STT_MODEL` |
| --- | --- | --- | --- |
| OpenAI | `openai` | `https://api.openai.com/v1` | `whisper-1` |
| Groq (économique) | `groq` | `https://api.groq.com/openai/v1` | `whisper-large-v3` |
| **Scaleway Model-as-a-Service** (données hébergées à Paris, 0,003 €/min audio) | `openai-compatible` | `https://api.scaleway.ai/v1` | `whisper-large-v3` |
| Whisper local (données 100 % chez vous) | `openai-compatible` | `http://127.0.0.1:9000/v1` | selon votre serveur |

Configuration Scaleway (clé secrète IAM, console Scaleway → IAM → API Keys) :

```bash
STT_PROVIDER=openai-compatible
STT_BASE_URL=https://api.scaleway.ai/v1
STT_API_KEY=<SCW_SECRET_KEY>
STT_MODEL=whisper-large-v3
STT_LANGUAGE=fr
STT_COST_PER_AUDIO_MIN=0.0032   # Exemple en USD/min audio, à remplacer par votre tarif
```

Dès **REC**, ouvrez **Suivi STT** pour voir les envois par micro. Le serveur additionne les durées transcrites,
y compris celles des micros simultanés. Il reprend le coût estimé de la prise dans le compte rendu.
`STT_COST_PER_AUDIO_MIN` est le tarif en USD par minute audio utilisé aussi dans le tableau de bord.
Vide ou absent, il laisse le tarif inconnu. La valeur `0` déclare explicitement un coût nul à la minute.
[Installation et vérification du calcul](docs/tickets/CHAT-CALL-009.md).

`STT_API_KEY` sinon `LLM_API_KEY` est réutilisée ; `STT_LANGUAGE=fr` pour forcer la langue.
Tout fichier audio déposé (note vocale, enregistrement d'appel, média téléchargé via `@assistant importe`) est transcrit
automatiquement si le STT est configuré ; sinon `POST /api/files/:id/transcribe` (bouton 🎙️ dans l'espace documentaire).

> **Dépannage « STT non configuré » alors que le `.env` contient `STT_*`** : le `.env` est monté en lecture
> seule dans le conteneur et **relu à chaque démarrage de l'app**. Après modification du `.env` :
> ```bash
> docker compose restart chat
> docker compose logs chat | grep '\[config\]'
> ```
> la log doit afficher `[config] STT : configuré (...)`. Sinon, vérifiez que les lignes `STT_*` ne sont
> pas commentées (`#`) dans le `.env`.

Les dépôts audio dans le chat et les documents acceptent **128 Mio** par défaut (`MAX_AUDIO_UPLOAD_MB`).
La limite documentaire reste à 10 Mio. Un WebM audio, y compris déclaré `video/webm`, passe par la transcription.
Les pistes longues ou trop lourdes sont décodées jusqu’à la fin et traitées en morceaux successifs de dix minutes
au plus (`STT_CHUNK_MINUTES`) avec une limite de 24 Mio par requête par défaut (`STT_MAX_FILE_MB`).

**Transcrire** ouvre la version existante ou reprend les parties en échec.
**Retranscrire depuis l’audio** demande une nouvelle lecture potentiellement facturée et conserve la version antérieure.
La progression indique la durée traitée et les parties terminées, y compris après un rechargement du navigateur.
Voir le [guide de mise à jour et de vérification des transcriptions](docs/chatroom-retranscription-webm.md).

La transcription brute est déposée automatiquement dans l'espace documentaire (indexée RAG) ; les boutons
**Résumé** / **Compte-rendu** de l'espace documentaire appellent le LLM configuré (`POST /api/files/:id/derive`).

### @assistant importe : médias distants (émissions radio, podcasts)

`@assistant importe <url> [titre]` (ou juste coller le lien média seul) :
1. Le serveur télécharge le fichier (plafond `MAX_LINK_FETCH_MB`, anti-SSRF : `LINK_FETCH_ALLOWED_DOMAINS`,
   IP privées bloquées) et le dépose dans l'espace documentaire, attaché au message.
2. S'il est audio (m4a, mp3, webm…) : **transcription directe** via le STT (pas besoin de convertir en webm),
   puis **compte-rendu** généré par le LLM si configuré.
3. Si `ffmpeg` est présent (installé dans l'image Docker) : une **copie webm/opus 64k** est produite pour
   l'archivage léger (1 h de m4a ≈ 60-90 Mo → ~30 Mo en webm).
4. Le bot poste un récap dans la chat avec les noms des fichiers créés (tous dans l'espace documentaire, indexés RAG).

Pendant l'opération, le bot poste des **indicateurs d'avancement** dans la chat (utile pour les gros médias,
1 h ≈ plusieurs minutes) : `⬇️ Téléchargement… X Mo (Y %)`, `⚙️ Compression 16 kHz mono…`,
`🎙️ Transcription : segment i/N OK…`. En cas d'échec, il poste l'erreur réelle (HTTP …).

Coût indicatif pour 1 h d'émission (Scaleway) : transcription 0,003 €/min ≈ **0,18 €** + CR LLM (quelques
centimes selon le modèle), tracé dans le dashboard admin.

### RAG sur les documents

Les fichiers déposés (`.txt`, `.md`, `.csv`, `.json`, `.html`, `.pdf`) sont découpés en passages
(`RAG_CHUNK_SIZE`, ~1200 caractères) et indexés dans `doc_chunks`. `@assistant` et `@assistant Propose des solutions` retrouvent les
`RAG_TOP_K` passages les plus pertinents (recherche lexicale, sans appel d'embeddings donc **sans coût
LLM supplémentaire**) et les injectent dans le prompt avec citation du document.

Exemple Ollama sur la même VM (gratuit, données chez vous) :

```bash
LLM_PROVIDER=ollama
LLM_BASE_URL=http://127.0.0.1:11434/v1
LLM_MODEL=llama3.2
```

Sans `LLM_MODEL`, l'appli fonctionne normalement ; les commandes LLM répondent que le LLM n'est pas configuré.

## Développement local

```bash
npm install
npm run dev:server   # API + WebSocket sur http://localhost:4000
npm run dev:web      # UI sur http://localhost:5173 (proxy /api et /ws vers :4000)
npm test             # tests du serveur (node:test)
```

Build de production local (le serveur sert alors l'UI sur le même port) :

```bash
npm run build
npm start            # http://localhost:4000
```

## Déploiement sur une VM Scaleway

1. **Créer l'instance** : console Scaleway → Compute → Instances → *Créer une instance*
   (ex. `DEV1-S`, image Ubuntu 24.04 LTS). Noter l'IP publique.
2. **Security group** : autoriser en entrée
   - TCP **22** (SSH) ← IP publique de ton PC en /32 uniquement
   - TCP **80** ← 0.0.0.0/0 (renouvellement Let's Encrypt, défi HTTP-01)
   - TCP **443** ← IP publique de ton PC en /32 (le téléphone passe par le VPN WireGuard, voir ci-dessus)
   - **UDP 51820** ← 0.0.0.0/0 (handshake WireGuard)
   - **UDP 3478** et **UDP 49160-49200** ← 0.0.0.0/0 (TURN coturn, appels WebRTC cross-réseaux)
   - tout le reste : DROP
   (procédure de switch mode test/prod : `deploy/security-groups.md`)
3. **Se connecter** : `ssh root@<IP_PUBLIQUE>`.
4. **Installer Docker** :
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
5. **Récupérer le code** :
   ```bash
   git clone https://github.com/canatac/chat.git && cd chat
   cp .env.example .env
   ```
6. **Configurer `.env`** : `JWT_SECRET=$(openssl rand -hex 32)`, `SUPERADMIN_NAMES`, `WG_SERVERURL=<domaine ou IP publique>`,
   `TURN_EXTERNAL_IP=<IP publique>`, `TURN_URLS=turn:<IP publique>:3478`, `TURN_USERNAME`, `TURN_CREDENTIAL`,
   `LINK_FETCH_ALLOWED_DOMAINS=proxycast.radiofrance.fr,...`, puis `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `STT_*`.
7. **Lancer** :
   ```bash
   docker compose up -d --build
   ```
8. **HTTPS (requis pour micro/caméra/écran côté navigateur)** : DNS `chat.tonentreprise.fr` → IP de la VM,
   `DOMAIN=chat.tonentreprise.fr` dans `.env`, puis :
   ```bash
   docker compose --profile https up -d
   ```
   Caddy obtient automatiquement un certificat Let's Encrypt. Sur le port 80, Caddy ne sert **que** la
   redirection 301 vers HTTPS + le défi ACME (`deploy/Caddyfile`) — jamais l'app en clair.
9. **Mises à jour** :
   ```bash
   git pull && docker compose up -d --build
   ```
   Après une **modification du `.env`**, redémarrer le conteneur pour que l'app relise le fichier
   (monté en lecture seule dans le conteneur) :
   ```bash
   docker compose restart chat
   docker compose logs chat | grep '\[config\]'   # contrôle : STT/LLM vus par l'app
   ```
   (`up -d` seul peut laisser l'ancien conteneur tourner avec l'ancien `.env` si l'image n'a pas changé —
   c'est le piège classique « STT non configuré » alors que le `.env` est bon.)
10. **Sauvegarde** : base + fichiers + config WireGuard dans les volumes Docker :
    ```bash
    docker run --rm -v chat_chat-data:/data -v chat_wg-config:/wg -v "$(pwd)":/backup alpine \
      sh -c 'tar czf /backup/chat-data-$(date +%F).tgz -C /data . && tar czf /backup/wg-config-$(date +%F).tgz -C /wg .'
    ```

## API

### REST (Bearer token)

Les ressources du salon utilisent l’en-tête `X-Chat-Room: <id>`. En son absence,
le serveur utilise le salon du compte ou le premier salon actif disponible pour le superadmin.
Le serveur vérifie l’accès au salon à chaque requête.

- `POST /api/auth/register` `{name, email, password, roomName?}` → `{token, user, roomId, rooms}`
- `POST /api/auth/login` `{name, password}` → même réponse, avec l’adresse e-mail ou l’identifiant dans `name`
- `POST /api/auth/invitations/preview` `{token}` → `{room, email, expiresAt}`
- `POST /api/auth/invitations/accept` `{token, alias, password}` → session dans le salon de l’invitation
- `GET /api/me` → `{user, roomId, rooms}` (avec `user.role`)
- `GET /api/rooms` → salons visibles
- `POST /api/rooms` `{name}` et `PUT /api/rooms/:roomId/archive` `{archived}` → opérations superadmin
- `PATCH /api/rooms/:roomId` `{name}` → renommage
- `GET /api/rooms/:roomId/members`, `PATCH /api/rooms/:roomId/members/:memberId` `{alias?, email?, avatar?}` et `DELETE /api/rooms/:roomId/members/:memberId` → gestion des membres
- `GET /api/rooms/:roomId/invitations`, `POST /api/rooms/:roomId/invitations` `{email, role?}` et `DELETE /api/rooms/:roomId/invitations/:invitationId` → gestion des invitations
- `GET /api/users` → `{users: [...]}` (avec `online`)
- `GET /api/rtc-config` → `{iceServers: [...]}` (STUN + TURN) pour les appels WebRTC
- `GET /api/messages?limit=50&before=<id>` → `{messages: [...]}` (ordre chronologique, avec `files`)
- `POST /api/messages` `{content}` → `{message}`
- `@Alias` mentionne un membre et `@room` mentionne tous les membres du salon. La saisie propose les alias, y compris ceux qui contiennent des espaces. La cloche affiche les mentions non lues et permet d’ouvrir le message associé. L’historique est conservé pour les destinataires hors ligne.
- Les alertes système s’activent depuis la cloche dans un navigateur compatible en HTTPS. Le service worker affiche ces alertes pour les mentions reçues lorsque le chat est ouvert en arrière-plan. L’alerte affiche l’auteur de la mention et le nom du salon.
- `GET /api/notifications?before=<id>&limit=<n>` liste les notifications du compte dans le salon. `GET /api/notifications/:id` ouvre une notification du compte. `PATCH /api/notifications/read` accepte `{id}` ou `{through}` pour marquer les notifications jusqu’à cet identifiant comme lues.
- `POST /api/files` (multipart : `file`, `message?`, `post=true|false`, `folderId?`) → `{file, message?}` — **fichier audio transcrit automatiquement si STT configuré**
- `POST /api/files/group` crée un dossier nommé `name` à l’emplacement de `targetId` et y place les deux fichiers. Fournir `sourceId` en JSON ou joindre `file` avec `name` et `targetId` en multipart. La création et le déplacement des fichiers sont atomiques.
- `GET /api/files?limit=&before=&query=&folder=root|<id>` → `{files: [...], nextBefore}`. Le tri explicite utilise `sort=name|date|size` et `direction=asc|desc`. Avec ce tri, passer `nextBefore` comme `before` pour charger la suite. `name` filtre par texte contenu dans le nom. `activityFrom` (inclus) et `activityBefore` (exclu) délimitent la période en millisecondes. `minBytes` et `maxBytes` bornent la taille, valeurs limites comprises. Ces critères se combinent avec `folder` et `query`.
- `GET /api/files/:id` → détail (métadonnées + `folderPath` + `history`)
- `GET /api/files?select=all` renvoie `{fileIds, folderIds}` avec les mêmes critères que la liste et sans pagination. Les dossiers apparaissent dans la sélection en parcourant un dossier sans filtre de fichiers ni recherche.
- `POST /api/documents/batch` reçoit `{action, fileIds, folderIds}` et renvoie `{files, folders}`. Pour `action: "move"`, fournir `destination` (identifiant ou `null` pour la racine). `action: "delete"` supprime les dossiers sélectionnés avec leur contenu. Les modifications et leur journal sont enregistrés dans une transaction.
- Lors d’un déplacement, une réponse `409` avec `conflicts` permet de renvoyer la sélection avec `decisions`. Chaque décision identifie la source par `kind` et `id`, puis donne `action` (`skip`, `rename` avec `name`, ou `replace` avec le `replaceToken` reçu dans `token`). La réponse finale indique `skipped` si des éléments ont été ignorés. Remplacer un dossier supprime celui de destination et son contenu.
- `PATCH /api/files/:id` `{name?|folderId?}` → renommer / déplacer (409 si nom déjà pris dans le dossier cible)
- `DELETE /api/files/:id` → supprime le fichier (disque + chunks + entrée)
- `GET /api/folders` → `{folders: [...]}` (arbre aplati avec `parentId`)
- `POST /api/folders` `{name, parentId?}` / `PATCH /api/folders/:id` `{name?|parentId?}` / `DELETE /api/folders/:id?recursive=1`
- `GET /api/events?fileId=&folderId=&limit=` → journal de modifications
- `GET /api/files/:id/download` → téléchargement
- `POST /api/files/:id/transcribe` → transcrit un fichier audio (STT)
- `POST /api/files/:id/derive` `{kind: "resume"|"cr"}` → résumé / CR (LLM) déposé dans l'espace documentaire
- `GET /api/calls/active`, `POST /api/calls/start|join|leave|end` → cycle de vie de l'appel
- `POST /api/calls/:id/recording/start` avec `{"mode":"server"}` → lire `call.recording.mode` et `recordingId`. Sans mode, le protocole navigateur historique reste disponible.
- `POST /api/calls/:id/recording/stop` avec `{"recordingId":"…"}` → arrêter la prise désignée. L’assemblage serveur continue en arrière-plan.
- `POST /api/calls/:id/recording` (multipart `file`) → enregistre l'appel + transcription STT automatique
- `GET /api/admin/stats` → statistiques LLM + appels (admin uniquement)

### WebSocket `/ws?token=<jwt>&room=<id>`

- Client → serveur : `{type: "message", content}`, `{type: "history", before?, limit?}`,
  `{type: "signal", to, data}` (relayé vers l'utilisateur `to`, pour WebRTC)
- Serveur → client : `{type: "hello", user}`, `{type: "message", message}`, `{type: "history", messages}`, `{type: "presence", online: [ids]}`, `{type: "call", call}`,
  `{type: "signal", from, data}`, `{type: "docsChanged"}`, `{type: "membersChanged"}`

## Structure du projet

```
server/   API REST + WebSocket, SQLite, upload, appels, RAG, STT, @assistant importe, explorateur de documents (folders + file_events), suivi de conso LLM (Node.js/TypeScript)
  src/llm/ providers (OpenAI-compatible, Anthropic) + pricing + rag + stt + derive + link + commandes
web/      Interface React + Material UI (Vite) : chat, présence, espace documentaire (explorateur), appels WebRTC, dashboard admin
deploy/   Caddyfile + security-groups.md
docker-compose.yml (chat + coturn + wireguard + caddy) / Dockerfile (avec ffmpeg) / .env.example
```

## Notes de sécurité

- Mots de passe hashés (bcrypt), tokens JWT signés (30 jours), `.env` jamais commité (`.gitignore`)
- Security group restrictif (voir déploiement) : 22/443 limités à l'IP du PC, 80/51820/UDP TURN ouverts, reste en DROP ; le téléphone accède via le VPN WireGuard
- `@assistant importe` : allowlist de domaines (`LINK_FETCH_ALLOWED_DOMAINS`), IP privées/localhost/métadonnées cloud bloquées (anti-SSRF), plafond de taille `MAX_LINK_FETCH_MB` ; ne jamais mettre `LINK_FETCH_ALLOW_PRIVATE=1` en production
- Les commandes LLM envoient les `LLM_CONTEXT_MESSAGES` derniers messages **et** les `RAG_TOP_K`
  extraits de documents au fournisseur choisi : en hébergement interne pur, préférez Ollama/vLLM local
- Les transcriptions d'appels partent vers le fournisseur STT choisi : préférez un Whisper local pour
  que l'audio ne quitte jamais votre VM (Scaleway MaaS = données hébergées à Paris, conforme EU)
- Le TURN coturn et WireGuard ont des credentials dans le `.env` (`TURN_CREDENTIAL`) : ne les partagez pas
- Les routes d’administration vérifient le rôle et le salon côté serveur. Les e-mails des membres sont accessibles dans l’administration du salon.
- Toujours exposer l'appli derrière **HTTPS** (profil `https` fourni) — obligatoire pour micro/caméra/partage d'écran côté navigateur

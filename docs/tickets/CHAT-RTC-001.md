# CHAT-RTC-001 — réception audio et compatibilité navigateurs

Signalement : un participant Safari sur macOS n’entend pas les autres. Le code confirme un défaut de reprise : la variable indiquant un refus de `play()` était modifiée après la mise à jour de l’interface. L’alerte pouvait disparaître alors que la lecture restait interdite. Cela ne démontre pas à lui seul la cause de l’incident rapporté.

Correction : suivre le résultat réel de chaque lecteur ; conserver les refus ; relancer explicitement pendant un geste utilisateur ; gérer les interruptions et pistes tardives ; ignorer les résultats d’anciens lecteurs ; nettoyer les références ; garder les lecteurs hors du panneau masquable. Ajouter un diagnostic de réception à la demande et distinguer HTTPS, autorisation, matériel absent et périphérique occupé. Le partage d’écran est proposé selon les capacités détectées.

La compilation, les tests unitaires et le scénario Chromium de refus/reprise de lecture sont vérifiés. Le test d’appel complet à deux est fourni ; dans cet environnement il ne reçoit aucun candidat ICE et ne valide donc pas le transport RTP. Safari macOS, Firefox et Edge ne sont pas déclarés testés sur la base de ce scénario. Voir la [matrice de compatibilité](../chatroom-navigateurs.md).

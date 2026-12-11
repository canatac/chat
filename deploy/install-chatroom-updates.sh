#!/usr/bin/env bash
# CHAT-DEP-002: replay the missing commits only, after a disposable-worktree trial.
set -Eeuo pipefail

release_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
patch_dir="$release_dir/patches"
manifest="$patch_dir/manifest.tsv"
die() { printf 'Erreur : %s\n' "$*" >&2; exit 1; }
command -v git >/dev/null || die 'Git est requis.'
if [[ -f "$release_dir/../chatroom-update.bundle" ]]; then
  exec bash "$release_dir/install-calendar-bundle.sh" "${1:-.}" "$release_dir/../chatroom-update.bundle"
fi
# Les archives calendrier transportent leurs commits dans un bundle.
# Les anciens paquets audio/API conservent le parcours patches/manifest.tsv.
if [[ -f "$release_dir/../notification-calendar.bundle" ]]; then
  exec bash "$release_dir/install-calendar-bundle.sh" "${1:-.}"
fi
[[ -f "$manifest" ]] || die 'Exécuter le script fourni dans le ZIP de rattrapage, à côté du dossier patches.'
repo=$(git -C "${1:-.}" rev-parse --show-toplevel 2>/dev/null) || die 'Indiquer le chemin du dépôt chat en argument.'
git_dir=$(git -C "$repo" rev-parse --absolute-git-dir)
for operation in rebase-apply rebase-merge MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
  [[ ! -e "$git_dir/$operation" ]] || die 'Une opération Git est en cours. Pour l’échec du patch ZIP, lancer d’abord : git am --abort'
done
clean() { [[ -z "$(git -C "$repo" status --porcelain --untracked-files=normal)" ]]; }
if ! clean; then
  git -C "$repo" status --short >&2
  die 'Le dépôt contient des modifications ou des fichiers non suivis. Les conserver hors du dépôt ou les committer avant de relancer.'
fi
git -C "$repo" var GIT_COMMITTER_IDENT >/dev/null || die 'Configurer user.name et user.email dans Git avant de relancer.'
initial_head=$(git -C "$repo" rev-parse HEAD)
tmp_root=$(mktemp -d "${TMPDIR:-/tmp}/chatroom-maj.XXXXXXXX")
probe="$tmp_root/verification"
probe_added=0
cleanup() {
  if [[ "$probe_added" == 1 ]]; then git -C "$repo" worktree remove --force "$probe" >/dev/null 2>&1 || true; fi
  rm -rf -- "$tmp_root"
}
trap cleanup EXIT

git -C "$repo" log --no-color --no-ext-diff --no-textconv --no-renames --diff-algorithm=myers --indent-heuristic -U3 --src-prefix=a/ --dst-prefix=b/ --no-merges -n 500 --format='commit %H' -p | git patch-id --stable > "$tmp_root/history.ids"
declare -A present=()
while read -r patch_id _commit; do present["$patch_id"]=1; done < "$tmp_root/history.ids"
pending=()
entries=0
while IFS=$'\t' read -r filename expected_id; do
  [[ -n "$filename" ]] || continue
  [[ "$filename" =~ ^[0-9][0-9]-[a-z0-9-]+\.patch$ && "$expected_id" =~ ^[0-9a-f]{40}$ ]] || die 'Manifeste de mise à jour invalide.'
  patch_file="$patch_dir/$filename"
  [[ -f "$patch_file" ]] || die "Fichier manquant : $filename"
  actual_id=$(git patch-id --stable < "$patch_file")
  [[ "$actual_id" != *$'\n'* && "${actual_id%% *}" == "$expected_id" ]] || die "Patch incomplet ou altéré : $filename"
  entries=$((entries + 1))
  if [[ -n "${present[$expected_id]:-}" ]]; then printf 'Déjà présent : %s\n' "$filename"
  else pending+=("$patch_file"); printf 'À appliquer : %s\n' "$filename"; fi
done < "$manifest"
[[ "$entries" -ge 5 && "$entries" -le 20 ]] || die 'Le manifeste de mise à jour est incomplet ou trop volumineux.'

verify_release() {
  local target=$1 item
  for item in server/src/recordings/segments.ts web/src/components/CallChatPanel.tsx \
    server/src/miniapps/store.ts web/src/components/MiniAppsDialog.tsx \
    server/src/miniapps/zip-import.ts server/src/miniapps/zip-preview.ts web/src/components/ZipSitePreview.tsx \
    web/src/callAudioPlayback.ts server/src/integrations/routes.ts web/src/components/RoomApiTokens.tsx; do
    git -C "$target" cat-file -e "HEAD:$item" 2>/dev/null || die "Les patchs de l’historique ne correspondent plus au contenu attendu : $item. Relever git status et git log -8 --oneline."
  done
}
if [[ ${#pending[@]} == 0 ]]; then
  verify_release "$repo"
  printf 'Les mises à jour audio, mini-apps et API sont déjà installées dans ce dépôt.\n'
  exit 0
fi

printf '\nVérification de toute la mise à jour dans une copie temporaire…\n'
git -C "$repo" worktree add --detach "$probe" HEAD > "$tmp_root/preflight.log" 2>&1
probe_added=1
if ! git -C "$probe" -c core.hooksPath=/dev/null -c commit.gpgSign=false am --3way --whitespace=error "${pending[@]}" >> "$tmp_root/preflight.log" 2>&1; then
  cat "$tmp_root/preflight.log" >&2
  die 'La vérification a rencontré un conflit. Le code et HEAD du dépôt chat sont inchangés. Transmettre git status et git log -8 --oneline.'
fi
verify_release "$probe"
[[ "$(git -C "$repo" rev-parse HEAD)" == "$initial_head" ]] && clean || die 'Le dépôt a changé pendant la vérification. Relancer depuis un dépôt propre.'
printf 'Vérification réussie. Application de %s commit(s)…\n' "${#pending[@]}"
if ! git -C "$repo" am --3way --whitespace=error "${pending[@]}"; then
  die 'Git a interrompu l’application réelle. Consulter git status ; git am --abort permet de revenir au point de départ de cette application.'
fi
verify_release "$repo"
printf '\nCode mis à jour. Reconstruire et redémarrer le service chat :\n'
printf '  cd %q\n' "$repo"
printf '  docker compose build chat\n  docker compose up -d --no-deps --force-recreate chat\n'

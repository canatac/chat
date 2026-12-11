#!/usr/bin/env bash
# CHAT-DEP-003 / CHAT-AUTH-001 : installer un bundle sur une branche dédiée.
set -Eeuo pipefail

die() { printf 'Erreur : %s\n' "$*" >&2; exit 1; }
command -v git >/dev/null || die 'Git est requis.'
release_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
bundle="${2:-$release_root/notification-calendar.bundle}"
[[ -s "$bundle" ]] || die 'Le bundle de mise à jour doit accompagner cette archive.'
repo=$(git -C "${1:-.}" rev-parse --show-toplevel 2>/dev/null) || die 'Indiquer le dépôt chat en argument.'
git_dir=$(git -C "$repo" rev-parse --absolute-git-dir)
for operation in rebase-apply rebase-merge MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
  [[ ! -e "$git_dir/$operation" ]] || die 'Une opération Git est en cours. La terminer ou l’annuler avant de relancer.'
done
clean() { [[ -z "$(git -C "$repo" status --porcelain --untracked-files=normal)" ]]; }
if ! clean; then
  git -C "$repo" status --short >&2
  die 'Conserver ou committer les modifications locales avant de relancer. Aucun fichier n’a été remplacé.'
fi
initial_head=$(git -C "$repo" rev-parse HEAD)

if ! git -C "$repo" bundle verify "$bundle"; then
  die 'Les prérequis du bundle manquent. Mettre master à jour depuis origin, puis relancer.'
fi
head_info=$(git bundle list-heads "$bundle")
[[ -n "$head_info" && "$head_info" != *$'\n'* ]] || die 'Le bundle doit contenir exactement une branche de mise à jour.'
read -r bundle_head bundled_ref <<< "$head_info"
[[ "$bundle_head" =~ ^[0-9a-f]{40}$ && "$bundled_ref" == refs/heads/* ]] &&
  git check-ref-format "$bundled_ref" || die 'Référence de bundle invalide.'
bundle_ref=$bundled_ref
# Importe les objets sans déplacer une branche locale.
git -C "$repo" fetch --no-tags "$bundle" "$bundle_ref"
if git -C "$repo" merge-base --is-ancestor "$bundle_head" "$initial_head"; then
  printf 'Cette mise à jour est déjà présente. Aucun fichier modifié.\n'
  exit 0
fi

tmp_root=''
probe_added=0
cleanup() {
  if [[ "$probe_added" == 1 ]]; then git -C "$repo" worktree remove --force "$tmp_root/verification" >/dev/null 2>&1 || true; fi
  if [[ -n "$tmp_root" ]]; then rm -rf -- "$tmp_root"; fi
}
trap cleanup EXIT
candidate=$bundle_head
if ! git -C "$repo" merge-base --is-ancestor "$initial_head" "$bundle_head"; then
  git -C "$repo" var GIT_COMMITTER_IDENT >/dev/null || die 'Configurer user.name et user.email pour conserver les commits plus récents par une fusion.'
  tmp_root=$(mktemp -d "${TMPDIR:-/tmp}/chatroom-update.XXXXXXXX")
  probe="$tmp_root/verification"
  printf 'Vérification de la fusion avec les commits locaux plus récents…\n'
  git -C "$repo" -c core.hooksPath=/dev/null worktree add --detach "$probe" "$initial_head" > "$tmp_root/preflight.log" 2>&1
  probe_added=1
  if ! git -C "$probe" -c core.hooksPath=/dev/null -c commit.gpgSign=false merge --no-ff \
    -m "Merge de la mise à jour $bundle_ref (CHAT-DEP-003)" "$bundle_head" >> "$tmp_root/preflight.log" 2>&1; then
    cat "$tmp_root/preflight.log" >&2
    die 'Conflit détecté dans la copie temporaire. HEAD et les fichiers du dépôt chat sont inchangés.'
  fi
  candidate=$(git -C "$probe" rev-parse HEAD)
fi
[[ "$(git -C "$repo" rev-parse HEAD)" == "$initial_head" ]] && clean || die 'Le dépôt a changé pendant la vérification. Relancer depuis un dépôt propre.'
name=${bundle_ref#refs/heads/}
name=${name#feat/}
branch="update/$name-${bundle_head:0:8}"
if git -C "$repo" show-ref --verify --quiet "refs/heads/$branch"; then
  git -C "$repo" merge-base --is-ancestor "$initial_head" "$branch" &&
    git -C "$repo" merge-base --is-ancestor "$bundle_head" "$branch" ||
    die "La branche $branch existe avec un autre contenu. Elle n’a pas été remplacée."
else
  git -C "$repo" branch "$branch" "$candidate"
fi
git -C "$repo" -c core.hooksPath=/dev/null switch "$branch"
printf '\nSources prêtes sur la branche %s. Configuration et volumes existants conservés.\n' "$branch"
printf 'Publier la branche :\n  git push -u origin %q\n' "$branch"
printf 'Après revue et fusion de la pull request :\n'
printf '  cd %q\n' "$repo"
printf '  git switch master\n  git pull --ff-only origin master\n'
printf '  docker compose up -d --build chat\n  docker compose logs --tail=80 chat\n'

#!/usr/bin/env bash
# Publie le dev (privé) vers l'ope (public) : refuse si le dev n'est pas poussé et vert en CI.
# Usage : scripts/publier_ope.sh "message de commit"
set -euo pipefail
cd "$(dirname "$0")/.."
MSG="${1:?message de commit requis}"
DEV=FredericAtlan/projet-fusee
OPE="$(cd .. && pwd)/projet-fusee-public-export"
[[ -z "$(git status --porcelain)" ]] || echo "Note : des modifications non commitées existent ; elles sont ignorées (on publie le commit validé)."
git fetch -q origin
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || { echo "Dev : HEAD n'est pas poussé sur origin/main."; exit 1; }
SHA=$(git rev-parse HEAD)
RES=$(gh run list -R "$DEV" --commit "$SHA" --limit 1 --json status,conclusion -q '.[0]|"\(.status) \(.conclusion)"' || true)
[[ "$RES" == "completed success" ]] || { echo "Dev : CI non verte pour ${SHA:0:7} ($RES)."; exit 1; }
# Export depuis une copie propre du commit validé (le travail en cours du dossier n'entre jamais dans le public).
WT="$(mktemp -d)"; trap 'git worktree remove --force "$WT" >/dev/null 2>&1 || true' EXIT
git worktree add -q --detach "$WT" "$SHA"
"$WT/scripts/export_public.sh" "$OPE" >/dev/null
cd "$OPE"
git add -A
if git diff --cached --quiet; then echo "Ope : rien à publier."; exit 0; fi
git commit -q -m "$MSG

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
git push origin main
echo "Ope publié depuis le dev ${SHA:0:7}."

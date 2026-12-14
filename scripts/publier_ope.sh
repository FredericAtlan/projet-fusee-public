#!/usr/bin/env bash
# Publie le dev (privé) vers l'ope (public) : refuse si le dev n'est pas poussé et vert en CI.
# Usage : scripts/publier_ope.sh "message de commit"
set -euo pipefail
cd "$(dirname "$0")/.."
MSG="${1:?message de commit requis}"
DEV=FredericAtlan/projet-fusee
OPE=../projet-fusee-public-export
[[ -z "$(git status --porcelain)" ]] || { echo "Dev : modifications non commitées."; exit 1; }
git fetch -q origin
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || { echo "Dev : HEAD n'est pas poussé sur origin/main."; exit 1; }
SHA=$(git rev-parse HEAD)
RES=$(gh run list -R "$DEV" --commit "$SHA" --limit 1 --json status,conclusion -q '.[0]|"\(.status) \(.conclusion)"' || true)
[[ "$RES" == "completed success" ]] || { echo "Dev : CI non verte pour ${SHA:0:7} ($RES)."; exit 1; }
scripts/export_public.sh >/dev/null
cd "$OPE"
git add -A
if git diff --cached --quiet; then echo "Ope : rien à publier."; exit 0; fi
git commit -q -m "$MSG

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
git push origin main
echo "Ope publié depuis le dev ${SHA:0:7}."

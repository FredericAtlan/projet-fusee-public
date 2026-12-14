#!/bin/bash
# Rejoue la preuve de l'audit du 12/12 sur une COPIE du dépôt (rien n'est modifié dans Projetfusee).
# Usage : bash prototypes/audit-independant-12-12/rejouer.sh
set -e
SRC="$(cd "$(dirname "$0")/../.." && pwd)"
W="$(mktemp -d)"
echo "Copie de travail : $W"
rsync -a --exclude .git --exclude node_modules --exclude dist-web --exclude "Essais Gemini" --exclude prototypes "$SRC"/ "$W"/
ln -s "$SRC/node_modules" "$W/node_modules"
cp "$SRC"/prototypes/audit-independant-12-12/audit_guidage.test.ts "$SRC"/prototypes/audit-independant-12-12/audit_mlp.test.ts \
   "$SRC"/prototypes/audit-independant-12-12/audit_ablation.test.ts "$SRC"/prototypes/audit-independant-12-12/audit_preuve.test.ts "$W"/packages/analysis/tests/
cp "$SRC"/prototypes/audit-independant-12-12/audit_s2.test.ts "$SRC"/prototypes/audit-independant-12-12/audit_phys_18_2.test.ts "$W"/packages/kernel/tests/
# seule modification de la copie : un interrupteur pour couper le plan « convexe » (variable AUDIT_NOPLAN)
perl -0pi -e "s/    if \(this\.cachedPlan\) \{\n      \/\/ Commande issue du plan convexe/    if (process.env.AUDIT_NOPLAN !== '1' && this.cachedPlan) {\n      \/\/ Commande issue du plan convexe/" "$W/packages/gnc/src/landing_guidance.ts"
grep -n "AUDIT_NOPLAN" "$W/packages/gnc/src/landing_guidance.ts"
cd "$W"
echo; echo "=== 1. La ligne exacte de verify sur le pas de tir ==="
npx tsx packages/cli/src/index.ts verify 2>&1 | grep -E "Pad 9|F9 Retour"
echo; echo "=== 2. Écart noyau TypeScript contre la référence Python S2 ==="
npx vitest run packages/kernel/tests/audit_s2.test.ts 2>&1 | grep "S2 TS"
echo; echo "=== 3. Plan « convexe » avec / sans, apparié, 5 graines ==="
npx vitest run packages/analysis/tests/audit_preuve.test.ts 2>&1 | grep -E "graine|^[0-9]+ +[0-9]|TOTAL|appariement|ergols"
echo; echo "=== 4. Toutes les lois sur 300 tirages neufs ==="
npx vitest run packages/analysis/tests/audit_mlp.test.ts 2>&1 | grep -E "^---|posés|poids"
echo; echo "=== 5. Physiques 18 (intégration) et 2 (Terre) : références analytiques ==="
npx vitest run packages/kernel/tests/audit_phys_18_2.test.ts 2>&1 | grep -E "^\[|^ +h =|rotation (ON|OFF)|théorie|pesanteur|^     (équ|alle)"

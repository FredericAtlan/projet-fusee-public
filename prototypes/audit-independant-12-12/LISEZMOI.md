# Scripts de l'audit indépendant du 12/12/2026 (fiche 42)

Quatre tests Vitest écrits par Claude pour auditer le travail de Gemini. Ils **ne font pas partie de la suite du dépôt** :
ils tournent sur une **copie** (jamais dans le dossier d'origine) et ne modifient rien.

| Fichier | À copier dans | Ce qu'il mesure |
|---|---|---|
| `audit_guidage.test.ts` | `packages/analysis/tests/` | 3 lois d'atterrissage sur 300 tirages joints neufs (graine 20261212), enveloppe annoncée puis ×1,5 |
| `audit_mlp.test.ts` | `packages/analysis/tests/` | MLP d'atterrissage : initial, entraîné, comparé aux lois classiques sur tirages jamais vus |
| `audit_ablation.test.ts` | `packages/analysis/tests/` | loi « convexe » avec et sans son plan (nécessite la variable `AUDIT_NOPLAN`, voir ci-dessous) |
| `audit_s2.test.ts` | `packages/kernel/tests/` | écart réel noyau TypeScript contre la référence Python S2 |
| `audit_phys_18_2.test.ts` | `packages/kernel/tests/` | physiques 18 (intégration) et 2 (Terre) contre des références analytiques (fiche 43) |

Procédure : `rsync` du dépôt (sans `.git`) vers un dossier de travail, lien symbolique vers `node_modules`, copie des
fichiers ci-dessus, puis `npx vitest run packages/analysis/tests/audit_guidage.test.ts` (idem pour les autres).

Pour l'ablation, dans la **copie** de `packages/gnc/src/landing_guidance.ts`, remplacer la ligne
`if (this.cachedPlan) {` (bloc « Commande issue du plan convexe ») par
`if (process.env.AUDIT_NOPLAN !== '1' && this.cachedPlan) {`.

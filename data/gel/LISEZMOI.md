# Physique gelée

`empreintes-physique-gelee-1.json` contient 198 résultats clés (décollage et retour du Falcon 9 et du micro-lanceur, marges en six points de vol, campagnes de marges) calculés par le banc de réglage. Le test `packages/analysis/tests/physique_gelee.test.ts` les recalcule et échoue si un seul s'écarte de plus de 10⁻⁹ (relatif).

## Changer la physique volontairement
1. Modifier le code (noyau, régulateur, données).
2. Lancer `UPDATE_GEL=1 npx vitest run packages/analysis/tests/physique_gelee.test.ts` pour réécrire les empreintes.
3. Ajouter une ligne datée et justifiée au `journal` du fichier JSON (le test exige un journal non vide) et mettre à jour la fiche de connaissances correspondante.
4. Créer un nouveau tag git (`physique-gelee-2`…).
Le gel ne protège pas contre une erreur qui laisse ces 198 valeurs inchangées : les 130 épreuves de l'onglet Vérification et les 290 tests restent la protection générale.

## Hypothèses
Les valeurs sans source (Isp, masse du Merlin 1D, conditions de coupure du micro-lanceur, plages de dispersion…) sont listées avec leur effet mesuré dans `packages/analysis/src/hypotheses_registry.ts` et affichées par le banc de réglage.

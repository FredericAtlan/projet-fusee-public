[English](README.en.md)

# Projet Fusée

🎬 **Vidéo de présentation** (1 min 53, en anglais) : https://youtu.be/matKofRKRHw

Simulateur de lanceur spatial **pédagogique** : régler des contrôleurs de **décollage** et de **retour au sol** pour deux appareils (Falcon 9 Block 5 et micro-lanceur de 19 m), avec des marges de stabilité, des critères de pose et une page de vérification recalculable dans le navigateur.

- **Banc de réglage** : un jeu de gains, deux appareils, décollage et retour, critères, courbes, animation du retour, parcours pédagogique de huit expériences.
- **Noyau 6-DOF** en TypeScript (atmosphère, aérodynamique, flexion, ballottement, actionneur, vent, rotation de la Terre, retour propulsif).
- **120 épreuves de vérification** recalculables dans l'application et plus de 220 tests ; des mutants du code joués pour s'assurer que les épreuves détectent les défauts.
- **Honnêteté** : aucune télémétrie réelle n'a validé les résultats ; les valeurs sans source sont listées avec leur effet mesuré (`packages/analysis/src/hypotheses_registry.ts`, affiché dans le banc).

Démarrage : [Docs/guide-prise-en-main.md](Docs/guide-prise-en-main.md). Licence : MIT.

[English](README.en.md)

# Projet Fusée

🎬 **Vidéo de présentation** (1 min 53, en anglais) : https://youtu.be/matKofRKRHw

📖 **Article** : https://fredericatlan.github.io/blog/projet-fusee-simulateur-lanceur.html

▶️ **Essayer en ligne** : https://fredericatlan.github.io/projet-fusee-public/

Simulateur de lanceur spatial **pédagogique** : régler des contrôleurs de **décollage** et de **retour au sol** pour deux appareils (Falcon 9 Block 5 et micro-lanceur de 19 m), avec des marges de stabilité, des critères de pose et une page de vérification recalculable dans le navigateur.

- **Banc de réglage** : un jeu de gains, deux appareils, décollage et retour, critères, courbes, animation du retour, parcours pédagogique de neuf expériences.
- **PID contre réseau de neurones** : mêmes scénarios, mêmes critères (étape 2c ⑥) ; à la montée face au PID, à la pose face à la loi d'atterrissage classique. Le réseau entraîné pose 4 fois sur 4, mais sur les scénarios qui l'ont entraîné : rien n'est encore mesuré sur des cas jamais vus.
- **Sur téléphone** : les vraies simulations 3D en lecture seule ; le réglage se fait sur ordinateur. Interface en français et en anglais.
- **Noyau 6-DOF** en TypeScript (atmosphère, aérodynamique, flexion, ballottement, actionneur, vent, rotation de la Terre) et **retour propulsif** du premier étage (modèle plan, Terre ronde non tournante).
- **130 épreuves de vérification** recalculables dans l'application (au dernier recalcul : 128 réussies, 2 défauts connus, 0 échec) et 290 tests automatisés ; des mutants du code joués pour vérifier que les épreuves détectent les défauts.
- **Honnêteté** : aucune télémétrie réelle n'a validé les résultats ; les valeurs sans source sont listées avec leur effet mesuré (`packages/analysis/src/hypotheses_registry.ts`, affiché dans le banc).

Démarrage : [Docs/guide-prise-en-main.md](Docs/guide-prise-en-main.md). Notes de la dernière version : [Docs/notes-de-version-0.3.2.md](Docs/notes-de-version-0.3.2.md). Licence : MIT.

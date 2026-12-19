# Projet Fusée 0.3.2 — notes de version (19/12/2026)

## Corrigé : les artefacts de référence suivent le code
- Les métriques enregistrées par `cli seed-artifacts` sont calculées, plus saisies à la main.
- Le jeu de gains du Falcon 9 était resté à kp 4,5 / kd 3,6, des valeurs abandonnées. L'étude « Falcon 9, mission complète » (2c, 2d, version téléphone) vole maintenant avec les gains par défaut, kp 3,0 / kd 2,5.
- Ses marges sont celles du Falcon 9 (6 points de la trajectoire), et non plus celles du micro-lanceur.
- Loi d'atterrissage convexe : « pose à 225 m » valait sans vent ; le score sur la grille avec vents, 13 cas sur 18, est maintenant enregistré à côté.
- Les facteurs d'échelle des gains (3,75 et 3,6) sont nommés et signalés comme une hypothèse.
- Un test vérifie que ces artefacts restent alignés sur le code.

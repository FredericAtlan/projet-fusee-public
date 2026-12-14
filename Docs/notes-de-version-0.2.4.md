# Projet Fusée 0.2.4 — notes de version (14/12/2026)

## Nouveautés
- **Classement des hypothèses** par effet mesuré sur les verdicts (micro-lanceur : retard du capteur, bande du servo, f₁ en tête ; Falcon 9 : f₁ ± 20 %).
- **Six défis** dans le banc (trois résolubles avec solution testée, trois ouverts).
- **Marges plus honnêtes** : elles tiennent compte du retard du capteur et de la bande du servo. La robustesse du décollage tombe à 6/13 (micro-lanceur) et 7/13 (Falcon 9) ; l'expérience « capteur retardé de 100 ms » montre un vol qui tient mais des marges hors critères.
- **Intégration continue** (GitHub Actions) : typecheck, tests, test de bout en bout du CLI, build ; vérifiée sur un clone propre.
- Physique gelée : **198 empreintes**.

## Constat à retenir
Le Falcon 9 n'est conforme qu'à la fréquence de flexion nominale : f₁ × 0,8 et × 1,2 sortent des critères, et aucun coupe-bande testé ne couvre cette plage (fiche 94).

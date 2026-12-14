# Projet Fusée 0.2.3 — notes de version (14/12/2026)

## Nouveautés
- **Option « guidage sur la vitesse sol »** et **9e expérience** du parcours : avec 8 m/s de vent, l'ancien guidage fait basculer le micro-lanceur (incidence de 170°), le guidage sur l'air le fait voler (11°).
- **Alerte du gabarit de Nichols** dans le tableau des marges (informative). Falcon 9 par défaut : 5 alertes sur 6 points (profondeur max 0,49) ; micro-lanceur : 1 alerte de profondeur nulle ; kd × 0,7 : alertes partout.
- **Web Worker** : cartes et tests de robustesse sans bloquer la page, avec barre de progression.
- **État conservé** d'une visite à l'autre ; **superposition** de réglages gardés sur les courbes ; **mise en page mobile**.
- Épreuve `banc-options` ; physique gelée : **132 empreintes**.

## Limites
Inchangées (voir les limites de la version). Le retour du micro-lanceur ne tient toujours que ±2 m/s de vent (fiche 90).

# Projet Fusée 0.2.1 — notes de version (13/12/2026)

## Nouveautés
- **Test de robustesse** dans le banc de réglage (décollage et retour) : le réglage est rejoué avec des écarts et le banc dit combien de cas restent conformes.
- **Export / import** des réglages gardés (JSON) et **CSV** du dernier calcul.
- **Marges du Falcon 9** en six points de la trajectoire simulée ; **gains par défaut du Falcon 9 corrigés (kp 3,0 ; kd 2,5)** : avec les anciens (4,5 ; 3,6), trois points sur six sortaient des critères de marge alors que le vol était impeccable.
- **Parcours pédagogique** testé automatiquement (chacune des huit expériences doit montrer ce qu'elle annonce) ; page « Banc de réglage » dans l'onglet Vérification.
- **Physique gelée** : 118 empreintes (au lieu de 66) ; registre de 17 hypothèses.
- Résultats mesurés ajoutés : enveloppe du retour du Falcon 9 (vent −10 à +15 m/s, masse −10 à +5 %, traînée −2 à +10 %), retour du micro-lanceur au vent (résultat négatif, ±2 m/s), pente modale du capteur avec les gains actuels.

## Limites
Inchangées : aucune télémétrie réelle, hypothèses sans source listées dans le banc, retour du micro-lanceur tolérant ±2 m/s de vent, pas de retour 3D du micro-lanceur, pas de second étage. Voir les limites de la version.

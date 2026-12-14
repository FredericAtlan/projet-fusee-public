# Projet Fusée 0.2.0 — notes de version (13/12/2026)

## Nouveautés
- **Banc de réglage** (`/reglage/`) : un jeu de gains, deux appareils, décollage et retour, critères, marges en six points de vol, animation du retour, options (capteur réaliste, panne d'un moteur, servo de type hydraulique), réglages gardés pour comparaison, parcours pédagogique de huit expériences.
- **Retour du micro-lanceur** (hypothèses déclarées) : retour propulsif d'un vol quasi vertical, posé à −1,7 m/s ; lois d'atterrissage réglées par balayage de 432 combinaisons.
- **Guidage sur la vitesse de l'air** : la limite de vent du micro-lanceur à la montée passe de 4,7 à environ 19,5 m/s.
- **Garde d'ergols** à l'allumage d'atterrissage ; **coupe-bande** et **marges** vérifiés sur 300 tirages et 8 coins du domaine de dispersion.
- **Physique gelée** : 66 empreintes de résultats de référence vérifiées par un test (`data/gel/`) ; registre de 16 hypothèses avec l'effet mesuré de chacune.
- **120 épreuves de vérification** (121 réussies, 2 défauts connus figés, 0 échec) et plus de 220 tests.

## Corrections de défauts trouvés par la vérification
Bilan d'ergols du retour (1,3 kg), coupe-bande du régulateur (creux 2,2 fois trop peu profond), cadence du réseau d'ascension, texte de garde de l'automate, 3σ des campagnes Monte Carlo, vent de surface et jet-stream décorrélés, réglages du micro-lanceur (réserve de gain haut de 0,3 à 1,5 dB), butée de la programmation par l'autorité (0,25 → 0,15).

## Limites (à lire)
Aucune télémétrie réelle ; hypothèses sans source listées dans le banc ; retour du micro-lanceur tolérant ±2 m/s de vent seulement ; pinces et pas de tir absents du noyau 6-DOF ; pas de retour en 3D avec vent et Terre tournante ; pas de second étage ni de mise en orbite.
Voir les limites de la version.

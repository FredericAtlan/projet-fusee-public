# Benchmarks NASA/TM-2015-218675 (NESC-RP-12-00770)

Portail officiel : https://nescacademy.nasa.gov/flightsim

- Cas atmosphériques 01 à 06 : `https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc01` à `acc06`
- Cas atmosphérique 17 (lanceur bi-étage) : `https://nescacademy.nasa.gov/flightsim/2015/atmospheric/acc17`
  - Noms de fichiers CSV attendus (ex. `Atmos_17_sim_04.csv`, `Atmos_17_sim_05.csv`, `Atmos_17_sim_06.csv`, présence éventuelle de `sim_01`) : **à vérifier au téléchargement** directement depuis la page NESC.
  - Noms exacts des colonnes S-119-2011 (ex. `time`, `altitudeMsl_ft`, `feVelocity_ft_s_X/Y/Z`, `eulerAngle_deg_Roll/Pitch/Yaw`) : **à vérifier au téléchargement** dans l'en-tête des CSV bruts.

Note : `launchsim` vérifie aujourd'hui les invariants WGS-84, Coriolis et Tsiolkovski sur un micro-lanceur générique (`run_generic_vertical_ascent`) ; l'implémentation du véhicule exact du Cas 17 NASA reste à faire.

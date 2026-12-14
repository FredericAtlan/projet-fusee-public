# launchsim-vv

Simulateur multi-physique modulaire pour le décollage vertical d'un micro-lanceur générique, structuré en étages découplés :

- **Données d'entrée :**
  - `data/generated/tvc_gains.json` : **synthétisé** par `scripts/stage1_design_gnc.py` (optimisation Nelder-Mead sous contraintes sur le modèle linéarisé exact 17 états `coupled_flex` + `ema_tvc`, vérifié par balayage de gain `A - k*B*C` + `brentq` et croisements `|L(jw)| = 1` + `brentq` sur les 81 cas dispersés `3 points de vol × f1 ± 20 % × psi_imu ± 25 %`).
  - `data/manual/engine_tables.json` : grille 5×4 **saisie à la main** (ordres de grandeur LOX/LCH₄ Sutton & Biblarz + propriétés liquides NIST). Exécuter `scripts/stage1_build_engine_tables.py` (extra `[precompute]` avec `RocketCEA` GPL-3.0 + `CoolProp`) pour générer `data/generated/engine_tables.json`.
- **Noyau physique (`src/launchsim/`, licence MIT) :**
  - `contracts.py` : interpolation bicubique $C^2$ (`RectBivariateSpline`) et contrat GNC.
  - `core/wgs84.py`, `core/atmosphere.py`, `core/solver.py` : ellipsoïde WGS-84, gravité $J_2$, quaternions sur $S^3$, *Jet Damping* d'Eke sans artefact de roulis, atmosphère US76, turbulence Dryden normalisée $\sqrt{\pi/\Delta t}$, sphère Coriolis (`run_falling_sphere_wgs84_coriolis`) et ascension générique (`run_generic_vertical_ascent`).
  - `physics/propulsion_0d.py` : 5+1 ODE couplées régularisées $C^2$ (Seymour et al.), tuyère Rao 1D, décollement Schmucker–Stark et *side-loads* sous `Radau`.
  - `physics/pad_release.py` : simplification N2 par ressorts de pénalité et libération à instants prescrits (n'implémente pas Henkel–Mar ni le seuil de traction).
  - `physics/aero_pad.py`, `physics/slosh.py`, `physics/coupled_flex.py`, `physics/ema_tvc.py` : Jorgensen $0^\circ\text{--}180^\circ$, ballottement AIAA JSR 2021 + préfacteur de Miles, EMA ordre 5 (Farì et al.), dynamique couplée 5 DDL d'Orr (2011), zéros *Tail-Wags-Dog*, filtre *notch* biquad et évaluation exacte des marges.
  - `analysis/monte_carlo.py` : campagne LHS 11 dimensions (`f1 ± 20 %`, vent signé $360^\circ$, préfacteur de Miles `[2,25 ; 4,50]`, Schmucker–Stark, *jitter* pinces) vérifiant la stabilité sur **tous les pôles non nuls** (`|λ| > 1e-3`) avec colonne séparée pour le pire pôle oscillatoire.

## Commandes

```bash
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
ruff check src tests scripts
python scripts/stage1_design_gnc.py
pytest
python scripts/run_monte_carlo.py --samples 60 --seed 2026 --out outputs/monte_carlo
```

## Socle N2 (branchement des modules, Claude, 07/12)

Avant : chaque module portait ses propres valeurs (18,5 t et 260 kN dans le solver, 18,5 t et 245 kN au pas de
tir, 21,2 t et 220 kN à Max-Q ; portance linéaire stable dans le solver, CP devant le CG dans le modèle souple ;
`aero_pad.py` jamais appelé). Après :

| Élément | Où | Rôle |
|---|---|---|
| `data/vehicle/generique.json` | données | **source unique** du véhicule (hypothèses génériques) |
| `src/launchsim/vehicle.py` | `VehicleSpec` | lit le fichier, dérive la config de chaque module (`to_6dof_config`, `to_pad_params`, `to_flex_params`) |
| `VehicleSpec.engine_curves()` | moteur 0D | transitoire d'allumage et régime établi ; F(p) = F_vide − p·A_e |
| `solver.py` (`aero_model="jorgensen"`) | 6-DOF | effort normal de Jorgensen 0–180°, CP variable ; axial C_D(M)·cos α\|cos α\| |
| `src/launchsim/core/wind.py` | `WindField` | vent moyen en loi puissance + Dryden déroulé en altitude (turbulence figée) |
| `run_vertical_ascent_n2`, `find_maxq_point_n2` | solver | ascension N2 avec maintien de la verticale par la tuyère ; point de Max-Q |
| `tvc_gains.json` → `phases.pas_de_tir` | contrat | gains par phase (PD + dérive B) ; Max-Q inchangé |
| `run_monte_carlo_campaign(socle_n2=True)` | Monte Carlo | pas de tir sur le transitoire du moteur, lâcher à 90 % du régime ; modèle souple au Max-Q de l'ascension N2 |

Lancer : `python scripts/run_monte_carlo.py` (socle N2) ou `--v6` (modèles séparés). Tests : `tests/unit/test_socle_n2.py`.

Ce que le branchement a révélé (détails dans la base de connaissances, fiche 29) :
- le moteur 0D ne se stabilise qu'en ~8 s, à 86 bar et 292 kN au sol (le docstring annonçait ~70 bar, ~240 kN) ;
  au lâcher v6 à 2,000 s il ne donnait que 154 kN, moins que le poids (181 kN) ;
- le corps nu (sans ailerons) est aérodynamiquement instable : CP à 8,4 m devant le CG (Jorgensen) contre 1,2 m
  derrière dans l'ancien solver ; sans tuyère orientable il bascule en ~30 s ;
- le Max-Q de l'ascension N2 est à 38 kPa, 440 m/s, 13,2 t (le point de synthèse v6 supposait 28 kPa, 260 m/s,
  21,2 t). L'ascension reste verticale : ce n'est pas encore une trajectoire de mise en orbite.

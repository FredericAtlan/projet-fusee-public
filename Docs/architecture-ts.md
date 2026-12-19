# Architecture du simulateur TypeScript (Headless-First, Couplage Vérifié)

- **Date** : 2026-12-08 (document de conception) ; arborescence (§ 2) mise à jour le 2026-12-19 d'après le code. Les autres sections décrivent la cible de conception du 08/12.
- **Statut** : Référence d'architecture validée par Fred (évolution de la note E sources/gemini-v7-diagnostics-et-note-archi-e.md et de la décision TypeScript 26).
- **Objectif** : Spécifier un simulateur spatial **100 % code-first**, **headless**, **multi-véhicules** (micro-lanceur générique de référence puis Falcon 9), **multi-phases** (ascension + retour du premier étage), à **fidélité progressive N1 → N2 → N3**, dont le couplage multi-physique est garanti par construction et vérifié automatiquement en CI (tests, sans télémétrie de vol réelle).

---

## 1. Principes non négociables

1. **Rien de puissant enfermé dans l'UI** :
   - Aucune équation physique, aucun calcul de trajectoire, aucune loi GNC, aucune linéarisation, aucun calcul de Bode/pôles/marges, aucune campagne Monte Carlo ne vit dans du code HTML, Canvas, React ou Three.js.
   - Tout tourne en TypeScript strict sous **Node** (CLI, tests unitaires, campagnes batch) et dans le **navigateur** (module ES / Web Worker) à partir du **même code source**.
   - Les interfaces (`apps/`) sont des **vues minces** qui envoient une configuration typée et affichent des snapshots lecture seule (`KernelStateView`) ou des résultats de `packages/analysis`.
2. **Une seule source de vérité par véhicule** :
   - Tous les sous-systèmes (6-DOF, pas de tir, aéro, propulsion, ballottement, flexion, GNC, retour) lisent un unique `VehicleSpec` validé (`data/vehicles/*.json`).
   - Chaque valeur numérique porte sa provenance (`source` ou `hypothese`, conformément à la règle de provenance du projet).
3. **Couplage physique réel et auditable** :
   - Aucun module n'est développé « à côté » dans un script isolé sans être branché sur le bus d'états et d'efforts du noyau.
   - Chaque niveau de fidélité (**N1 / N2 / N3**) s'active ou se coupe par drapeau de configuration (`PhysicsFlags`) sur le **même** noyau.
4. **Rôle exact de Python** :
   - `prototypes/launchsim-vv-n2/` est gelé comme **oracle de référence hors ligne** et outil de pré-calcul de l'étage 1 (export des tables propulsion 0D, futurs pré-calculs CEA/CFD, scénarios CSV S1–S5).
   - Les **CSV officiels NASA/TM-2015-218675** constituent l'oracle externe indépendant pour le 6-DOF.

---

## 2. Organisation du dépôt (monorepo TypeScript)

```text
Projetfusee/
├── data/
│   ├── vehicles/            # generique.json (N2), falcon9.json, generique_retour.json (hypothèses du retour du micro-lanceur)
│   ├── gel/                 # Empreintes de la physique gelée (test physique_gelee.test.ts)
│   ├── tables/              # Contrats générés (propulsion_0d_generique.json, futures tables aéro)
│   ├── gnc/                 # Gains programmés et points de vol du micro-lanceur, avec provenance (tvc_gains_generique.json)
│   ├── campaigns/           # Campagnes batch (falcon9_enveloppe_atterrissage.json, maxq_gain_sweep.json)
│   ├── artifacts/           # Artefacts de référence de la traçabilité (véhicules, réglages, runs, études)
│   └── reference/           # Scénarios S1..S5 exportés par l'oracle Python (+ dossiers NASA)
├── packages/
│   ├── specs/               # Types TS stricts, validation JSON, unités SI, registre d'interfaces, traduction tr(fr, en)
│   ├── kernel/              # Noyau physique couplé (Float64Array, zéro alloc, step_frame, multi-cadence), retour du 1er étage
│   ├── gnc/                 # Régulateur PD + coupe-bande à gains programmés, automate Stateflow, réseaux de neurones,
│   │                        # mixeur d'actionneurs, lois d'atterrissage (hoverslam 1D, ZEM/ZEV + ressort, loi dite « convexe »)
│   ├── analysis/            # Linéarisation (incl. FRF directe pas de tir), QR Francis, Bode, 4 marges, LHS ;
│   │                        # banc de réglage (tuning_bench.ts : vols, retours, critères, robustesse, cartes, lien), expériences,
│   │                        # registre d'hypothèses, empreintes du gel, épreuves de vérification (verification_runs_*.ts)
│   └── cli/                 # Exécuteur headless : verify, falcon9, batch, e2e-batch, audit, seed-artifacts
├── apps/                    # Vues minces : les équations viennent des packages
│   ├── index.html, shell.ts # Coquille : menu, boutons FR / EN, lecteur audio (bibliotheque.html : page 1)
│   ├── etude/               # Cas d'étude 2a → 2d : véhicule, physiques, régulateur (étapes ① à ⑥), simulation
│   ├── regulateur/          # Fenêtre régulateur façon Simulink (branchée sur kernel + analysis)
│   ├── physiques/           # Page pédagogique pilotée par catalogue/physiques.json
│   ├── reglage/             # Banc de réglage (décollage et retour, deux appareils) ; calculs lourds dans un Web Worker
│   ├── verification/        # Onglet Vérification : épreuves recalculables dans le navigateur
│   ├── tracabilite/         # Graphe de traçabilité des artefacts
│   ├── cockpit-3d/          # Vue 3D Three.js unifiée (décollage + retour Falcon 9)
│   ├── mobile/              # Version téléphone (simulations en lecture seule)
│   ├── shared/              # Modules communs des vues (scènes 3D, banc, traduction du HTML, Web Worker)
│   └── public/              # Fichiers statiques (audio, icônes, copies des sources primaires dans preuves/)
├── scripts/                 # Export et publication du dépôt public
├── .github/workflows/ci.yml # Intégration continue : typecheck, tests, CLI de bout en bout, build
├── Docs/                    # Guide, architecture (ce document), article, notes de version ; Docs/en/ : version anglaise
├── catalogue/               # Catalogue vérifié des physiques embarquées
└── prototypes/              # Prototypes historiques et oracle Python launchsim-vv-n2
```

---

## 3. Contrat du noyau (`packages/kernel`)

### 3.1 Interface publique `LaunchKernel`

```ts
export type FlightPhase =
  | 'ON_PAD'
  | 'TOWER_CLEAR'
  | 'ASCENT'
  | 'MECO_SEP'
  | 'FLIP'
  | 'BOOSTBACK'
  | 'ENTRY_BURN'
  | 'AERO_DESCENT'
  | 'LANDING_BURN'
  | 'TOUCHDOWN';

export interface PhysicsFlags {
  earthJ2: boolean;
  earthRotation: boolean;
  atmosphere: boolean;
  jetDamping: boolean;
  aeroJorgensen: boolean;
  distributedAeroFlex: boolean; // D1 : charges aéro réparties sur >= 5 tronçons
  windAndDryden: boolean;
  padHoldDown: boolean;
  slosh3D: boolean;
  flexBending3D: boolean;
  tailWagsDog: boolean;
  emaActuator5thOrder: boolean;
  imuModalSlope: boolean;
}

export interface KernelStateView {
  readonly t: number;
  readonly phase: FlightPhase;
  readonly state: Float64Array;     // vecteur d'état contigu (lecture seule)
  readonly diag: Float64Array;      // alt, v_air, mach, q_dyn, alpha, q_alpha, clearance, beta_y, beta_z, thrust, mass
  readonly events: readonly KernelEvent[];
}

export interface LaunchKernel {
  reset(vehicle: VehicleSpec, scenario: ScenarioSpec, controller: GncController): void;
  step_frame(dtFrame: number): KernelStateView;
  getInterfaceManifest(): InterfaceManifest;
}
```

- **Zéro allocation dans la boucle interne** : tous les buffers temporaires (`k1..k4`, `yTmp`, forces, matrices $5\times 5$ ou $9\times 9$) sont pré-alloués dans `reset()`.
- **Déterminisme strict** : PRNG interne seedé (ex. Mulberry32 / Xoshiro128**) pour Dryden et bruit IMU — interdiction absolue de `Math.random()`.
- **Événements discrets exacts** : `step_frame` coupe exactement aux instants connus (`release_times_s[i]`, coupures/rallumages, séparation ombilical) pour éviter toute fuite d'ordre d'intégration.

### 3.2 Bus d'états contigu (`Float64Array`) et précision au sol

Pour préserver 15 chiffres significatifs sur les déflexions millimétriques des pinces ($z_{eq} \approx -1{,}8\text{ mm}$ sous $k = 2{,}5\times 10^7\text{ N/m}$), la position est intégrée en **déplacement relatif au pas de tir** $\Delta \mathbf{r}_{ECI}(t) = \mathbf{r}_{ECI}(t) - \mathbf{r}_{ECI,0}$ (la position absolue $\mathbf{r}_{ECI} = \mathbf{r}_{ECI,0} + \Delta\mathbf{r}_{ECI}$ n'est recomposée que pour la gravité $J_2$ et la géodésie WGS-84).

| Sous-système | Indices | Variables | Unités SI | Couche d'activation |
|---|---|---|---|---|
| 6-DOF Translation relative | 0..2 | $\Delta \mathbf{r}_{ECI}$ | m | N1 |
| 6-DOF Vitesse inertielle | 3..5 | $\mathbf{v}_{ECI}$ | m/s | N1 |
| 6-DOF Attitude (quaternion) | 6..9 | $\mathbf{q}_{B/I} = [w, x, y, z]$ | — (renormalisé sur $S^3$) | N1 |
| 6-DOF Vitesse angulaire corps | 10..12 | $\boldsymbol{\omega}_B = [p, q, r]$ | rad/s | N1 |
| Masse instantanée | 13 | $m$ | kg | N1 |
| Ballottement 3D (mode 1, Y/Z) | 14..17 | $\rho_{sy}, \rho_{sz}, \dot\rho_{sy}, \dot\rho_{sz}$ | m, m/s | N2/N3 |
| Flexion 3D (2 modes × Y/Z) | 18..25 | $\eta_{1y}, \eta_{2y}, \eta_{1z}, \eta_{2z}$ et dérivées | $\text{m}\sqrt{\text{kg}}$, $\text{m}\sqrt{\text{kg}}/\text{s}$ | N2/N3 |
| Actionneur EMA ordre 5 (Y/Z) | 26..35 | $[\beta, \dot\beta, \theta_m, \dot\theta_m, i_q]_{y,z}$ | rad, rad/s, A | N2/N3 |
| Filtres GNC (notch 2 axes) | 36..39 | $[z_{1y}, z_{2y}, z_{1z}, z_{2z}]$ | — | N2 |
| Turbulence Dryden (2 axes) | 40..43 | $[d_{1y}, d_{2y}, d_{1z}, d_{2z}]$ | — | N2 |

Les états des sous-systèmes désactivés restent à zéro et ne sont pas intégrés (coût nul en N1).

---

## 4. Traitement de la raideur (multi-cadence + exponentiel exact)

D'après le spectre de raideur réel mesuré sur le code v6/N2 :
- **Propulsion 0D** ($\tau_c \sim 1\text{–}3\text{ ms}$) : tabulée hors ligne par l'oracle Python `propulsion_0d.py` dans `data/tables/propulsion_0d_*.json` (interpolation $C^1$ sur $t$, puis $F(p_a) = F_{\text{vide}} - p_a A_e$).
- **Boucle externe** ($h_{\text{ext}} = 10\text{ ms}$, RK4) : 6-DOF WGS-84, gravité $J_2$, atmosphère US76, Jorgensen 3D, masse/CG/inertie, gain scheduling $C^2$.
- **Boucle intermédiaire** ($h_{\text{mid}} = 2\text{ ms}$, RK4) : contact pinces/twang ($\omega \le 108\text{ rad/s} \implies \omega h_{\text{mid}} \approx 0{,}22 \ll 2{,}785$), flexion 3D, ballottement 3D, charges aéro réparties, GNC/notch, mécanique de l'EMA ($f_{\text{comp}} \approx 28{,}9\text{ Hz}$).
- **Équation électrique du courant stator EMA** ($\lambda_{\text{ema}} = -2\,077\text{ s}^{-1}$) : **intégration analytique exponentielle exacte** sur chaque sous-pas $h_{\text{mid}}$ (équation scalaire linéaire à coefficients constants sur le pas). Cela supprime totalement la contrainte $h \le 1{,}3\text{ ms}$ tout en conservant le modèle mécanique d'ordre 5 et la saturation en courant ($95\text{ A}$).
- **Recours mesuré** : un petit solveur Rosenbrock-2/BDF-2 (ou un noyau Rust → WASM derrière `step_frame`) ne sera envisagé **que si** un profilage réel ou le test de convergence montre une insuffisance du multi-cadence.

---

## 5. Couplages physiques exigés et les 5 preuves automatiques en CI

### 5.1 Les 6 bouclages obligatoires
1. **Propulsion ↔ 6-DOF ↔ Géométrie** : table moteur 0D → $T(t, p_a), \dot m(t) \to m(t), x_{CG}(m), \mathbf{I}(m), l_g(t), h(t)$ et instant de lâcher des pinces.
2. **Pinces & Twang ↔ 6-DOF ($\Delta\mathbf{r}_{ECI}$) ↔ Flexion** : liaisons bilatérales puis contact unilatéral + excitation ombilicale + libération asynchrone.
3. **Aéro 3D ↔ Flexion répartie (D1)** : effort normal de Jorgensen dans le plan $\alpha_{\text{tot}}$ projeté sur $\hat{\mathbf{n}}_\perp$, **réparti sur $N_s \ge 5$ tronçons** avec déformées modales $\phi_k(x_j)$ pour exciter $\eta_1, \eta_2$ (corrige le « zéro sur les modes » de la v6).
4. **Orr 3D (corps + ballottement + flexion + TWD)** : masse liquide, hauteur AIAA JSR 2021 et $f_{\text{slosh}}(a_{ax}, h)$ recalculés en continu ; amortissement de Miles ; effort inertiel tuyère $m_e l_e \ddot\beta$ (zéro TWD).
5. **Chaîne GNC complète** : $\theta_{\text{IMU}} = \theta + \sum \psi_k \eta_k + \text{bruit} \to$ Notch biquad $\to$ PD à gains programmés $C^2$ (quintique entre $z_{\text{tour}}$ et $z_{\text{blend}}$, puis selon $q_{\text{dyn}}, T$) $\to$ retard pur $\to$ EMA ordre 5.
6. **Extension Retour 1er étage (Étape 3)** : même noyau 6-DOF + gaz froid (flip), rallumage/ralenti min, facteur d'interaction rétropropulsive (hypothèse), grid fins (perte transsonique), contact jambes/barge, lois de guidage interchangeables.

### 5.2 Les 5 preuves automatiques (`npm test` / CI)
1. **Vérification du graphe d'interfaces** (`packages/specs`) : chaque sous-système déclare entrées/sorties (grandeur, unité SI, repère, producteur/consommateur) ; le vérificateur bloque toute sortie morte, entrée manquante ou double source.
2. **Tests de signe cause → effet** : un test unitaire par lien du graphe ($\beta > 0$, $\alpha > 0$, vent vers la tour, $\eta > 0 \to \text{IMU}$, TWD, atténuation notch à $f_0$).
3. **Invariants en boucle fermée** : repos exact, conservation d'énergie mécanique sans amortissement, masse consommée $= \int \dot m\,dt$, symétrie vent $+y/-y$, norme quaternion $|\|\mathbf{q}\|-1| < 10^{-12}$.
4. **Concordance marges fréquentielles ↔ simulation temporelle (C4)** : `packages/analysis` calcule les marges exactes (avec FRF directe $(j\omega I - A_p)^{-1}B_p$ au pas de tir pour éviter la singularité du double intégrateur $\lambda = 0$) ; la simulation temporelle couplée doit être **stable à $0{,}9\times$** et **divergente à $1{,}1\times$** de DM, HFGM et LFGM (100 % d'accord binaire).
5. **Test de convergence multi-cadence** : exécution avec $h_{\text{ext}} \in \{20, 10, 5, 2{,}5\}\text{ ms}$ et vérification de la pente $\log_2(e(h)/e(h/2)) \approx p$.

---

## 6. Contrats de validation contre l'oracle Python (`data/reference/`)

| Scénario | Origine (oracle `launchsim-vv-n2`) | Grandeurs comparées | Tolérances cibles |
|---|---|---|---|
| **S1** — Sphère Coriolis WGS-84 | `run_falling_sphere_wgs84_coriolis` | `alt_m`, `lon_deg`, `v_ned`, $\|\mathbf{q}\|-1$ | pos $< 10^{-3}\text{ m}$, vit $< 10^{-4}\text{ m/s}$, $\|\mathbf{q}\|-1 < 10^{-12}$ |
| **S2** — Ascension N2 (virage + creux) | `run_vertical_ascent_n2(PROGRAMME_N2)` | `alt_m`, `v_ned`, `mass`, `q_dyn`, `theta_deg` | $\Delta z/z < 10^{-4}$, $\Delta m < 10^{-2}\text{ kg}$, $\Delta q_{\max} < 50\text{ Pa}$ |
| **S3** — Démarrage moteur 0D/1D | `LiquidEngine0DModel.simulate_startup` | `pc_pa`, `thrust_n`, `mdot_noz`, `x_sep_m` | impulsion totale $< 0{,}1\ \%$, masse brûlée $< 0{,}1\ \%$ |
| **S4** — Pas de tir & twang asynchrone | `simulate_pad_liftoff_twang` (+ moteur 0D) | `z_up`, `y_lat`, `theta_deg`, `eta_twang` | $\Delta z, \Delta y < 10^{-2}\text{ m}$, $\Delta\theta < 0{,}05^\circ$ |
| **S5** — Rafale 1-cos à Max-Q (17 états) | `simulate_closed_loop_gust` (point N2) | `theta_deg`, `beta_deg`, `eta_1`, `eta_2`, `q_alpha` | $\Delta\theta, \Delta\beta < 0{,}05^\circ$, écart fréq. $< 0{,}5\ \%$ |
| **S6** — Concordance C4 (marges ↔ temps) | `packages/analysis` ↔ `packages/kernel` | verdict stable/divergent à $0{,}9\times / 1{,}1\times$ | 100 % d'accord binaire |
| **NASA** — Cas atmo 6 & 17 | CSV officiels NESC (externe) | trajectoire multi-simulateurs | enveloppe max − min des outils NESC |

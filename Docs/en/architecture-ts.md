# Architecture of the TypeScript Simulator (Headless-First, Verified Coupling)

- **Date**: 2026-12-08 (design document); repository layout (§ 2) updated on 2026-12-19 from the code. The other sections describe the design target of 08/12.
- **Status**: Architecture reference approved by Fred (evolution of note E sources/gemini-v7-diagnostics-et-note-archi-e.md and of the TypeScript decision 26).
- **Objective**: Specify a **100% code-first**, **headless**, **multi-vehicle** space simulator (generic reference micro-launcher, then Falcon 9), **multi-phase** (ascent + first-stage return), with **progressive fidelity N1 → N2 → N3**, whose multi-physics coupling is guaranteed by construction and automatically checked in CI (tests, without real flight telemetry).

---

## 1. Non-negotiable principles

1. **Nothing powerful locked inside the UI**:
   - No physical equation, no trajectory computation, no GNC law, no linearization, no Bode/pole/margin computation, no Monte Carlo campaign lives in HTML, Canvas, React or Three.js code.
   - Everything runs in strict TypeScript under **Node** (CLI, unit tests, batch campaigns) and in the **browser** (ES module / Web Worker) from the **same source code**.
   - The interfaces (`apps/`) are **thin views** that send a typed configuration and display read-only snapshots (`KernelStateView`) or results from `packages/analysis`.
2. **A single source of truth per vehicle**:
   - All subsystems (6-DOF, launch pad, aero, propulsion, slosh, bending, GNC, return) read a single validated `VehicleSpec` (`data/vehicles/*.json`).
   - Every numerical value carries its provenance (`source` or `hypothese`, per the project provenance rule).
3. **Real, auditable physical coupling**:
   - No module is developed “on the side” in an isolated script without being wired to the kernel's state and force bus.
   - Each fidelity level (**N1 / N2 / N3**) is switched on or off by a configuration flag (`PhysicsFlags`) on the **same** kernel.
4. **Exact role of Python**:
   - `prototypes/launchsim-vv-n2/` is frozen as an **offline reference oracle** and a pre-computation tool for stage 1 (export of the 0D propulsion tables, future CEA/CFD pre-computations, CSV scenarios S1–S5).
   - The **official NASA/TM-2015-218675 CSVs** are the independent external oracle for the 6-DOF.

---

## 2. Repository organization (TypeScript monorepo)

```text
Projetfusee/
├── data/
│   ├── vehicles/            # generique.json (N2), falcon9.json, generique_retour.json (micro-launcher return assumptions)
│   ├── gel/                 # Frozen-physics fingerprints (test physique_gelee.test.ts)
│   ├── tables/              # Generated contracts (propulsion_0d_generique.json, future aero tables)
│   ├── gnc/                 # Scheduled gains and micro-launcher flight points, with provenance (tvc_gains_generique.json)
│   ├── campaigns/           # Batch campaigns (falcon9_enveloppe_atterrissage.json, maxq_gain_sweep.json)
│   ├── artifacts/           # Reference traceability artifacts (vehicles, tunings, runs, studies)
│   └── reference/           # Scenarios S1..S5 exported by the Python oracle (+ NASA folders)
├── packages/
│   ├── specs/               # Strict TS types, JSON validation, SI units, interface registry, translation tr(fr, en)
│   ├── kernel/              # Coupled physics kernel (Float64Array, zero alloc, step_frame, multi-rate), first-stage return
│   ├── gnc/                 # Gain-scheduled PD + notch controller, Stateflow state machine, neural networks,
│   │                        # actuator mixer, landing laws (1D hoverslam, ZEM/ZEV + spring, so-called “convex” law)
│   ├── analysis/            # Linearization (incl. direct FRF on the pad), Francis QR, Bode, 4 margins, LHS;
│   │                        # tuning bench (tuning_bench.ts: flights, returns, criteria, robustness, maps, link), experiments,
│   │                        # assumptions registry, frozen-physics fingerprints, verification checks (verification_runs_*.ts)
│   └── cli/                 # Headless runner: verify, falcon9, batch, e2e-batch, audit, seed-artifacts
├── apps/                    # Thin views: the equations come from the packages
│   ├── index.html, shell.ts # Shell: menu, FR / EN buttons, audio player (bibliotheque.html: page 1)
│   ├── etude/               # Case study 2a → 2d: vehicle, physics, controller (steps ① to ⑥), simulation
│   ├── regulateur/          # Simulink-style controller window (wired to kernel + analysis)
│   ├── physiques/           # Educational page driven by catalogue/physiques.json
│   ├── reglage/             # Tuning bench (takeoff and return, two vehicles); heavy computations in a Web Worker
│   ├── verification/        # Verification tab: checks recomputable in the browser
│   ├── tracabilite/         # Artifact traceability graph
│   ├── cockpit-3d/          # Unified Three.js 3D view (Falcon 9 takeoff + return)
│   ├── mobile/              # Phone version (read-only simulations)
│   ├── shared/              # Modules shared by the views (3D scenes, bench, HTML translation, Web Worker)
│   └── public/              # Static files (audio, icons, copies of the primary sources in preuves/)
├── scripts/                 # Export and publication of the public repository
├── .github/workflows/ci.yml # Continuous integration: typecheck, tests, end-to-end CLI, build
├── Docs/                    # Guide, architecture (this document), article, release notes; Docs/en/: English version
├── catalogue/               # Verified catalogue of the embedded physics
└── prototypes/              # Historical prototypes and the launchsim-vv-n2 Python oracle
```

---

## 3. Kernel contract (`packages/kernel`)

### 3.1 Public interface `LaunchKernel`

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
  distributedAeroFlex: boolean; // D1: aero loads distributed over >= 5 sections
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
  readonly state: Float64Array;     // contiguous state vector (read-only)
  readonly diag: Float64Array;      // alt, v_air, mach, q_dyn, alpha, q_alpha, clearance, beta_y, beta_z, thrust, mass
  readonly events: readonly KernelEvent[];
}

export interface LaunchKernel {
  reset(vehicle: VehicleSpec, scenario: ScenarioSpec, controller: GncController): void;
  step_frame(dtFrame: number): KernelStateView;
  getInterfaceManifest(): InterfaceManifest;
}
```

- **Zero allocation in the inner loop**: all temporary buffers (`k1..k4`, `yTmp`, forces, $5\times 5$ or $9\times 9$ matrices) are pre-allocated in `reset()`.
- **Strict determinism**: seeded internal PRNG (e.g. Mulberry32 / Xoshiro128**) for Dryden and IMU noise — absolute ban on `Math.random()`.
- **Exact discrete events**: `step_frame` cuts exactly at known instants (`release_times_s[i]`, cutoffs/relights, umbilical separation) to avoid any integration-order leakage.

### 3.2 Contiguous state bus (`Float64Array`) and precision on the ground

To preserve 15 significant digits on the millimeter-scale deflections of the clamps ($z_{eq} \approx -1.8\text{ mm}$ under $k = 2.5\times 10^7\text{ N/m}$), position is integrated as a **displacement relative to the launch pad** $\Delta \mathbf{r}_{ECI}(t) = \mathbf{r}_{ECI}(t) - \mathbf{r}_{ECI,0}$ (the absolute position $\mathbf{r}_{ECI} = \mathbf{r}_{ECI,0} + \Delta\mathbf{r}_{ECI}$ is recomposed only for $J_2$ gravity and WGS-84 geodesy).

| Subsystem | Indices | Variables | SI units | Activation layer |
|---|---|---|---|---|
| 6-DOF relative translation | 0..2 | $\Delta \mathbf{r}_{ECI}$ | m | N1 |
| 6-DOF inertial velocity | 3..5 | $\mathbf{v}_{ECI}$ | m/s | N1 |
| 6-DOF attitude (quaternion) | 6..9 | $\mathbf{q}_{B/I} = [w, x, y, z]$ | — (renormalized on $S^3$) | N1 |
| 6-DOF body angular velocity | 10..12 | $\boldsymbol{\omega}_B = [p, q, r]$ | rad/s | N1 |
| Instantaneous mass | 13 | $m$ | kg | N1 |
| 3D slosh (mode 1, Y/Z) | 14..17 | $\rho_{sy}, \rho_{sz}, \dot\rho_{sy}, \dot\rho_{sz}$ | m, m/s | N2/N3 |
| 3D bending (2 modes × Y/Z) | 18..25 | $\eta_{1y}, \eta_{2y}, \eta_{1z}, \eta_{2z}$ and derivatives | $\text{m}\sqrt{\text{kg}}$, $\text{m}\sqrt{\text{kg}}/\text{s}$ | N2/N3 |
| 5th-order EMA actuator (Y/Z) | 26..35 | $[\beta, \dot\beta, \theta_m, \dot\theta_m, i_q]_{y,z}$ | rad, rad/s, A | N2/N3 |
| GNC filters (notch, 2 axes) | 36..39 | $[z_{1y}, z_{2y}, z_{1z}, z_{2z}]$ | — | N2 |
| Dryden turbulence (2 axes) | 40..43 | $[d_{1y}, d_{2y}, d_{1z}, d_{2z}]$ | — | N2 |

The states of disabled subsystems stay at zero and are not integrated (zero cost in N1).

---

## 4. Handling stiffness (multi-rate + exact exponential)

From the real stiffness spectrum measured on the v6/N2 code:
- **0D propulsion** ($\tau_c \sim 1\text{–}3\text{ ms}$): tabulated offline by the Python oracle `propulsion_0d.py` into `data/tables/propulsion_0d_*.json` ($C^1$ interpolation on $t$, then $F(p_a) = F_{\text{vac}} - p_a A_e$).
- **Outer loop** ($h_{\text{ext}} = 10\text{ ms}$, RK4): WGS-84 6-DOF, $J_2$ gravity, US76 atmosphere, 3D Jorgensen, mass/CG/inertia, $C^2$ gain scheduling.
- **Intermediate loop** ($h_{\text{mid}} = 2\text{ ms}$, RK4): clamp/twang contact ($\omega \le 108\text{ rad/s} \implies \omega h_{\text{mid}} \approx 0.22 \ll 2.785$), 3D bending, 3D slosh, distributed aero loads, GNC/notch, EMA mechanics ($f_{\text{comp}} \approx 28.9\text{ Hz}$).
- **Electrical equation of the EMA stator current** ($\lambda_{\text{ema}} = -2{,}077\text{ s}^{-1}$): **exact exponential analytical integration** over each $h_{\text{mid}}$ substep (scalar linear equation with constant coefficients over the step). This completely removes the $h \le 1.3\text{ ms}$ constraint while keeping the 5th-order mechanical model and the current saturation ($95\text{ A}$).
- **Measured fallback**: a small Rosenbrock-2/BDF-2 solver (or a Rust → WASM kernel behind `step_frame`) will be considered **only if** real profiling or the convergence test shows the multi-rate scheme to be insufficient.

---

## 5. Required physical couplings and the 5 automatic proofs in CI

### 5.1 The 6 mandatory feedback loops
1. **Propulsion ↔ 6-DOF ↔ Geometry**: 0D engine table → $T(t, p_a), \dot m(t) \to m(t), x_{CG}(m), \mathbf{I}(m), l_g(t), h(t)$ and clamp release instant.
2. **Clamps & Twang ↔ 6-DOF ($\Delta\mathbf{r}_{ECI}$) ↔ Bending**: bilateral constraints then unilateral contact + umbilical excitation + asynchronous release.
3. **3D Aero ↔ Distributed bending (D1)**: Jorgensen normal force in the $\alpha_{\text{tot}}$ plane projected onto $\hat{\mathbf{n}}_\perp$, **distributed over $N_s \ge 5$ sections** with mode shapes $\phi_k(x_j)$ to excite $\eta_1, \eta_2$ (fixes the “zero on the modes” of v6).
4. **3D Orr (body + slosh + bending + TWD)**: liquid mass, AIAA JSR 2021 height and $f_{\text{slosh}}(a_{ax}, h)$ recomputed continuously; Miles damping; nozzle inertial force $m_e l_e \ddot\beta$ (zero TWD).
5. **Complete GNC chain**: $\theta_{\text{IMU}} = \theta + \sum \psi_k \eta_k + \text{noise} \to$ biquad Notch $\to$ $C^2$ gain-scheduled PD (quintic between $z_{\text{tower}}$ and $z_{\text{blend}}$, then by $q_{\text{dyn}}, T$) $\to$ pure delay $\to$ 5th-order EMA.
6. **First-stage Return extension (Step 3)**: same 6-DOF kernel + cold gas (flip), relight/minimum throttle, retropropulsive interaction factor (assumption), grid fins (transonic loss), leg/barge contact, interchangeable guidance laws.

### 5.2 The 5 automatic proofs (`npm test` / CI)
1. **Interface graph verification** (`packages/specs`): each subsystem declares inputs/outputs (quantity, SI unit, frame, producer/consumer); the verifier blocks any dead output, missing input or double source.
2. **Cause → effect sign tests**: one unit test per graph link ($\beta > 0$, $\alpha > 0$, wind toward the tower, $\eta > 0 \to \text{IMU}$, TWD, notch attenuation at $f_0$).
3. **Closed-loop invariants**: exact rest, conservation of mechanical energy without damping, consumed mass $= \int \dot m\,dt$, wind $+y/-y$ symmetry, quaternion norm $|\|\mathbf{q}\|-1| < 10^{-12}$.
4. **Frequency margins ↔ time simulation agreement (C4)**: `packages/analysis` computes the exact margins (with direct FRF $(j\omega I - A_p)^{-1}B_p$ on the pad to avoid the double-integrator singularity $\lambda = 0$); the coupled time simulation must be **stable at $0.9\times$** and **divergent at $1.1\times$** of DM, HFGM and LFGM (100% binary agreement).
5. **Multi-rate convergence test**: run with $h_{\text{ext}} \in \{20, 10, 5, 2.5\}\text{ ms}$ and check the slope $\log_2(e(h)/e(h/2)) \approx p$.

---

## 6. Validation contracts against the Python oracle (`data/reference/`)

| Scenario | Origin (`launchsim-vv-n2` oracle) | Quantities compared | Target tolerances |
|---|---|---|---|
| **S1** — WGS-84 Coriolis sphere | `run_falling_sphere_wgs84_coriolis` | `alt_m`, `lon_deg`, `v_ned`, $\|\mathbf{q}\|-1$ | pos $< 10^{-3}\text{ m}$, vel $< 10^{-4}\text{ m/s}$, $\|\mathbf{q}\|-1 < 10^{-12}$ |
| **S2** — N2 ascent (turn + thrust dip) | `run_vertical_ascent_n2(PROGRAMME_N2)` | `alt_m`, `v_ned`, `mass`, `q_dyn`, `theta_deg` | $\Delta z/z < 10^{-4}$, $\Delta m < 10^{-2}\text{ kg}$, $\Delta q_{\max} < 50\text{ Pa}$ |
| **S3** — 0D/1D engine start | `LiquidEngine0DModel.simulate_startup` | `pc_pa`, `thrust_n`, `mdot_noz`, `x_sep_m` | total impulse $< 0.1\ \%$, burned mass $< 0.1\ \%$ |
| **S4** — Launch pad & asynchronous twang | `simulate_pad_liftoff_twang` (+ 0D engine) | `z_up`, `y_lat`, `theta_deg`, `eta_twang` | $\Delta z, \Delta y < 10^{-2}\text{ m}$, $\Delta\theta < 0.05^\circ$ |
| **S5** — 1-cos gust at Max-Q (17 states) | `simulate_closed_loop_gust` (N2 point) | `theta_deg`, `beta_deg`, `eta_1`, `eta_2`, `q_alpha` | $\Delta\theta, \Delta\beta < 0.05^\circ$, freq. deviation $< 0.5\ \%$ |
| **S6** — C4 agreement (margins ↔ time) | `packages/analysis` ↔ `packages/kernel` | stable/divergent verdict at $0.9\times / 1.1\times$ | 100% binary agreement |
| **NASA** — Atmos cases 6 & 17 | Official NESC CSVs (external) | multi-simulator trajectory | max − min envelope of the NESC tools |

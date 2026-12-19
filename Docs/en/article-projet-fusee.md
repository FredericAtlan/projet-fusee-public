# Designing and verifying a multi-physics space simulator in headless TypeScript

> **Status**: technical article of 08/12/2026, written before the independent audit of 12/12; reservations added on 19/12 in the text (§ 4 and § 5). Complete rewrite on figures that are **executed and reproducible**
> (replaces the draft `launchsim-vv.html`).  
> **Reproducibility**: the figures in the tables can be checked with `npm run cli -- verify`, `npm run cli -- falcon9 --verbose` and the
> `batch` campaign of § 7 (rechecked on 19/12/2026); `npm test` had 37 tests when this was written, 290 on 19/12. No real flight telemetry was used to validate these results.

---

## 1. Why a headless TypeScript simulator — and why verification comes before 3D

Building a 3D animation of a rocket taking off takes a few hours. Building a simulator in which the 6-DOF flight
equations, the atmosphere, structural bending, propellant slosh, the electromechanical nozzle actuator
and the return guidance are **truly coupled** and **verified against independent external references**
is a different job.

Over the first prototypes, systematic code auditing taught us two hard lessons:

1. **Never lock the physics inside the graphical interface.** A 3D cockpit that embeds its own equations
   inevitably diverges from the computation bench. In our architecture (`packages/` vs `apps/`), the same strict
   TypeScript code runs under **Node.js** (automated tests, CLI, batch campaigns) and in the **browser** (via Vite). The
   interfaces (`apps/regulateur`, `apps/physiques`, `apps/cockpit-3d`) are thin views that contain no
   differential equation.
2. **Never trust an unreproduced figure.** Every vehicle parameter explicitly carries its
   provenance (`officiel`, `estimation_publique` or `hypothese`), and every physics building block is validated either against
   official **NASA/NESC** files, or against a frozen independent Python oracle (`prototypes/launchsim-vv-n2/`),
   or by direct agreement between frequency analysis and nonlinear time simulation.

---

## 2. The architecture at a glance

```text
data/              -> Single sourced vehicles (generique.json, falcon9.json), 0D tables, batch campaigns, NASA envelopes
packages/specs     -> SI-typed contracts, JSON validation, automatic interface-graph auditor
packages/kernel    -> Coupled Float64Array(44) kernel, WGS-84 6-DOF, US76, Jorgensen, Orr + D1, Strang EMA, first-stage return
packages/gnc       -> Interchangeable laws: PD+notch, C² quintic gains, 1D hoverslam, closed form, convex with free t_f*
packages/analysis  -> Francis QR, direct complex resolvent, 4 exact margins, C4, deterministic LHS, CSV/JSON batch
packages/cli       -> Full verification (`verify`), Falcon 9 championship (`falcon9`), campaigns (`batch`)
apps/              -> Thin Vite + TypeScript + Three.js views (library, case study, tuning bench, verification, phone…)
```

The choice of **TypeScript** makes it possible to run a single kernel with no allocation in the inner loop (pre-allocated
`Float64Array`s, relative displacement $\Delta\mathbf{r}_{ECI}$ to preserve 15 significant digits on the
millimeter-scale deflections of the hold-down clamps).

---

## 3. What confrontation with the real NASA files revealed

Before adding any complexity, the rigid 6-DOF kernel (**N1** layer) was confronted with the official CSV files
of the **NASA/TM-2015-218675** campaign (*Check-Cases for Verification of 6-DOF Flight Vehicle Simulations*,
downloaded from `nescacademy.nasa.gov/flightsim/2015`).

On the **Atmos 06** case (fall of a 1-slug sphere, constant $C_D = 0.10$, from 30,000 ft over a rotating WGS-84
ellipsoidal Earth with $J_2$ gravity and the US 1976 atmosphere), NASA's 6 official simulators agree
on the final altitude at **4,963.50 ± 0.19 m** (total spread of `0.273 m`).

The direct confrontation immediately revealed a hidden bug in the previous Python prototype: it wrongly applied
a transonic drag bump to the $C_D = 0.10$ sphere, introducing a deviation of **+28.1 m** from
NASA. Once the `transonicDragBump: false` flag was properly isolated in our TypeScript kernel:

| N1 verification | Measured result (`npm run cli -- verify`) |
|---|---|
| **NASA Atmos 06** (official envelope of 6 simulators) | **`0.0000 m`** outside the envelope (`5.6 mm` vs mean, eastward Coriolis at `2.9×10⁻⁵ m/s`) |
| **Scenario S1** (Coriolis sphere vs Python oracle) | `4.92×10⁻⁷ m` over 30 s, $\|\mathbf{q}\| - 1 = 0$ |
| **Scenario S2** (N2 ascent 120 s / 46.7 km, thrust dip) | `0.0006 m` in altitude, `16 mg` in mass, `0.00 Pa` on Max-Q |
| **Scenario S3** (0D propulsion table) | `0.00000 %` on total impulse and consumed mass |

---

## 4. N2/N3 multi-physics coupling and the 5 automatic proofs

The central difficulty of a slender launcher is not the rigid 6-DOF, but the coupling between the **flexible structure**
($f_1 \approx 3.6\text{ Hz}$), **propellant slosh** (AIAA JSR 2021 cylindrical model + Miles baffle
damping), **modal slopes seen by the IMU**, the **notch filter (biquad)**, and the **5th-order
electromechanical actuator (EMA)** whose stator electrical pole is very stiff ($\lambda_{i_q} \approx -2{,}077\text{ s}^{-1}$).

Rather than embedding a heavy implicit solver in the browser, the scalar linear equation of the current $i_q$ is
integrated by **exact exponential Strang splitting**, which completely eliminates the electrical stiffness constraint
while keeping a measured convergence order above **1.85** and a maximum deviation of **`2.1×10⁻⁴ deg`** in pitch
(`9.7×10⁻⁴ deg` in gimbal angle, measured on 19/12) from the Python oracle integrated by SciPy's implicit `Radau` solver on the 15 m/s gust (scenario **S5**, 17 coupled states).

Five proofs run automatically in `npm test`:

1. **Interface graph audit** (`packages/specs`): `11 subsystems`, `52 typed signals`, `0` dead outputs or orphan inputs.
2. **Cause → effect tests and invariants**: exact conservation of mechanical energy without damping ($< 10^{-6}$), wind symmetry, sign of each loop.
3. **D1 effect (aero loads distributed over 6 sections on bending)**: unlike models that apply no aero load to the flexible modes, distribution over 6 sections quantifies the real effect at Max-Q (`LFGM 6.73 → 6.63 dB`, `HFGM 10.80 → 11.19 dB`, `PM 35.4° → 37.5°`, `DM 171.0 → 182.4 ms`).
4. **9-state pad analysis without Jordan singularity**: at $q_{\text{dyn}} = 0$, the state matrix has a pure double integrator ($\lambda = 0$) that makes modal inversion singular. Direct evaluation of the resolvent $(j\omega I - A_p)^{-1}B_p$ solves the problem cleanly and confirms that the $2.8\text{ Hz}$ twang mode requires its notch filter. Reservation: the margins obtained on the pad are small (HFGM 1.21 dB, PM 4.8°, DM 9.7 ms); the CLI's `PASS` only means “stable”.
5. **C4 agreement of frequency margins ↔ time simulation**: by multiplying the loop gain or injecting a pure delay into the nonlinear 17-state time simulator at $0.9\times$ and $1.1\times$ of the computed margins (DM, HFGM, LFGM), we obtain **6/6 binary agreements** (stable below, divergent above).

---

## 5. Product milestone: Falcon 9 Block 5, ascent and first-stage return

The first documented real vehicle in the repository is the **Falcon 9 Block 5** (`data/vehicles/falcon9.json`):
- **Official data** verified on `spacex.com` and in the *Falcon Payload User's Guide* (May 2025): 70 m, Ø 3.7 m, 549,054 kg at liftoff, 7,605 kN at sea level on 9 Merlin 1D, 981 kN MVac, Merlin minimum throttle 57%;
- **Public estimates and explicitly labeled assumptions** for quantities not published by SpaceX (first-stage dry mass 25.6 t, grid-fin transonic efficiency loss `-45 %` around Mach 1, supersonic retropropulsive shielding factor `0.35` during the entry burn).

### 6-DOF ascent to MECO (`RocketKernel`, LC-39A)
- $T/W_0 = 1.41$, **Max-Q = 30.5 kPa** at `t = 63.7 s`, **MECO** at `t = 162 s` (`83.2 km`, `2,916 m/s`, `Mach 10.49`, mass `138.1 t`).

### Full return MECO → Barge (`582.0 km`, apogee `151.9 km`) and so-called “convex” guidance at $T_{\min}/W > 1$

At the end of the flight, a nearly empty first stage cannot hover: even at minimum throttle (57%),
a single Merlin pushes harder than the stage's weight ($T_{\min}/W \approx 1.68$). A convex formulation with a
**fixed final time** that is too long mechanically fails because it violates the lower thrust bound $a_{\min}$.

By solving a 1D optimization on the **free final time $t_f^*$** (`ConvexFreeTfGuidance`, `< 1 ms` per recomputation at
5 Hz) that strictly enforces $a_{\min} \le \|\mathbf{u}_k\| \le a_{\max}$ at all nodes (no zero-thrust
slice) with a **2.5 s lateral lead** before the terminal vertical gate, the convex guidance works in
closed loop and is compared directly with two other interchangeable laws behind the same `LandingGuidanceLaw` interface:

| Guidance law | Terminal hoverslam (10 dispersed cases) | Full return MECO → Barge (5 cases, `582 km`) | `x0 × wind` batch grid (18 cases) |
|---|---:|---:|---:|
| `hoverslam-1d-vertical` | **4 / 10** (`max\|x\| = 225 m`) | **0 / 5** (`max\|x\| = 824 m`) | **1 / 18** (`6 %`) |
| `closed-form-spring` (ZEM/ZEV + spring) | **9 / 10** (`max\|x\| = 2.1 m`, `3,586 kg`) | **5 / 5** (`max\|x\| = 2.5 m`, `14,755 kg`) | **15 / 18** (`83 %`) |
| `convex-free-tf` (free final time $t_f^*$) | **9 / 10** (**lands `+225 m`**, `3,676 kg`) | **5 / 5** (`max\|x\| = 5.7 m`, `14,876 kg`) | **13 / 18** (`72 %`) |

The result is honest and instructive: the closed-form law consumes slightly less propellant (~85–120 kg)
and dominates the combined wind + moderate offset envelope, whereas the convex guidance at $t_f^*$ unlocks large
lateral offsets (`+225 m` landed at `x = -2.8 m`, `vx = -0.96 m/s`) with softer vertical contacts (`≤ 1.0 m/s`).

**Reservation (independent audit of 12/12)**: the “plan” of the `convex-free-tf` law is the analytical minimum-energy solution for an acceleration linear in time; the thrust bounds are only checked afterwards and it is not a G-FOLD-type convex optimization. On 300 fresh draws, the same law without its plan (ablation) lands as many cases and uses 2% less propellant: the plan brings no measurable gain. The $T_{\min}/W > 1$ constraint is worked around by the ignition rule and the terminal gate, not solved by the plan. The law still has to be renamed (open decision).

---

## 6. Current limits (what the simulator does not claim to do)

- **No CFD or resolved flow**: aerodynamics relies on Jorgensen (NASA TR R-474), a parametric transonic bump, and assumption factors for retropropulsive shielding and grid-fin choking.
- **Full return in 2D, round non-rotating Earth plane**: the MECO → barge return (`first_stage_return.ts`) is not yet coupled to the full WGS-84 6-DOF with Earth rotation and 3D RTLS boostback.
- **Ascent and return not chained**: the return starts from default separation conditions, not from the final state of the simulated ascent.
- **0D propulsion tabulated offline**: the chamber/turbopump is pre-computed by the Python oracle and then interpolated ($C^1$) in the real-time kernel; no high-frequency acoustic instability (POGO) is modeled.

---

## 7. Reproducing everything locally

```bash
npm install
npm run typecheck                  # Strict TypeScript compilation (0 errors)
npm test                           # 290 tests (19/12): C4 coupling, NASA, Falcon 9, catalogue, bench, frozen physics…
npm run cli -- verify              # Full dashboard N1 + N2 + D1 + C4 + Falcon 9
npm run cli -- falcon9 --verbose   # Detailed championship of the 3 guidance laws
npm run cli -- batch data/campaigns/falcon9_enveloppe_atterrissage.json
npm run dev                        # Opens the application (library, case study, tuning bench, verification…)
```

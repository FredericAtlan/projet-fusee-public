# Getting Started Guide — Projet Fusée

Projet Fusée is an **educational** space launcher simulator: you tune controllers for the **takeoff** and the **return to ground** of two vehicles (a Falcon 9 Block 5 and a 19 m micro-launcher) and check that the system simulation holds up.

> **What the application is, and is not.** The calculations are verified against one another (130 checks that can be recomputed in the application — at the last recomputation: 128 passed, 2 known and acknowledged defects, 0 failures —, 290 automated tests, mutants played against the code), but **no real flight telemetry** was used to validate them. Many values are declared assumptions (Merlin 1D Isp, micro-launcher return conditions…). The results are consistent and demonstrable, not validated against a real flight.

## Running the application
```bash
npm install
npm run dev          # development server; open the printed address
```
Tests and verifications:
```bash
npm run typecheck
npm test
npm run cli -- e2e-batch   # takeoff and return of both vehicles, end to end
```

## The pages (top menu)
| Page | What it is for |
|---|---|
| **1. Library** | Case studies on a 3D background (Falcon 9, micro-launcher). |
| **2. Case study (2a → 2d)** | Guided path: vehicle, active physics, controller, 6-DOF simulation. |
| **Traceability (Graph)** | What derives from what: studies, tunings, runs. |
| **Physics catalogue** | The 31 modeled physical phenomena, their equations, their code, their limits. |
| **Verification** | The checks that can be recomputed in the browser (“Recompute all”), with their level of proof and what is not verified. |
| **Tuning bench** | **The heart of the demonstration** (see below). |

## The tuning bench in five minutes
1. Choose the vehicle (micro-launcher or Falcon 9).
2. Set the takeoff gains (kp, kd, ki, notch filter, wind) or the landing law (corridor, gate, tilt, anticipation, wind), then **Run**.
3. Read the **criteria table**: flight without divergence, angle of attack < 20° (above 5 kPa of dynamic pressure), gimbal deflection below the stop, bending deflection < 50 mm, minimum altitude at the end of the run (15 km at 100 s), margins (gains ≥ 6 dB, phase ≥ 30°, delay ≥ 100 ms, stable); for the micro-launcher, the margins are shown at six flight points and four of them count toward compliance (liftoff and burnout are assumed points); for the Falcon 9, all six points of the simulated trajectory count. For the return: touchdown, contact velocities, distance from the target, tilt, propellants.
4. Look at the curves and, for the return, the **animation** of the fall and braking.
5. **💾 Keep this tuning** to compare it with others (the table persists from one session to the next); **export / import** the list as JSON, or download the **CSV** of the last computation.
6. **🗺 Maps**: the kp × kd map replays the takeoff for 49 gain pairs (green compliant, amber “fragile”: it flies but a criterion is out of limits, red: it tumbles); the return map does the same for maximum tilt × lateral anticipation (cells landed 3 times out of 3: nominal and wind ±2 m/s). Clicking a cell applies its values. **🔗 Copy the link to this tuning** encodes the tuning in the address so it can be shared.
7. **🎯 Rank the assumptions** (“Which assumptions matter most?” card) ranks the unsourced assumptions by measured effect on the verdicts: those at the top should be sourced first. **Challenges**: six hard objectives (three have a known solution, three are open); your successes are kept.
8. **🧪 Robustness**: replays the tuning with deviations (gains, sensor delay, slow servo, notch filter, wind; for the return: wind, mass, thrust, drag) and tells how many cases remain compliant (13 cases for takeoff, 9 for the return). A tuning that flies but fails these tests is fragile.

The **learning path** (top right) offers nine ready-made experiments: a tuned takeoff, a broken tuning, a fragile tuning, wind, the old ground-speed guidance, a delayed sensor, an engine failure, the return, the return in wind.

The **options** (off by default) add a realistic sensor (noise, delay), the failure of one engine out of nine, a hydraulic-type servo, or the **old ground-speed guidance** (to see why wind made the micro-launcher tumble).

In the margins table, the **Nichols** column is an informative warning (the curve enters the ±6 dB / ±30° template): it does not count toward compliance. The maps and robustness tests are computed in the background (progress bar); the bench **keeps your tuning** from one visit to the next and can **overlay** kept tunings on the curves.

## How to read a result
- A takeoff can **fly and still be out of criteria**: the margins tell whether the tuning would withstand a slightly different delay or bending.
- At the bottom of the bench, the **assumptions table** lists the unsourced values used by the vehicle, the range over which the result holds and the measured effect (with a pointer to the knowledge-base sheet).
- **Falcon 9**: its margins are computed at six points of the simulated trajectory; its default gains are kp 3.0 / kd 2.5.
- **Measured limits to know**: the micro-launcher return tolerates ±2 m/s of wind, ±5% of mass, ±5% of drag; the micro-launcher ascent does not tumble up to about 19.5 m/s of wind, but from 18 m/s the gimbal deflection hits its stop and the takeoff falls outside the criteria (open challenge); the return is a nearly vertical concept (cutoff at 12 km, 500 m/s, 89°).

## Frozen physics and changes
`data/gel/` contains 198 fingerprints of reference results (takeoffs, returns, margins), recomputed by `packages/analysis/tests/physique_gelee.test.ts`. A test fails if the physics changes without saying so. To change it deliberately: see `data/gel/LISEZMOI.md`.

## Language and phone
- The **FR / EN** buttons in the header switch the whole interface between French and English; the browser remembers the choice, and `?lang=en` in the address opens the English version directly. On the command line: `FUSEE_LANG=en npm run cli -- e2e-batch`.
- On a narrow screen (600 px or less), the application opens a **phone version**: the real 3D simulations, read-only (Falcon 9: ascent, full flight, landing; micro-launcher: ascent), the actuator mixer and the list of 31 physics. Tuning is done on a computer; the phone version offers a link to the full site.

## Other documents
- Code architecture: [architecture-ts.md](architecture-ts.md); technical article: [article-projet-fusee.md](article-projet-fusee.md).
- Release notes: [0.2.0](notes-de-version-0.2.0.md), [0.2.1](notes-de-version-0.2.1.md), [0.2.2](notes-de-version-0.2.2.md), [0.2.3](notes-de-version-0.2.3.md), [0.2.4](notes-de-version-0.2.4.md), [0.3.0](notes-de-version-0.3.0.md), [0.3.1](notes-de-version-0.3.1.md), [0.3.2](notes-de-version-0.3.2.md).

## Going further
- The known limits of each version are listed at the end of its release notes.

## Frequently asked questions
- **Why “fragile” when the rocket flies?** Because the margins (gain, phase, delay) are out of limits: in a perfect simulation the flight holds, but a small delay or a slightly different bending would make it diverge.
- **Why does the micro-launcher return tolerate only 2 m/s of wind?** 80 s of fall in wind shifts the arrival point by hundreds of meters, which the final braking (7 s) cannot make up (sheet 90). Going further requires a different return concept.
- **Are the results real?** Not validated: no telemetry. The assumptions table at the bottom of the bench says what has no source.
- **How do I find a tuning again?** “Keep this tuning”, or the shareable link.

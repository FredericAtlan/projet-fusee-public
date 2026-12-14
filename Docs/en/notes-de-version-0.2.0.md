# Projet Fusée 0.2.0 — release notes (13/12/2026)

## What's new
- **Tuning bench** (`/reglage/`): one set of gains, two vehicles, takeoff and return, criteria, margins at six flight points, return animation, options (realistic sensor, single-engine failure, hydraulic-type servo), kept tunings for comparison, educational path of eight experiments.
- **Micro-launcher return** (declared assumptions): propulsive return from a nearly vertical flight, landing at −1.7 m/s; landing laws tuned by sweeping 432 combinations.
- **Airspeed guidance**: the micro-launcher's ascent wind limit rises from 4.7 to about 19.5 m/s.
- **Propellant guard** at landing ignition; **notch filter** and **margins** verified over 300 draws and 8 corners of the dispersion domain.
- **Frozen physics**: 66 fingerprints of reference results checked by a test (`data/gel/`); registry of 16 assumptions with the measured effect of each.
- **120 verification checks** (121 passed, 2 known defects frozen, 0 failures) and more than 220 tests.

## Fixes for defects found by verification
Return propellant balance (1.3 kg), controller notch filter (dip 2.2 times too shallow), ascent network cadence, state-machine guard text, 3σ of the Monte Carlo campaigns, surface wind and jet stream decorrelated, micro-launcher tunings (high-gain reserve from 0.3 to 1.5 dB), stop of the authority-based scheduling (0.25 → 0.15).

## Limits (read these)
No real telemetry; unsourced assumptions listed in the bench; micro-launcher return tolerating only ±2 m/s of wind; hold-down clamps and launch pad missing from the 6-DOF kernel; no 3D return with wind and rotating Earth; no second stage and no orbit insertion.
See the known limits in the release notes.

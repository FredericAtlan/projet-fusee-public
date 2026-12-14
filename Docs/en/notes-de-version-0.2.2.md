# Projet Fusée 0.2.2 — release notes (14/12/2026)

## What's new
- **kp × kd gain map** (takeoff) and **landing law map** (tilt × anticipation) in the bench: clicking a cell applies its values.
- **Share link** for a tuning (vehicle, gains, landing law, options), validated on reading.
- Minimum altitude of the takeoff criterion proportional to the simulated duration (15 km at 100 s, 9.6 km at 80 s).
- Bench verification page: `banc-cartes` check; frozen physics: **127 fingerprints**.

## Measured results (no code change)
- Falcon 9 landing law: a 50 m terminal gate makes all 9 tested perturbations land (instead of 8/9) but makes one of the six calibration scenarios of step 2c fail: **not adopted**.
- Maps: default micro-launcher tuning compliant but within a narrow window (4 compliant cells out of 49); Falcon 9 wider (14 out of 49).

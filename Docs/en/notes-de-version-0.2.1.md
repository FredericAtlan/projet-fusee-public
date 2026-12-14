# Projet Fusée 0.2.1 — release notes (13/12/2026)

## What's new
- **Robustness test** in the tuning bench (takeoff and return): the tuning is replayed with deviations and the bench tells how many cases remain compliant.
- **Export / import** of kept tunings (JSON) and **CSV** of the last computation.
- **Falcon 9 margins** at six points of the simulated trajectory; **Falcon 9 default gains corrected (kp 3.0; kd 2.5)**: with the old ones (4.5; 3.6), three points out of six fell outside the margin criteria even though the flight was flawless.
- **Educational path** tested automatically (each of the eight experiments must show what it announces); “Tuning bench” page in the Verification tab.
- **Frozen physics**: 118 fingerprints (instead of 66); registry of 17 assumptions.
- Measured results added: Falcon 9 return envelope (wind −10 to +15 m/s, mass −10 to +5%, drag −2 to +10%), micro-launcher return in wind (negative result, ±2 m/s), sensor modal slope with the current gains.

## Limits
Unchanged: no real telemetry, unsourced assumptions listed in the bench, micro-launcher return tolerating ±2 m/s of wind, no 3D micro-launcher return, no second stage. See the known limits in the release notes.

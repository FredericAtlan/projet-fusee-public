# Projet Fusée 0.2.4 — release notes (14/12/2026)

## What's new
- **Ranking of assumptions** by measured effect on the verdicts (micro-launcher: sensor delay, servo bandwidth, f₁ at the top; Falcon 9: f₁ ± 20%).
- **Six challenges** in the bench (three solvable with a tested solution, three open).
- **More honest margins**: they account for the sensor delay and the servo bandwidth. Takeoff robustness falls to 6/13 (micro-launcher) and 7/13 (Falcon 9); the “100 ms delayed sensor” experiment shows a flight that holds but margins outside the criteria.
- **Continuous integration** (GitHub Actions): typecheck, tests, CLI end-to-end test, build; verified on a clean clone.
- Frozen physics: **198 fingerprints**.

## Key finding
The Falcon 9 is compliant only at the nominal bending frequency: f₁ × 0.8 and × 1.2 fall outside the criteria, and no tested notch filter covers that range (sheet 94).

[Français](README.md)

# Projet Fusée

🎬 **Video presentation** (1 min 53): https://youtu.be/matKofRKRHw

**Educational** space launcher simulator: tune **takeoff** and **return-to-ground** controllers for two vehicles (Falcon 9 Block 5 and a 19 m micro-launcher), with stability margins, landing criteria and a verification page that can be recomputed in the browser.

- **Tuning bench**: one set of gains, two vehicles, takeoff and return, criteria, curves, return animation, educational path of eight experiments.
- **6-DOF kernel** in TypeScript (atmosphere, aerodynamics, bending, slosh, actuator, wind, Earth rotation, propulsive return).
- **120 verification checks** recomputable in the application and more than 220 tests; code mutants played to make sure the checks detect defects.
- **Honesty**: no real telemetry has validated the results; unsourced values are listed with their measured effect (`packages/analysis/src/hypotheses_registry.ts`, displayed in the bench).

Getting started: [Docs/en/guide-prise-en-main.md](Docs/en/guide-prise-en-main.md). License: MIT.

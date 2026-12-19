[Français](README.md)

# Projet Fusée

🎬 **Video presentation** (1 min 53): https://youtu.be/matKofRKRHw

📖 **Article**: https://fredericatlan.github.io/en/blog/projet-fusee-simulateur-lanceur.html

▶️ **Try it online**: https://fredericatlan.github.io/projet-fusee-public/

**Educational** space launcher simulator: tune **takeoff** and **return-to-ground** controllers for two vehicles (Falcon 9 Block 5 and a 19 m micro-launcher), with stability margins, landing criteria and a verification page that can be recomputed in the browser.

- **Tuning bench**: one set of gains, two vehicles, takeoff and return, criteria, curves, return animation, educational path of nine experiments.
- **PID versus neural network**: same scenarios, same criteria (step 2c ⑥). The trained network lands 4 out of 4, but on the scenarios that trained it.
- **On a phone**: the real 3D simulations, read-only; tuning is done on a computer. Interface in French and English.
- **6-DOF kernel** in TypeScript (atmosphere, aerodynamics, bending, slosh, actuator, wind, Earth rotation, propulsive return).
- **130 verification checks** recomputable in the application and 290 automated tests; code mutants played to make sure the checks detect defects.
- **Honesty**: no real telemetry has validated the results; unsourced values are listed with their measured effect (`packages/analysis/src/hypotheses_registry.ts`, displayed in the bench).

Getting started: [Docs/en/guide-prise-en-main.md](Docs/en/guide-prise-en-main.md). License: MIT.

# Projet Fusée 0.3.0 — release notes (19 December 2026)

## What is new
- **English**: the whole interface, the physics catalogue, the verification checks and the documentation (FR / EN buttons).
- **Phone version**: the real 3D simulations, read-only (Falcon 9: ascent, full flight, landing; micro-launcher: ascent), the actuator mixer, the list of 31 physics. Tuning is done on a computer.
- **Steps ④ and ⑥ of the controller walkthrough**: tuning methods, and the PID or neural network choice with a comparison on the same scenarios.
- **Continuous integration** in parallel jobs.
- Sound off by default.

## Fixed
- The cockpit's 180° return and hoverslam modes, broken after the translation.
- Steps ④ and ⑥, which called missing functions.

## Worth remembering
At landing, the neural network goes from 1 success out of 4 (seeded) to 4 out of 4 (trained), **on the scenarios that trained it**: this says nothing about unseen cases. On ascent, it gains phase margin and loses delay margin.

## Limits
No real telemetry has validated the results. The interface has no automated test. The phone version was tried in emulation.

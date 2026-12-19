# Projet Fusée 0.3.2 — release notes (19 December 2026)

## Fixed: reference artifacts now follow the code
- The metrics recorded by `cli seed-artifacts` are computed, no longer typed by hand.
- The Falcon 9 gain set was still at kp 4.5 / kd 3.6, values since abandoned. The "Falcon 9, full mission" study (2c, 2d, phone version) now flies with the default gains, kp 3.0 / kd 2.5.
- Its margins are the Falcon 9's own (6 points of the trajectory), no longer the micro-launcher's.
- Convex landing law: "lands at 225 m" held with no wind; the score on the grid with winds, 13 cases out of 18, is now recorded next to it.
- The gain scaling factors (3.75 and 3.6) are named and flagged as an assumption.
- A test checks that these artifacts stay aligned with the code.

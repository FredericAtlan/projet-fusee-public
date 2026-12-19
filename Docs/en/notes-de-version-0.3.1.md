# Projet Fusée 0.3.1 — release notes (19 December 2026)

A fix release, from a full review by AI agents (not an independent review). No computed result changes.

## Fixed
- **Neural network sizes** shown: ascent 13→16→10→2 (416 weights), landing 10→20→14→3 (559 weights), read from the code.
- **3D cockpit**: replay speeds, the trajectory trail that stopped growing, outcomes shown without accents.
- **Tuning bench**: the "Robustness" card shown twice, the return animation, computation errors that were not reported.
- **Phone**: leaving the full-view mode, the hidden phase ribbon, buttons too small, overflows at step 2c.
- **English**: text left in French, typography.
- **Accessibility**: keyboard navigation in the library and traceability pages, screen reader labels.
- **Music credit**: Stellardrone, *Echoes*, CC BY 4.0 (the artist's Bandcamp page).
- **Command line**: the 9-state launch pad is reported as "stable, margins below criteria" instead of "PASS".

## Known limits
The 9-state launch pad margins are below the criteria (HFGM 1.21 dB, phase margin 4.8°). The interface has no automated test.

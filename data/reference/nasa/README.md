# Enveloppes de référence NASA/TM-2015-218675 (NESC-RP-12-00770)

Enveloppes converties en unités SI ($1\text{ ft} = 0{,}3048\text{ m}$ exact) à partir des archives ZIP officielles téléchargées le 08/12/2026 sur [nescacademy.nasa.gov/flightsim/2015](https://nescacademy.nasa.gov/flightsim/2015) :

| Fichier | Cas NASA | Archive officielle | Simulateurs présents | Consensus retenu | Dispersion max mesurée (altitude) |
|---|---|---|---|---|---|
| `atmos_06_envelope.json` | Atmos 06 — Sphère en chute libre, Terre ellipsoïdale WGS-84 tournante, sans vent (0–30 s) | `Atmos_06_DroppedSphereEllipsoidalNoWind.zip` | `sim_01` à `sim_06` (6 outils) | 6 / 6 | **0,273 m** (sur 4 180 m de chute) |
| `atmos_17_envelope.json` | Atmos 17 — Lanceur bi-étage non guidé vers orbite (0–200 s) | `Atmos_17_TwoStageRocketToOrbit.zip` | `sim_04`, `sim_05`, `sim_06` (3 outils) | `sim_04`, `sim_05` (`sim_06` écarté : −17 km, Mach non nul à 234 km) | **6,63 m** (sur 251,45 km d'altitude) |

## Premier constat immédiat sur l'oracle Python `launchsim-vv-n2`

En comparant `S1` (`run_falling_sphere_wgs84_coriolis`) à l'enveloppe officielle `atmos_06_envelope.json` à $t = 30\text{ s}$ :
- **NASA Atmos 06 (6 outils)** : altitude $= 4\,963{,}50 \pm 0{,}19\text{ m}$, $v_{\text{down}} = 263{,}35 \pm 0{,}03\text{ m/s}$, $v_{\text{est}} = 0{,}5617 \pm 0{,}0001\text{ m/s}$.
- **`launchsim-vv-n2` S1** : altitude $= 4\,991{,}56\text{ m}$ (+28,1 m), $v_{\text{down}} = 254{,}61\text{ m/s}$ (−8,74 m/s).
- **Cause** : dans `solver.py`, la bosse de traînée transsonique (`+ 0,22·exp(-((M-1,05)/0,25)²)`) s'applique aussi à la sphère à $C_D$ constant ($0{,}10$), ce qui freine excessivement la sphère dès $M \approx 0{,}7\text{--}0{,}82$.

Le futur noyau TypeScript (Étape 1) sera directement validé **contre l'enveloppe NASA Atmos 06 exacte** ($C_D = 0{,}10$ constant, sans bosse transsonique) en plus des scénarios S1–S5.

## Ajouts du 12/12/2026 (Claude) : cas 1, 9 et 10, et reconstruction du cas 6

- `atmos_01_envelope.json`, `atmos_09_envelope.json`, `atmos_10_envelope.json` : enveloppes multi-outils (six outils NASA), SI, pas de 0,5 s, **générées** par
  `build_envelopes.py` (commande et empreinte de l'archive source écrites dans chaque fichier).
- `atmos_06_envelope_regen.json` : même script appliqué au cas 6. Il redonne `atmos_06_envelope.json` (fichier de Gemini, dont le script d'origine n'est pas dans le dépôt)
  à **1×10⁻⁹ près** sur 61 instants : la provenance de ce fichier est ainsi vérifiée.
- Les archives ZIP et les rapports sources sont conservés, avec empreintes, dans `apps/public/preuves/` (voir son `MANIFEST.json`).
- Les cas 4 et 5 (Terre ronde) sont conservés mais non reproduits : le noyau n'a que l'ellipsoïde.
- Utilisation : épreuves `terre-nasa-cas1`, `terre-nasa-cas9`, `terre-nasa-cas10` de la page de vérification « Terre » (niveau de preuve C).

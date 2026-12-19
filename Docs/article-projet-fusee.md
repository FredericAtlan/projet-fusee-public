# Concevoir et vérifier un simulateur spatial multi-physique en TypeScript headless

> **Statut** : article technique du 08/12/2026, antérieur à l'audit indépendant du 12/12 ; réserves ajoutées le 19/12 dans le texte (§ 4 et § 5). Réécriture complète sur des chiffres **exécutés et reproductibles**
> (remplace le brouillon `launchsim-vv.html`).  
> **Reproductibilité** : les chiffres des tableaux se vérifient par `npm run cli -- verify`, `npm run cli -- falcon9 --verbose` et la campagne
> `batch` du § 7 (revérifiés le 19/12/2026) ; `npm test` comptait 37 tests à la rédaction, 290 au 19/12. Aucune télémétrie de vol réelle n'a servi à valider ces résultats.

---

## 1. Pourquoi un simulateur headless en TypeScript — et pourquoi la vérification passe avant la 3D

Construire une animation 3D d'une fusée qui décolle prend quelques heures. Construire un simulateur où les
équations de vol 6-DOF, l'atmosphère, la flexion structurale, le ballottement des ergols, l'actionneur électromécanique
de tuyère et le guidage de retour sont **réellement couplés** et **vérifiés contre des références externes indépendantes**
est un autre métier.

Au fil des premiers prototypes, l'audit systématique du code nous a appris deux leçons dures :

1. **Ne jamais enfermer la physique dans l'interface graphique.** Un cockpit 3D qui embarque ses propres équations
   diverge inévitablement du banc de calcul. Dans notre architecture (`packages/` vs `apps/`), le même code TypeScript
   strict tourne sous **Node.js** (tests automatisés, CLI, campagnes batch) et dans le **navigateur** (via Vite). Les
   interfaces (`apps/regulateur`, `apps/physiques`, `apps/cockpit-3d`) sont des vues minces qui ne contiennent aucune
   équation différentielle.
2. **Ne jamais faire confiance à un chiffre non reproduit.** Chaque paramètre véhicule porte explicitement sa
   provenance (`officiel`, `estimation_publique` ou `hypothese`), et chaque brique physique est validée soit contre
   des fichiers officiels **NASA/NESC**, soit contre un oracle Python indépendant figé (`prototypes/launchsim-vv-n2/`),
   soit par concordance directe entre analyse fréquentielle et simulation temporelle non linéaire.

---

## 2. L'architecture en un coup d'œil

```text
data/              -> Véhicules uniques sourcés (generique.json, falcon9.json), tables 0D, campagnes batch, enveloppes NASA
packages/specs     -> Contrats typés SI, validation JSON, auditeur automatique du graphe d'interfaces
packages/kernel    -> Noyau couplé Float64Array(44), 6-DOF WGS-84, US76, Jorgensen, Orr + D1, EMA Strang, retour 1er étage
packages/gnc       -> Lois interchangeables : PD+notch, gains quintiques C², hoverslam 1D, forme fermée, convexe à t_f* libre
packages/analysis  -> QR Francis, résolvante complexe directe, 4 marges exactes, C4, LHS déterministe, batch CSV/JSON
packages/cli       -> Vérification complète (`verify`), championnat Falcon 9 (`falcon9`), campagnes (`batch`)
apps/              -> Vues minces Vite + TypeScript + Three.js (bibliothèque, cas d'étude, banc de réglage, vérification, téléphone…)
```

Le choix de **TypeScript** permet d'exécuter un seul noyau sans allocation dans la boucle interne (`Float64Array`
pré-alloués, déplacement relatif $\Delta\mathbf{r}_{ECI}$ pour préserver 15 chiffres significatifs sur les déflexions
millimétriques des pinces de retenue).

---

## 3. Ce que la confrontation aux vrais fichiers NASA a révélé

Avant d'ajouter la moindre complexité, le noyau 6-DOF rigide (couche **N1**) a été confronté aux fichiers CSV
officiels de la campagne **NASA/TM-2015-218675** (*Check-Cases for Verification of 6-DOF Flight Vehicle Simulations*,
téléchargés depuis `nescacademy.nasa.gov/flightsim/2015`).

Sur le cas **Atmos 06** (chute d'une sphère de 1 slug, $C_D = 0{,}10$ constant, depuis 30 000 ft sur Terre ellipsoïdale
WGS-84 en rotation avec gravité $J_2$ et atmosphère US 1976), les 6 simulateurs officiels de la NASA s'accordent sur
l'altitude finale à **4 963,50 ± 0,19 m** (dispersion totale de `0,273 m`).

La confrontation directe a immédiatement révélé un bug caché dans le prototype Python précédent : celui-ci appliquait
par erreur une bosse de traînée transsonique à la sphère $C_D = 0{,}10$, introduisant un écart de **+28,1 m** par
rapport à la NASA. Une fois le drapeau `transonicDragBump: false` correctement isolé dans notre noyau TypeScript :

| Vérification N1 | Résultat mesuré (`npm run cli -- verify`) |
|---|---|
| **NASA Atmos 06** (enveloppe officielle 6 simulateurs) | **`0,0000 m`** hors enveloppe (`5,6 mm` vs moyenne, Coriolis Est à `2,9×10⁻⁵ m/s`) |
| **Scénario S1** (sphère Coriolis vs oracle Python) | `4,92×10⁻⁷ m` sur 30 s, $\|\mathbf{q}\| - 1 = 0$ |
| **Scénario S2** (ascension N2 120 s / 46,7 km, creux de poussée) | `0,0006 m` en altitude, `16 mg` en masse, `0,00 Pa` sur Max-Q |
| **Scénario S3** (table propulsion 0D) | `0,00000 %` sur impulsion totale et masse consommée |

---

## 4. Couplage multi-physique N2/N3 et les 5 preuves automatiques

La difficulté centrale d'un lanceur élancé n'est pas le 6-DOF rigide, mais le couplage entre **structure souple**
($f_1 \approx 3{,}6\text{ Hz}$), **ballottement des ergols** (modèle cylindrique AIAA JSR 2021 + amortissement des
cloisons de Miles), **pentes modales vues par l'IMU**, **filtre coupe-bande (notch biquad)**, et **actionneur
électromécanique d'ordre 5 (EMA)** dont le pôle électrique stator est très raide ($\lambda_{i_q} \approx -2\,077\text{ s}^{-1}$).

Plutôt que d'embarquer un solveur implicite lourd dans le navigateur, l'équation scalaire linéaire du courant $i_q$ est
intégrée par **splitting de Strang exponentiel exact**, ce qui élimine totalement la contrainte de raideur électrique
tout en conservant un ordre de convergence mesuré supérieur à **1,85** et un écart maximal de **`2,1×10⁻⁴ deg`** en tangage
(`9,7×10⁻⁴ deg` en braquage, mesure du 19/12) par rapport à l'oracle Python intégré par le solveur implicite `Radau` de SciPy sur la rafale de 15 m/s (scénario **S5**, 17 états couplés).

Cinq preuves tournent automatiquement dans `npm test` :

1. **Audit du graphe d'interfaces** (`packages/specs`) : `11 sous-systèmes`, `52 signaux` typés, `0` sortie morte ni entrée orpheline.
2. **Tests cause → effet et invariants** : conservation exacte d'énergie mécanique sans amortissement ($< 10^{-6}$), symétrie vent, signe de chaque boucle.
3. **Effet D1 (charges aéro réparties sur 6 tronçons sur la flexion)** : contrairement aux modèles qui n'appliquent aucune charge aéro aux modes souples, la répartition sur 6 tronçons quantifie l'effet réel à Max-Q (`LFGM 6,73 → 6,63 dB`, `HFGM 10,80 → 11,19 dB`, `PM 35,4° → 37,5°`, `DM 171,0 → 182,4 ms`).
4. **Analyse pas de tir 9 états sans singularité de Jordan** : à $q_{\text{dyn}} = 0$, la matrice d'état possède un double intégrateur pur ($\lambda = 0$) qui rend singulière l'inversion modale. L'évaluation directe de la résolvante $(j\omega I - A_p)^{-1}B_p$ résout proprement le problème et confirme que le mode de twang à $2{,}8\text{ Hz}$ nécessite son filtre notch. Réserve : les marges obtenues au pas de tir sont faibles (HFGM 1,21 dB, PM 4,8°, DM 9,7 ms) ; la mention `PASS` du CLI signifie seulement « stable ».
5. **Concordance C4 marges fréquentielles ↔ simulation temporelle** : en multipliant le gain de boucle ou en injectant un retard pur dans le simulateur temporel non linéaire 17 états à $0{,}9\times$ et $1{,}1\times$ des marges calculées (DM, HFGM, LFGM), on obtient **6/6 accords binaires** (stable en dessous, divergent au-dessus).

---

## 5. Jalon produit : Falcon 9 Block 5, ascension et retour du premier étage

Le premier véhicule réel documenté du dépôt est le **Falcon 9 Block 5** (`data/vehicles/falcon9.json`) :
- **Données officielles** vérifiées sur `spacex.com` et dans le *Falcon Payload User's Guide* (mai 2025) : 70 m, Ø 3,7 m, 549 054 kg au décollage, 7 605 kN au sol sur 9 Merlin 1D, 981 kN MVac, ralenti minimal du Merlin 57 % ;
- **Estimations publiques et hypothèses explicitement étiquetées** pour les grandeurs non publiées par SpaceX (masse sèche 1er étage 25,6 t, perte d'efficacité transsonique des grid fins `-45 %` autour de Mach 1, facteur d'écrantage rétropropulsif supersonique `0,35` pendant l'entry burn).

### Ascension 6-DOF jusqu'à MECO (`RocketKernel`, LC-39A)
- $T/W_0 = 1{,}41$, **Max-Q = 30,5 kPa** à `t = 63,7 s`, **MECO** à `t = 162 s` (`83,2 km`, `2 916 m/s`, `Mach 10,49`, masse `138,1 t`).

### Retour complet MECO → Barge (`582,0 km`, apogée `151,9 km`) et guidage dit « convexe » à $T_{\min}/W > 1$

En fin de vol, un premier étage presque vide ne peut pas tenir en vol stationnaire : même au ralenti minimal (57 %),
un seul Merlin pousse plus fort que le poids de l'étage ($T_{\min}/W \approx 1{,}68$). Une formulation convexe à
**temps final fixé** trop long échoue mécaniquement car elle viole la borne inférieure de poussée $a_{\min}$.

En résolvant une optimisation 1D sur le **temps final libre $t_f^*$** (`ConvexFreeTfGuidance`, `< 1 ms` par recalcul à
5 Hz) qui vérifie strictement $a_{\min} \le \|\mathbf{u}_k\| \le a_{\max}$ à tous les nœuds (zéro tranche de poussée
nulle) avec une **avance latérale de 2,5 s** avant la porte verticale terminale, le guidage convexe fonctionne en
boucle fermée et se compare directement à deux autres lois interchangeables derrière la même interface `LandingGuidanceLaw` :

| Loi de guidage | Hoverslam terminal (10 cas dispersés) | Retour complet MECO → Barge (5 cas, `582 km`) | Grille batch `x0 × vent` (18 cas) |
|---|---:|---:|---:|
| `hoverslam-1d-vertical` | **4 / 10** (`max\|x\| = 225 m`) | **0 / 5** (`max\|x\| = 824 m`) | **1 / 18** (`6 %`) |
| `closed-form-spring` (ZEM/ZEV + ressort) | **9 / 10** (`max\|x\| = 2,1 m`, `3 586 kg`) | **5 / 5** (`max\|x\| = 2,5 m`, `14 755 kg`) | **15 / 18** (`83 %`) |
| `convex-free-tf` (temps final libre $t_f^*$) | **9 / 10** (**pose `+225 m`**, `3 676 kg`) | **5 / 5** (`max\|x\| = 5,7 m`, `14 876 kg`) | **13 / 18** (`72 %`) |

Le résultat est honnête et riche d'enseignements : la loi en forme fermée consomme légèrement moins d'ergols (~85–120 kg)
et domine l'enveloppe combinée vent + décalage modéré, tandis que le guidage convexe à $t_f^*$ débloque les grands
décalages latéraux (`+225 m` posé à `x = -2,8 m`, `vx = -0,96 m/s`) avec des contacts verticaux plus doux (`≤ 1,0 m/s`).

**Réserve (audit indépendant du 12/12)** : le « plan » de la loi `convex-free-tf` est la solution analytique à énergie minimale d'une accélération linéaire en temps ; les bornes de poussée ne sont que vérifiées après coup et ce n'est pas une optimisation convexe de type G-FOLD. Sur 300 tirages neufs, la même loi sans son plan (ablation) pose autant de cas et consomme 2 % d'ergols de moins : le plan n'apporte pas de gain mesurable. La contrainte $T_{\min}/W > 1$ est contournée par la règle d'allumage et la porte terminale, pas résolue par le plan. Le nom de la loi reste à changer (décision ouverte).

---

## 6. Limites actuelles (ce que le simulateur ne prétend pas faire)

- **Pas de CFD ni d'écoulement résolu** : l'aérodynamique repose sur Jorgensen (NASA TR R-474), une bosse transsonique paramétrique, et des facteurs d'hypothèse pour l'écrantage rétropropulsif et l'étouffement des grid fins.
- **Retour complet en 2D plan Terre ronde non tournante** : le retour MECO → barge (`first_stage_return.ts`) n'est pas encore couplé au 6-DOF WGS-84 complet avec rotation terrestre et boostback RTLS 3D.
- **Ascension et retour non enchaînés** : le retour part de conditions de séparation par défaut, pas de l'état final de l'ascension simulée.
- **Propulsion 0D tabulée hors ligne** : la chambre/turbopompe est pré-calculée par l'oracle Python puis interpolée en $C^1$ dans le noyau temps réel ; aucune instabilité acoustique haute fréquence (POGO) n'est modélisée.

---

## 7. Reproduire l'ensemble en local

```bash
npm install
npm run typecheck                  # Compilation TypeScript stricte (0 erreur)
npm test                           # 290 tests (19/12) : couplage C4, NASA, Falcon 9, catalogue, banc, physique gelée…
npm run cli -- verify              # Tableau de bord complet N1 + N2 + D1 + C4 + Falcon 9
npm run cli -- falcon9 --verbose   # Championnat détaillé des 3 lois de guidage
npm run cli -- batch data/campaigns/falcon9_enveloppe_atterrissage.json
npm run dev                        # Ouvre l'application (bibliothèque, cas d'étude, banc de réglage, vérification…)
```

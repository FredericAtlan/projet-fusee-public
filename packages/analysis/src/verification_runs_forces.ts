/**
 * Épreuves de la physique « forces et moments » : aérodynamique de Jorgensen (aéro-basculement), jet damping, braquage de tuyère (TVC)
 * et bilan de poussée. Le noyau est comparé à references_forces.ts (équations de NASA TR R-474, quadrature, rotations actives).
 * Ce fichier n'importe aucune valeur de verification_runs.ts (types seulement).
 */
import { DEFAULT_N1_FLAGS, G0, STATE_INDEX, tr, type GncCommand, type GncController, type GncObservation, type PropulsionTableSpec, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { PropulsionTableModel, RocketKernel, computeAeroBodyForces, type JorgensenOut } from '@projetfusee/kernel';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { BODY2_FIG17, FIG17A_MEASURED, gimbalDirection, jetDampingCoefficientQuadrature, jorgensenReference, jorgensenXacOldVariant, type BodyGeometry } from './references_forces.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));

function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  unit = unit.replace('(relatif', tr('(relatif', '(relative')); const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return {
    label,
    value: `${sci(measured)} ${unit}`.trim(),
    reference,
    tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(),
    margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞',
    verdict: ok ? 'pass' : 'fail',
  };
}

function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = [tr('# lignes', '# rows'), tr('label;valeur;reference;tolerance;marge;verdict', 'label;value;reference;tolerance;margin;verdict')];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  for (const c of charts) {
    lines.push('', `# ${c.title}`, `${c.xLabel};${c.series.map((s) => s.name).join(';')}`);
    const n = Math.max(...c.series.map((s) => s.x.length));
    for (let i = 0; i < n; i += 1) lines.push([c.series[0]!.x[i] ?? '', ...c.series.map((s) => s.y[i] ?? '')].join(';'));
  }
  return lines.join('\n');
}

function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = [], echecDocumente?: string): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, echecDocumente: pass ? undefined : echecDocumente, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

/**
 * Lanceur d'épreuve : dimensions du fichier data/vehicles/falcon9.json (70 m × 3,7 m ; volume, centre de gravité et centroïde en plan sont
 * des HYPOTHÈSES de ce fichier). Copié ici car les épreuves doivent tourner dans le navigateur sans lire le disque.
 */
const D = 3.7;
const S_REF = (Math.PI * D * D) / 4;
function rocket(overrides: Partial<VehicleSpec['aero']> = {}): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: tr('Lanceur d\'épreuve (dimensions du fichier Falcon 9)', 'Test launcher (Falcon 9 file dimensions)'),
    status: tr('hypothèse', 'assumption'),
    mass: { m0Kg: 549_054, mDryKg: 138_054 },
    inertia: { fullBodyKgM2: [1.1e6, 1.8e8, 1.8e8], dryBodyKgM2: [3.5e5, 5.5e7, 5.5e7] },
    geometry: { lengthM: 70, diameterM: D, sRefM2: S_REF, volumeM3: 680, planformM2: 245, xCgFromNoseM: 44, xPlanformCentroidFromNoseM: 35 },
    aero: { cd0: 0.32, cdTransonicPeak: 0.24, cNaLinear: 0, cmQ: -10, cDnCrossflow: 1.15, etaFiniteCyl: 0.72, xCgToCpFixedM: 0, model: 'jorgensen', ...overrides },
    propulsion: { source: 'épreuve', tRegimeS: 1, lExitFromCgM: 25, releaseThrustFraction: 0.95 },
    pad: { towerHeightM: 65, towerGapM: 8 },
  } as VehicleSpec;
}

const GEOM: BodyGeometry = { lengthM: 70, diameterM: D, volumeM3: 680, sRefM2: S_REF, planformM2: 245, xPlanformCentroidM: 35 };

function aeroCall(v: VehicleSpec, alpha: number, phi: number, vMag: number, q: number, wy = 0, wz = 0, model: 'jorgensen' | 'constant_cd' = 'jorgensen') {
  const f = new Float64Array(3);
  const m = new Float64Array(3);
  const scratch: JorgensenOut = { cN: 0, cM: 0, xAcM: 0, armCpAheadCgM: 0 };
  const vx = vMag * Math.cos(alpha);
  const vy = vMag * Math.sin(alpha) * Math.cos(phi);
  const vz = vMag * Math.sin(alpha) * Math.sin(phi);
  const at = computeAeroBodyForces(vx, vy, vz, vMag, q, 0.3, wy, wz, v, model, false, scratch, f, m);
  return { f: [f[0]!, f[1]!, f[2]!], m: [m[0]!, m[1]!, m[2]!], alphaT: at, scratch };
}

// ---------------------------------------------------------------------------------------------- aérodynamique de Jorgensen
function runAeroJorgensen(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const v = rocket();
  const q = 20_000;
  const V = 300;
  const XM = 44;
  let maxN = 0;
  let maxM = 0;
  let maxAx = 0;
  let maxDir = 0;
  let worstAlpha = 0;
  let nClamped = 0;
  let maxMBack = 0;
  let backAlpha = 0;
  let refMaxBack = 0;
  const cmRef = (x: number) => Math.abs(x);
  let maxMClamped = 0;
  let clampAlpha = 0;
  let clampMin = 0;
  const al: number[] = [];
  const cnK: number[] = [];
  const cnR: number[] = [];
  const cmK: number[] = [];
  const cmR: number[] = [];
  for (let deg = 0; deg <= 180; deg += 2.5) {
    for (const phiDeg of [0, 37, 90, 200]) {
      const alpha = (deg * Math.PI) / 180;
      const phi = (phiDeg * Math.PI) / 180;
      const r = aeroCall(v, alpha, phi, V, q);
      const ref = jorgensenReference(alpha, GEOM, v.aero.etaFiniteCyl * v.aero.cDnCrossflow, XM);
      const fN = Math.hypot(r.f[1]!, r.f[2]!);
      const cnKernel = fN / (q * S_REF);
      const mMag = Math.hypot(r.m[1]!, r.m[2]!);
      const cmKernel = mMag / (q * S_REF * D);
      const dN = Math.abs(cnKernel - Math.abs(ref.cN));
      // plan de tangage (azimut 90°) : comparaison AVEC signe (M_y > 0 = nez vers le haut = C_m > 0) ; autres plans : en norme
      const dM = phiDeg === 90 ? Math.abs(r.m[1]! / (q * S_REF * D) - ref.cM) : Math.abs(cmKernel - Math.abs(ref.cM));
      maxN = Math.max(maxN, dN);
      const backward = deg > 90;
      const clamped = Math.abs(r.scratch.xAcM - 0.05 * GEOM.lengthM) < 1e-9 || Math.abs(r.scratch.xAcM - 0.95 * GEOM.lengthM) < 1e-9;
      if (clamped) {
        nClamped += 1;
        if (dM > maxMClamped) {
          maxMClamped = dM;
          clampAlpha = deg;
        }
        if (clampMin === 0 || deg < clampMin) clampMin = deg;
      } else if (backward) {
        if (dM > maxMBack) {
          maxMBack = dM;
          backAlpha = deg;
        }
        if (cmRef(ref.cM) > refMaxBack) refMaxBack = cmRef(ref.cM);
      } else if (dM > maxM) {
        maxM = dM;
        worstAlpha = deg;
      }
      // direction : la force normale s'oppose à la vitesse transversale
      const vcy = Math.sin(alpha) * Math.cos(phi);
      const vcz = Math.sin(alpha) * Math.sin(phi);
      if (Math.hypot(vcy, vcz) > 1e-9 && fN > 1e-9) {
        const cosAng = (r.f[1]! * vcy + r.f[2]! * vcz) / (fN * Math.hypot(vcy, vcz));
        maxDir = Math.max(maxDir, Math.abs(cosAng + 1));
      }
      // axiale : −q S Cd cos α |cos α| (équations 2.18 et 2.19 : Cd·cos²α, signe de cos α)
      const cd = v.aero.cd0;
      maxAx = Math.max(maxAx, Math.abs(r.f[0]! - -q * S_REF * cd * Math.cos(alpha) * Math.abs(Math.cos(alpha))) / (q * S_REF));
      if (phiDeg === 90) {
        al.push(deg);
        cnK.push(cnKernel);
        cnR.push(Math.abs(ref.cN));
        cmK.push(r.m[1]! / (q * S_REF * D));
        cmR.push(ref.cM);
      }
    }
  }
  rows.push({ label: tr('Lanceur de 70 m × 3,7 m (dimensions du fichier Falcon 9 ; volume, CG et centroïde sont des hypothèses), 73 incidences de 0° à 180° × 4 azimuts', '70 m × 3.7 m launcher (Falcon 9 file dimensions; volume, CG and centroid are assumptions), 73 angles of attack from 0° to 180° × 4 azimuths'), value: tr(`C_dn·η = ${(v.aero.etaFiniteCyl * v.aero.cDnCrossflow).toFixed(3)}, centre de moments x_m = ${XM} m du nez`, `C_dn·η = ${(v.aero.etaFiniteCyl * v.aero.cDnCrossflow).toFixed(3)}, moment center x_m = ${XM} m from the nose`), reference: tr('équations (2.12) à (2.14) de NASA TR R-474, page 10 (page 20 du PDF)', 'equations (2.12) to (2.14) of NASA TR R-474, page 10 (PDF page 20)'), verdict: 'info' });
  rows.push(rowMax(tr('Coefficient de force normale : noyau contre l\'équation (2.12), écart absolu maximal', 'Normal force coefficient: kernel vs equation (2.12), maximum absolute deviation'), maxN, 1e-12, '', 'C_N = sin 2α\' cos(α\'/2) + η C_dn (A_p/A_r) sin² α\''));
  rows.push(rowMax(tr('Coefficient de moment, 0° ≤ α ≤ 90° : noyau contre l\'équation (2.13), écart absolu maximal', 'Moment coefficient, 0° ≤ α ≤ 90°: kernel vs equation (2.13), maximum absolute deviation'), maxM, 1e-9, '', tr(`pire incidence ${worstAlpha}° ; le noyau déduit le bras du centre de poussée x_CG − x_ac de C_m/C_N, puis borne x_ac à [5 %, 95 %] de la longueur`, `worst angle of attack ${worstAlpha}°; the kernel derives the center-of-pressure arm x_CG − x_ac from C_m/C_N, then bounds x_ac to [5%, 95%] of the length`)));
  rows.push(rowMax(tr('Coefficient de moment, 90° < α ≤ 180° : noyau contre l\'équation (2.14) du rapport, écart absolu maximal', 'Moment coefficient, 90° < α ≤ 180°: kernel vs the report equation (2.14), maximum absolute deviation'), maxMBack, 1e-9, '', tr(`pire incidence ${backAlpha}° ; éq. 2.14 : coefficient potentiel (V − A_b·x_m), centre de poussée potentiel au culot (défaut corrigé le 12/12/2026, fiche 47)`, `worst angle of attack ${backAlpha}°; eq. 2.14: potential coefficient (V − A_b·x_m), potential center of pressure at the base (defect fixed on 12/12/2026, sheet 47)`)));
  rows.push({
    label: tr('Zone où ce bridage s\'active (le bras est alors faux par rapport à l\'équation du rapport)', 'Zone where this clamp is active (the arm is then wrong with respect to the report equation)'),
    value: tr(`${nClamped} cas sur ${73 * 4}, à partir de α = ${clampMin}° ; écart maximal de C_m = ${sci(maxMClamped)} (à ${clampAlpha}°)`, `${nClamped} cases out of ${73 * 4}, from α = ${clampMin}°; maximum C_m deviation = ${sci(maxMClamped)} (at ${clampAlpha}°)`),
    reference: tr('près de α = 180° (vol culot en avant), C_N → 0 alors que C_m reste fini : le bras C_m/C_N diverge et le noyau le borne. Écart de l\'ordre de 0,1 % du C_m maximal (≈ 47), donc sans effet pratique ; mais c\'est une borne non physique', 'near α = 180° (base-first flight), C_N → 0 while C_m remains finite: the C_m/C_N arm diverges and the kernel clamps it. Deviation of the order of 0.1% of the maximum C_m (≈ 47), hence no practical effect; but it is a non-physical bound'),
    verdict: 'info',
  });
  rows.push(rowMax(tr('Force axiale : noyau contre C_d·cos²α (équations 2.18 et 2.19), écart absolu maximal', 'Axial force: kernel vs C_d·cos²α (equations 2.18 and 2.19), maximum absolute deviation'), maxAx, 1e-12, ''));
  rows.push(rowMax(tr('Direction de la force normale : opposée à la vitesse transversale (1 + cos de l\'angle)', 'Normal force direction: opposite to the transverse velocity (1 + cosine of the angle)'), maxDir, 1e-12, ''));
  addAnalyticLimits(rows, v);
  const charts: VerifChart[] = [
    { title: tr('Coefficient de force normale C_N selon l\'incidence (plan de tangage, azimut 90°)', 'Normal force coefficient C_N vs angle of attack (pitch plane, azimuth 90°)'), xLabel: tr('incidence α [°]', 'angle of attack α [°]'), yLabel: 'C_N', series: [{ name: tr('noyau', 'kernel'), x: al, y: cnK }, { name: tr('TR R-474 éq. 2.12', 'TR R-474 eq. 2.12'), x: al, y: cnR, dashed: true }] },
    { title: tr('Coefficient de moment C_m selon l\'incidence (plan de tangage, azimut 90°)', 'Moment coefficient C_m vs angle of attack (pitch plane, azimuth 90°)'), xLabel: tr('incidence α [°]', 'angle of attack α [°]'), yLabel: 'C_m', series: [{ name: tr('noyau', 'kernel'), x: al, y: cmK }, { name: tr('TR R-474 éq. 2.13-2.14', 'TR R-474 eq. 2.13-2.14'), x: al, y: cmR, dashed: true }] },
  ];
  return finish('fm-aero-jorgensen', t0, rows, charts);
}

/** Cas limites analytiques de la théorie de Munk-Jorgensen, mesurés sur le noyau (insérés dans la liste de lignes de l'épreuve). */
function addAnalyticLimits(rows: VerifRow[], v: VehicleSpec): void {
  const q = 20_000;
  const V = 300;
  // Pente à l'origine : le terme potentiel sin 2α cos(α/2) vaut 2α quand α → 0 ; le terme visqueux est en α²
  const a = 1e-7;
  const r = aeroCall(v, a, Math.PI / 2, V, q);
  const slope = Math.hypot(r.f[1]!, r.f[2]!) / (q * S_REF) / a;
  rows.push(rowMax(tr('Pente de C_N à l\'origine (α = 10⁻⁷ rad) contre 2 (corps élancé, théorie de Munk)', 'Slope of C_N at the origin (α = 10⁻⁷ rad) vs 2 (slender body, Munk theory)'), slope - 2, 1e-4, '', tr('C_N ≈ 2α + η·C_dn·(A_p/A_r)·α² : le terme visqueux ajoute 18,9×α = 1,9×10⁻⁶ ici', 'C_N ≈ 2α + η·C_dn·(A_p/A_r)·α²: the viscous term adds 18.9×α = 1.9×10⁻⁶ here')));
  // Moment destabilisant : centre de poussée AVANT le centre de gravité pour ce corps (V < A_b·ℓ) à incidence modérée
  const r10 = aeroCall(v, (10 * Math.PI) / 180, Math.PI / 2, V, q);
  const noseUp = r10.m[1]! > 0;
  rows.push({ label: tr('Moment à 10° d\'incidence : déstabilisant (nez vers le haut, centre de poussée en avant du centre de gravité)', 'Moment at 10° angle of attack: destabilizing (nose up, center of pressure ahead of the center of gravity)'), value: noseUp ? tr('M_y > 0 (déstabilisant)', 'M_y > 0 (destabilizing)') : tr('M_y < 0 (stabilisant)', 'M_y < 0 (stabilizing)'), reference: tr('corps nu sans ailerons : instabilité de Munk, attendue', 'bare body without fins: Munk instability, expected'), tolerance: tr('signe attendu : M_y > 0', 'expected sign: M_y > 0'), margin: noseUp ? tr('signe correct', 'correct sign') : tr('signe inverse', 'reversed sign'), verdict: noseUp ? 'pass' : 'fail' });
  // Cylindre pur : centre de poussée potentiel au nez (volume = A_b·ℓ) → ℓ = x_m ; le noyau borne le bras à 95 % de la longueur de x_CG−x_ac
  const cylVeh = { ...v, geometry: { ...v.geometry, volumeM3: v.geometry.sRefM2 * v.geometry.lengthM }, aero: { ...v.aero, etaFiniteCyl: 0 } } as VehicleSpec;
  const rc = aeroCall(cylVeh, (10 * Math.PI) / 180, Math.PI / 2, V, q);
  const fz = rc.f[2]!;
  const arm = fz !== 0 ? -rc.m[1]! / fz : NaN; // bras effectif du noyau (centre de poussée devant le CG)
  rows.push({
    label: tr('Cylindre pur (V = A_b·ℓ, sans terme visqueux) : centre de poussée de Munk exactement au nez ; bras effectif du noyau', 'Pure cylinder (V = A_b·ℓ, no viscous term): Munk center of pressure exactly at the nose; effective kernel arm'),
    value: tr(`${arm.toFixed(3)} m contre ${(44).toFixed(3)} m (nez à 44 m du CG)`, `${arm.toFixed(3)} m vs ${(44).toFixed(3)} m (nose 44 m from the CG)`),
    reference: tr(`le noyau borne x_ac à ≥ 5 % de la longueur (3,5 m du nez) : le bras est réduit de ${((44 - arm) / 44 * 100).toFixed(1)} % pour ce cas limite seulement`, `the kernel bounds x_ac to ≥ 5% of the length (3.5 m from the nose): the arm is reduced by ${((44 - arm) / 44 * 100).toFixed(1)}% for this limiting case only`),
    verdict: 'info',
  });
}

// ----------------------------------------------------------------------- méthode robuste : statique et données expérimentales
function bodyVehicle(g: BodyGeometry, xCg: number, etaCdn: number): VehicleSpec {
  return {
    ...rocket(),
    geometry: { lengthM: g.lengthM, diameterM: g.diameterM, sRefM2: g.sRefM2, volumeM3: g.volumeM3, planformM2: g.planformM2, xCgFromNoseM: xCg, xPlanformCentroidFromNoseM: g.xPlanformCentroidM },
    aero: { ...rocket().aero, etaFiniteCyl: etaCdn, cDnCrossflow: 1 },
  } as VehicleSpec;
}

function runAeroRobust(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  // (1) STATIQUE : transport d'un moment. Pour une même distribution de pression, le moment autour d'un point décalé de δ vers le nez vaut
  // M'_y = M_y + δ·F_z et M'_z = M_z − δ·F_y. La force ne dépend pas du centre de moments. Aucun livre, aucune convention : de la statique.
  const geoms: [string, BodyGeometry, number][] = [
    [tr('lanceur de 70 m (fichier Falcon 9)', '70 m launcher (Falcon 9 file)'), GEOM, 1.15 * 0.72],
    [tr('corps 2 de la figure 17 du rapport (cône + cylindre, ℓ/d = 9)', 'body 2 of figure 17 of the report (cone + cylinder, ℓ/d = 9)'), BODY2_FIG17, 1.0],
  ];
  let worstTransfer = 0;
  let worstAt = '';
  let nTests = 0;
  let nSkipped = 0;
  for (const [name, g, ec] of geoms) {
    const xCgs = [0.3, 0.45, 0.6, 0.75].map((f) => f * g.lengthM);
    for (let deg = 5; deg <= 175; deg += 5) {
      for (const phiDeg of [0, 55, 90, 250]) {
        const alpha = (deg * Math.PI) / 180;
        const phi = (phiDeg * Math.PI) / 180;
        const res = xCgs.map((x) => aeroCall(bodyVehicle(g, x, ec), alpha, phi, 300, 20_000));
        if (res.some((r) => Math.abs(r.scratch.xAcM - 0.05 * g.lengthM) < 1e-9 || Math.abs(r.scratch.xAcM - 0.95 * g.lengthM) < 1e-9)) {
          nSkipped += 1; // bras borné par le noyau (bridage [5 %, 95 %]) : le transport est alors volontairement rompu ; cas compté à part
          continue;
        }
        const ref = res[0]!;
        const scale = 20_000 * g.sRefM2 * g.diameterM;
        for (let i = 1; i < xCgs.length; i += 1) {
          const dlt = xCgs[0]! - xCgs[i]!; // x_CG se mesure depuis le nez : un x_CG plus grand est plus près du culot, donc δ (vers le nez) = x_CG,réf − x_CG
          const my = ref.m[1]! + dlt * ref.f[2]!;
          const mz = ref.m[2]! - dlt * ref.f[1]!;
          const e = Math.hypot(res[i]!.m[1]! - my, res[i]!.m[2]! - mz) / scale;
          const ef = Math.hypot(res[i]!.f[1]! - ref.f[1]!, res[i]!.f[2]! - ref.f[2]!) / (20_000 * g.sRefM2);
          const w = Math.max(e, ef);
          nTests += 1;
          if (w > worstTransfer) {
            worstTransfer = w;
            worstAt = `${name}, α = ${deg}°`;
          }
        }
      }
    }
  }
  rows.push({ label: tr('Méthode 1 — statique (transport d\'un moment) : M\'_y = M_y + δ·F_z, M\'_z = M_z − δ·F_y, force inchangée', 'Method 1 — statics (moment transport): M\'_y = M_y + δ·F_z, M\'_z = M_z − δ·F_y, force unchanged'), value: tr(`${nTests} comparaisons : 2 corps × 34 incidences de 5° à 175° × 4 azimuts × 3 déplacements du centre de moments`, `${nTests} comparisons: 2 bodies × 34 angles of attack from 5° to 175° × 4 azimuths × 3 moment-center displacements`), reference: tr('une identité de statique, valable pour toute distribution de pression : indépendante du rapport et de ses conventions. Le noyau d\'avant la correction la violait pour α > 90° (centre de poussée dépendant du centre de moments, jusqu\'à 108 % de la longueur du corps)', 'a statics identity, valid for any pressure distribution: independent of the report and its conventions. The kernel before the fix violated it for α > 90° (center of pressure depending on the moment center, up to 108% of the body length)'), verdict: 'info' });
  rows.push(rowMax(tr('Transport d\'un moment : écart relatif maximal du noyau', 'Moment transport: maximum relative deviation of the kernel'), worstTransfer, 1e-9, '', tr(`pire cas : ${worstAt} ; ${nSkipped} cas où le noyau borne le bras du centre de poussée à [5 %, 95 %] de la longueur sont exclus`, `worst case: ${worstAt}; ${nSkipped} cases where the kernel clamps the center-of-pressure arm to [5%, 95%] of the length are excluded`)));
  // (2) centre de poussée /ℓ en fonction de l'incidence : indépendance vis-à-vis du centre de moments, noyau corrigé et ancienne variante
  const g = BODY2_FIG17;
  const degs: number[] = [];
  const xacNew: number[] = [];
  const xacOld45: number[] = [];
  const xacOld65: number[] = [];
  let spread = 0;
  for (let deg = 10; deg <= 175; deg += 5) {
    const alpha = (deg * Math.PI) / 180;
    const xs = [0.4, 0.5, 0.65, 0.72].map((f) => aeroCall(bodyVehicle(g, f * g.lengthM, 1.0), alpha, Math.PI / 2, 300, 20_000).scratch.xAcM / g.lengthM);
    spread = Math.max(spread, Math.max(...xs) - Math.min(...xs));
    degs.push(deg);
    xacNew.push(xs[1]!);
    xacOld45.push(jorgensenXacOldVariant(alpha, g, 1.0, 0.5 * g.lengthM) / g.lengthM);
    xacOld65.push(jorgensenXacOldVariant(alpha, g, 1.0, 0.72 * g.lengthM) / g.lengthM);
  }
  rows.push(rowMax(tr('Position du centre de poussée x_ac/ℓ du noyau : étendue de ses valeurs pour 4 centres de moments différents (10° à 175°)', 'Kernel center-of-pressure position x_ac/ℓ: range of its values for 4 different moment centers (10° to 175°)'), spread, 1e-9, '', tr('un centre de poussée est une propriété de l\'écoulement, pas du point où l\'on mesure le moment', 'a center of pressure is a property of the flow, not of the point where the moment is measured')));
  // (3) comparaison à l'expérience : figure 17(a) du rapport, corps 2
  let worstExp = 0;
  const expDeg: number[] = [];
  const expVal: number[] = [];
  for (const pt of FIG17A_MEASURED) {
    const alpha = (pt.alphaDeg * Math.PI) / 180;
    const k = aeroCall(bodyVehicle(g, g.xCgM, 1.0), alpha, Math.PI / 2, 300, 20_000).scratch.xAcM / g.lengthM;
    worstExp = Math.max(worstExp, Math.abs(k - pt.xacOverL));
    expDeg.push(pt.alphaDeg);
    expVal.push(pt.xacOverL);
  }
  rows.push(rowMax(tr('Méthode 2 — expérience : x_ac/ℓ du noyau contre la mesure (figure 17(a) du rapport, M = 2,9, réf. 63), 5 incidences de 60° à 170°', 'Method 2 — experiment: kernel x_ac/ℓ vs measurement (figure 17(a) of the report, M = 2.9, ref. 63), 5 angles of attack from 60° to 170°'), worstExp, 0.06, '', tr('valeurs lues à l\'œil sur la figure (±0,03) ; η·C_dn = 1,0 supposé (M = 2,9 : les valeurs admises du rapport n\'ont pas été confrontées) ; tolérance 0,06 = lecture + dispersion des corps 1 à 3', 'values read by eye on the figure (±0.03); η·C_dn = 1.0 assumed (M = 2.9: the report accepted values were not compared); tolerance 0.06 = reading + scatter of bodies 1 to 3')));
  const k175 = aeroCall(bodyVehicle(g, g.xCgM, 1.0), (175 * Math.PI) / 180, Math.PI / 2, 300, 20_000).scratch.xAcM / g.lengthM;
  rows.push({ label: tr('Même comparaison à 175° (dans la chute brutale de la courbe mesurée)', 'Same comparison at 175° (within the sharp drop of the measured curve)'), value: tr(`noyau ${k175.toFixed(3)} contre ≈ 0,80 mesuré`, `kernel ${k175.toFixed(3)} vs ≈ 0.80 measured`), reference: tr('la courbe mesurée plonge de 0,68 à 0,88 entre 160° et 180° : l\'écart de 0,08 à 175° n\'est pas jugé (lecture trop incertaine dans une zone si raide)', 'the measured curve plunges from 0.68 to 0.88 between 160° and 180°: the 0.08 deviation at 175° is not judged (reading too uncertain in such a steep zone)'), verdict: 'info' });
  charts.push({
    title: tr('Centre de poussée x_ac/ℓ selon l\'incidence (corps 2 de la figure 17(a) du rapport)', 'Center of pressure x_ac/ℓ vs angle of attack (body 2 of figure 17(a) of the report)'),
    xLabel: tr('incidence α [°]', 'angle of attack α [°]'),
    yLabel: tr('x_ac / ℓ (depuis le nez)', 'x_ac / ℓ (from the nose)'),
    series: [
      { name: tr('noyau corrigé (indépendant du centre de moments)', 'corrected kernel (independent of the moment center)'), x: degs, y: xacNew },
      { name: tr('mesure (figure 17(a), lue à l\'œil)', 'measurement (figure 17(a), read by eye)'), x: expDeg, y: expVal, markers: true },
      { name: tr('ancienne variante, x_m = 0,5 ℓ', 'former variant, x_m = 0.5 ℓ'), x: degs, y: xacOld45, dashed: true },
      { name: tr('ancienne variante, x_m = 0,72 ℓ', 'former variant, x_m = 0.72 ℓ'), x: degs, y: xacOld65, dashed: true },
    ],
    note: tr('L\'ancienne variante dépend du point où l\'on mesure le moment et sort du corps (x_ac > ℓ) : impossible physiquement.', 'The former variant depends on the point where the moment is measured and goes outside the body (x_ac > ℓ): physically impossible.'),
  });
  return finish('fm-aero-robuste', t0, rows, charts);
}

// ---------------------------------------------------------------------------------- amortissement aérodynamique, traînée
function runAeroDamping(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const v = rocket();
  const q = 15_000;
  const V = 250;
  const wy = 0.04;
  const wz = -0.03;
  // Incidence nulle : aucune force normale, seul l'amortissement agit : M = q·S·X·(X/2V)·C_mq·ω
  const r0 = aeroCall(v, 0, 0, V, q, wy, wz);
  const damp = q * S_REF * D * ((D / (2 * V)) * v.aero.cmQ);
  rows.push(rowMax(tr('Moment d\'amortissement en tangage : noyau contre q·S·X·(X/2V)·C_mq·ω_y', 'Pitch damping moment: kernel vs q·S·X·(X/2V)·C_mq·ω_y'), r0.m[1]! - damp * wy, 1e-9, 'N·m', tr(`valeur attendue ${(damp * wy).toExponential(4)} N·m`, `expected value ${(damp * wy).toExponential(4)} N·m`)));
  rows.push(rowMax(tr('Moment d\'amortissement en lacet : noyau contre q·S·X·(X/2V)·C_mq·ω_z', 'Yaw damping moment: kernel vs q·S·X·(X/2V)·C_mq·ω_z'), r0.m[2]! - damp * wz, 1e-9, 'N·m'));
  rows.push(rowMax(tr('Moment de roulis aérodynamique d\'un corps de révolution', 'Aerodynamic roll moment of a body of revolution'), r0.m[0]!, 1e-12, 'N·m', tr('attendu : nul', 'expected: zero')));
  rows.push({ label: tr('Signe de l\'amortissement', 'Damping sign'), value: tr(`C_mq = ${v.aero.cmQ} (négatif)`, `C_mq = ${v.aero.cmQ} (negative)`), reference: tr('un C_mq négatif oppose le moment à la vitesse de rotation : stabilisant', 'a negative C_mq opposes the moment to the rotation rate: stabilizing'), tolerance: 'M_y·ω_y < 0', margin: r0.m[1]! * wy < 0 ? tr('signe correct', 'correct sign') : tr('signe inverse', 'reversed sign'), verdict: r0.m[1]! * wy < 0 ? 'pass' : 'fail' });
  // Traînée à coefficient constant : exactement q S C_d opposée à la vitesse (c'est ce que les cas NASA 9 et 10 exercent déjà)
  const vC = rocket({ model: 'constant_cd' });
  const rd = aeroCall(vC, 0.3, 0.8, V, q, 0, 0, 'constant_cd');
  const dragMag = q * S_REF * vC.aero.cd0;
  const vv = [Math.cos(0.3), Math.sin(0.3) * Math.cos(0.8), Math.sin(0.3) * Math.sin(0.8)];
  const err = Math.hypot(rd.f[0]! + dragMag * vv[0]!, rd.f[1]! + dragMag * vv[1]!, rd.f[2]! + dragMag * vv[2]!) / dragMag;
  rows.push(rowMax(tr('Traînée à C_d constant : noyau contre −q·S·C_d·v/|v|, écart relatif', 'Drag at constant C_d: kernel vs −q·S·C_d·v/|v|, relative error'), err, 1e-12, '(relatif)', tr('même formule que les cas NASA 9 et 10 de la page Terre', 'same formula as NASA cases 9 and 10 of the Earth page')));
  rows.push(rowMax(tr('Traînée à C_d constant : moment nul (pas de moment sans excentricité)', 'Drag at constant C_d: zero moment (no moment without eccentricity)'), Math.hypot(rd.m[0]!, rd.m[1]!, rd.m[2]!), 1e-12, 'N·m'));
  return finish('fm-aero-amortissement', t0, rows, []);
}

// ----------------------------------------------------------------------------------------- bancs cinétiques (jet damping, TVC)
class FixedGimbal implements GncController {
  readonly name = tr('braquage fixe', 'fixed gimbal');
  constructor(
    private readonly bp: number,
    private readonly by: number,
    private readonly thr = 1,
  ) {}
  reset(): void {}
  compute(_o: GncObservation, out: GncCommand): void {
    out.betaPitchRad = this.bp;
    out.betaYawRad = this.by;
    out.throttle = this.thr;
  }
}

const THRUST = 200_000;
const MDOT = 70;
const R_EXIT = 0.45;
const L_EXIT = 7;
function benchVehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: tr('Banc de poussée', 'Thrust test stand'),
    status: tr('hypothèse', 'assumption'),
    mass: { m0Kg: 10_000, mDryKg: 2_000 },
    inertia: { fullBodyKgM2: [3000, 150_000, 150_000], dryBodyKgM2: [1000, 40_000, 40_000] },
    geometry: { lengthM: 30, diameterM: 2, sRefM2: Math.PI, volumeM3: 80, planformM2: 60, xCgFromNoseM: 15, xPlanformCentroidFromNoseM: 14 },
    aero: { cd0: 0.3, cdTransonicPeak: 0, cNaLinear: 0, cmQ: 0, cDnCrossflow: 1.15, etaFiniteCyl: 0.72, xCgToCpFixedM: 0, model: 'constant_cd' },
    propulsion: { source: 'banc', tRegimeS: 1, lExitFromCgM: L_EXIT, releaseThrustFraction: 0.9 },
    pad: { towerHeightM: 20, towerGapM: 4 },
  } as VehicleSpec;
}
const benchTable: PropulsionTableSpec = {
  schemaVersion: '1.0',
  origin: 'banc',
  steadyState: { tRegimeS: 1, pcSsPa: 1e7, thrustSlSsN: THRUST, thrustVacSsN: THRUST, mdotSsKgS: MDOT, areaExitM2: 0.5, rExitM: R_EXIT, pSlPa: 101_325, tRelease90PctS: 1 },
  startupTable: { dtS: 1, tS: [0, 1], pcPa: [1e7, 1e7], thrustSlN: [THRUST, THRUST], mdotKgS: [MDOT, MDOT], xSepM: [0, 0], sideLoadN: [0, 0] },
};
function benchScenario(jetDamping: boolean, w0: [number, number, number]): ScenarioSpec {
  return {
    id: 'BANC',
    title: tr('banc', 'test stand'),
    initial: { latDeg: 10, lonDeg: 0, altM: 400_000, azimuthDeg: 90, pitchDeg: 60, vNed0: [0, 0, 0], omegaB0: w0 },
    flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping, transonicDragBump: false, earthJ2: false, earthRotation: false, cgCpMigration: false, aeroModel: 'constant_cd' as const },
    propulsionMode: 'steady_only',
    dtInternalS: 0.0005,
    prngSeed: 1,
  };
}

/** Accélération angulaire instantanée à t = 0 : différence avant sur dt et dt/2, extrapolée (Richardson 2f(dt/2) − f(dt) : l'erreur d'une différence avant est en dt). */
const W_SPIN: [number, number, number] = [0.2, 0.08, -0.05];
function angularAccel(ctrl: GncController, jetDamping: boolean, w0: [number, number, number] = W_SPIN, dt = 0.002): { wdot: number[]; mass: number; w0: number[] } {
  const fwd = (h: number) => {
    const k = new RocketKernel();
    const v0 = k.reset(benchVehicle(), benchScenario(jetDamping, w0), ctrl, benchTable);
    const a0 = [v0.state[STATE_INDEX.OMEGA_X]!, v0.state[STATE_INDEX.OMEGA_Y]!, v0.state[STATE_INDEX.OMEGA_Z]!];
    const m0 = v0.state[STATE_INDEX.MASS]!; // lu AVANT le pas : la vue d'état est vivante
    const v1 = k.step_frame(h);
    return { m: m0, a0, d: [v1.state[STATE_INDEX.OMEGA_X]!, v1.state[STATE_INDEX.OMEGA_Y]!, v1.state[STATE_INDEX.OMEGA_Z]!].map((x, i) => (x - a0[i]!) / h) };
  };
  const f1 = fwd(dt);
  const f2 = fwd(dt / 2);
  return { wdot: f1.d.map((x, i) => 2 * f2.d[i]! - x), mass: f1.m, w0: f1.a0 };
}

function runJetDamping(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const on = angularAccel(new FixedGimbal(0, 0), true);
  const off = angularAccel(new FixedGimbal(0, 0), false);
  // Inertie à la masse du début de pas (interpolation linéaire du noyau, hypothèse documentée)
  const frac = (on.mass - 2000) / (10_000 - 2000);
  const iy = 40_000 + frac * (150_000 - 40_000);
  const iz = iy;
  const dIdt = -(MDOT / 8000) * (150_000 - 40_000);
  const cQuad = jetDampingCoefficientQuadrature(L_EXIT, R_EXIT);
  const cExact = L_EXIT * L_EXIT + (R_EXIT * R_EXIT) / 4;
  rows.push({ label: tr(`Banc : ṁ = ${MDOT} kg/s, plan de sortie à ${L_EXIT} m du centre de gravité, rayon ${R_EXIT} m, ω₀ = (0,2 ; 0,08 ; −0,05) rad/s`, `Test stand: ṁ = ${MDOT} kg/s, exit plane ${L_EXIT} m from the center of gravity, radius ${R_EXIT} m, ω₀ = (0.2; 0.08; −0.05) rad/s`), value: tr(`I_y = I_z = ${iy.toFixed(0)} kg·m² (interpolé), dI/dt = ${dIdt.toFixed(0)} kg·m²/s`, `I_y = I_z = ${iy.toFixed(0)} kg·m² (interpolated), dI/dt = ${dIdt.toFixed(0)} kg·m²/s`), reference: tr('référence : bilan de moment cinétique du gaz éjecté, calculé par quadrature sur le disque de sortie', 'reference: angular momentum balance of the ejected gas, computed by quadrature over the exit disk'), verdict: 'info' });
  rows.push(rowMax(tr('Coefficient ⟨l² + z²⟩ sur le disque de sortie : quadrature contre l² + R²/4', 'Coefficient ⟨l² + z²⟩ over the exit disk: quadrature vs l² + R²/4'), cQuad - cExact, 1e-6, 'm²', tr('la moyenne de z² sur un disque uniforme de rayon R vaut R²/4 : justifie le terme 0,25·R² du noyau', 'the mean of z² over a uniform disk of radius R is R²/4: justifies the 0.25·R² term of the kernel')));
  // Pitch / yaw : I ω̇ = −(İ + ṁ C) ω
  const coeff = -(dIdt + MDOT * cExact);
  const expY = (coeff * on.w0[1]!) / iy;
  const expZ = (coeff * on.w0[2]!) / iz;
  const dY = (on.wdot[1]! - off.wdot[1]!) - expY;
  const dZ = (on.wdot[2]! - off.wdot[2]!) - expZ;
  rows.push(rowMax(tr('Accélération angulaire en tangage due au jet damping (ON − OFF) : noyau contre −(İ + ṁ·C)·ω_y / I_y', 'Pitch angular acceleration due to jet damping (ON − OFF): kernel vs −(İ + ṁ·C)·ω_y / I_y'), dY, 1e-8, 'rad/s²', tr(`attendu ${expY.toExponential(4)} rad/s²`, `expected ${expY.toExponential(4)} rad/s²`)));
  rows.push(rowMax(tr('Même chose en lacet', 'Same in yaw'), dZ, 1e-8, 'rad/s²', tr(`attendu ${expZ.toExponential(4)} rad/s²`, `expected ${expZ.toExponential(4)} rad/s²`)));
  rows.push(rowMax(tr('Roulis : aucun jet damping (ON − OFF)', 'Roll: no jet damping (ON − OFF)'), on.wdot[0]! - off.wdot[0]!, 1e-9, 'rad/s²', tr('attendu nul pour un jet axisymétrique centré (van der Ha & Janssens, 2005, cités par le noyau, non ouverts)', 'expected zero for a centered axisymmetric jet (van der Ha & Janssens, 2005, cited by the kernel, not opened)')));
  // Interrupteur OFF : un corps qui tourne sans couple n'accélère que par le couplage gyroscopique (I_z − I_x)·ω_z·ω_x / I_y
  const ixNow = 1000 + frac * 2000; // I_x : 1000 (sec) à 3000 (plein)
  const gyroY = ((iz - ixNow) * on.w0[2]! * on.w0[0]!) / iy;
  const gyroZ = ((ixNow - iy) * on.w0[0]! * on.w0[1]!) / iz;
  rows.push(rowMax(tr('Interrupteur OFF : accélération angulaire en tangage contre le seul couplage gyroscopique (I_z − I_x)ω_zω_x / I_y', 'Switch OFF: pitch angular acceleration vs the gyroscopic coupling alone (I_z − I_x)ω_zω_x / I_y'), off.wdot[1]! - gyroY, 1e-8, 'rad/s²', tr(`attendu ${gyroY.toExponential(4)} rad/s² : teste aussi la dynamique d'Euler de la page 6-DOF`, `expected ${gyroY.toExponential(4)} rad/s²: also tests the Euler dynamics of the 6-DOF page`)));
  rows.push(rowMax(tr('Même chose en lacet : (I_x − I_y)ω_xω_y / I_z', 'Same in yaw: (I_x − I_y)ω_xω_y / I_z'), off.wdot[2]! - gyroZ, 1e-8, 'rad/s²', tr(`attendu ${gyroZ.toExponential(4)} rad/s²`, `expected ${gyroZ.toExponential(4)} rad/s²`)));
  const signOk = on.wdot[1]! * on.w0[1]! < off.wdot[1]! * on.w0[1]! || Math.abs(expY) < 1e-12;
  rows.push({ label: tr('Effet net du jet damping sur la rotation', 'Net effect of jet damping on rotation'), value: `ω̇_y ON = ${on.wdot[1]!.toExponential(3)} ; OFF = ${off.wdot[1]!.toExponential(3)} rad/s²`, reference: tr(`l'amortissement par éjection (−ṁ·C = ${(-MDOT * cExact).toFixed(0)} kg·m²/s) l'emporte sur l'effet de l'inertie qui diminue (${(-dIdt).toFixed(0)} kg·m²/s) : ${coeff < 0 ? 'amortissement net' : 'amplification nette'}`, `damping by ejection (−ṁ·C = ${(-MDOT * cExact).toFixed(0)} kg·m²/s) outweighs the effect of the decreasing inertia (${(-dIdt).toFixed(0)} kg·m²/s): ${coeff < 0 ? 'net damping' : 'net amplification'}`), tolerance: tr('signe de −(İ + ṁC)', 'sign of −(İ + ṁC)'), margin: signOk ? tr('cohérent', 'consistent') : tr('incohérent', 'inconsistent'), verdict: signOk ? 'pass' : 'fail' });
  return finish('fm-jet-damping', t0, rows, []);
}

function runTvc(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  let maxMom = 0;
  let maxAcc = 0;
  const betas: [number, number][] = [[0.02, 0], [0, 0.03], [0.04, -0.02], [-0.05, 0.05], [0.08, 0.08]];
  const bx: number[] = [];
  const err: number[] = [];
  for (const [bp, by] of betas) {
    const a = angularAccel(new FixedGimbal(bp, by), false, [0, 0, 0]);
    const frac = (a.mass - 2000) / 8000;
    const iy = 40_000 + frac * 110_000;
    const iz = iy;
    const d = gimbalDirection(bp, by);
    const f: [number, number, number] = [THRUST * d[0], THRUST * d[1], THRUST * d[2]];
    // couple = r × F avec r = (−l, 0, 0) du centre de gravité au plan de sortie : M = (0, l·F_z, −l·F_y)
    const my = L_EXIT * f[2];
    const mz = -L_EXIT * f[1];
    const expY = my / iy;
    const expZ = mz / iz;
    const e = Math.hypot(a.wdot[1]! - expY, a.wdot[2]! - expZ);
    maxAcc = Math.max(maxAcc, e / Math.hypot(expY, expZ));
    maxMom = Math.max(maxMom, Math.abs(Math.hypot(d[0], d[1], d[2]) - 1));
    bx.push(Math.hypot(bp, by) * 57.2958);
    err.push(Math.max(e / Math.hypot(expY, expZ), 1e-16));
  }
  rows.push({ label: tr('Banc : poussée 200 kN, plan de sortie à 7 m du centre de gravité, cinq braquages (tangage et lacet) jusqu\'à 11°', 'Test stand: 200 kN thrust, exit plane 7 m from the center of gravity, five gimbal deflections (pitch and yaw) up to 11°'), value: tr('accélération angulaire à t = 0 (différences avant extrapolées), vitesses de rotation nulles, jet damping désactivé', 'angular acceleration at t = 0 (extrapolated forward differences), zero rotation rates, jet damping disabled'), reference: tr('référence : direction R_y(β_p)·R_z(β_y)·x̂ et couple r × F écrits à part (rotations actives)', 'reference: direction R_y(β_p)·R_z(β_y)·x̂ and torque r × F written separately (active rotations)'), verdict: 'info' });
  rows.push(rowMax(tr('Direction de la poussée : norme du vecteur unitaire (identité cos²β_p cos²β_y + sin²β_y + sin²β_p cos²β_y = 1)', 'Thrust direction: norm of the unit vector (identity cos²β_p cos²β_y + sin²β_y + sin²β_p cos²β_y = 1)'), maxMom, 1e-15, ''));
  rows.push(rowMax(tr('Accélération angulaire due au braquage : noyau contre (r × F)/I, écart relatif maximal sur 5 braquages', 'Angular acceleration due to gimbal deflection: kernel vs (r × F)/I, maximum relative error over 5 deflections'), maxAcc, 1e-4, '(relatif)', tr('la masse et l\'inertie changent de 1×10⁻⁵ sur 2 ms : tolérance 1×10⁻⁴', 'the mass and inertia change by 1×10⁻⁵ over 2 ms: tolerance 1×10⁻⁴')));
  // Signe : un braquage de tangage positif crée un moment de tangage négatif (nez vers le bas) pour une tuyère en arrière du CG
  const a = angularAccel(new FixedGimbal(0.05, 0), false, [0, 0, 0]);
  rows.push({ label: tr('Signe : braquage de tangage positif β_p > 0', 'Sign: positive pitch deflection β_p > 0'), value: `ω̇_y = ${a.wdot[1]!.toExponential(3)} rad/s²`, reference: tr('la poussée est déviée vers −z (vers le haut) au plan de sortie, en arrière du centre de gravité : elle fait piquer le nez (M_y < 0)', 'the thrust is deflected toward −z (upward) at the exit plane, aft of the center of gravity: it pitches the nose down (M_y < 0)'), tolerance: 'ω̇_y < 0', margin: a.wdot[1]! < 0 ? tr('signe correct', 'correct sign') : tr('signe inverse', 'reversed sign'), verdict: a.wdot[1]! < 0 ? 'pass' : 'fail' });
  const charts: VerifChart[] = [{ title: tr('Accélération angulaire : écart relatif du noyau à r × F / I selon le braquage', 'Angular acceleration: relative deviation of the kernel from r × F / I vs gimbal deflection'), xLabel: tr('braquage total [°]', 'total deflection [°]'), yLabel: tr('écart relatif', 'relative error'), yLog: true, series: [{ name: tr('noyau', 'kernel'), x: bx, y: err, markers: true }] }];
  return finish('fm-tvc-poussee', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------- bilan de poussée
function runThrustBalance(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  // Identités du moteur : F = F_vac − p·A_e ; Isp = F/(ṁ g₀) ; mêmes chiffres que le fichier data/vehicles/falcon9.json
  const FSL = 7_605_000;
  const FVAC = 8_226_000;
  const MD = 2697;
  const AE = 6.13;
  const PSL = 101_325;
  const ispVac = FVAC / (MD * G0);
  const ispSl = FSL / (MD * G0);
  const aFromDiff = (FVAC - FSL) / PSL;
  rows.push({ label: tr('Falcon 9 (fichier data/vehicles/falcon9.json) : 9 × Merlin 1D', 'Falcon 9 (file data/vehicles/falcon9.json): 9 × Merlin 1D'), value: tr(`F_sol = 7 605 kN, F_vide = 8 226 kN, ṁ = 2 697 kg/s, A_e = 6,13 m²`, `F_SL = 7,605 kN, F_vac = 8,226 kN, ṁ = 2,697 kg/s, A_e = 6.13 m²`), reference: tr('chiffres « officiels » et « estimation publique » du fichier (spacex.com, non rouvert par cette vérification)', 'the file “official” and “public estimate” figures (spacex.com, not reopened by this verification)'), verdict: 'info' });
  rows.push(rowMax(tr('Cohérence interne : (F_vide − F_sol)/p_sol contre A_e du fichier, écart relatif', 'Internal consistency: (F_vac − F_SL)/p_SL vs A_e of the file, relative error'), aFromDiff / AE - 1, 1e-3, '(relatif)', tr(`A_e déduite ${aFromDiff.toFixed(4)} m² contre 6,13 m²`, `derived A_e ${aFromDiff.toFixed(4)} m² vs 6.13 m²`)));
  rows.push(rowMax(tr('Isp du vide F_vide/(ṁ·g₀) contre 311 s (valeur du fichier), écart relatif', 'Vacuum Isp F_vac/(ṁ·g₀) vs 311 s (file value), relative error'), ispVac / 311 - 1, 2e-3, '(relatif)', `${ispVac.toFixed(2)} s`));
  // Constat : l'Isp au sol déduite diffère de la valeur citée (282 s)
  const gap = ispSl / 282 - 1;
  rows.push({ label: tr('Isp au niveau de la mer F_sol/(ṁ·g₀) contre 282 s (valeur citée par le fichier)', 'Sea-level Isp F_SL/(ṁ·g₀) vs 282 s (value cited by the file)'), value: tr(`${ispSl.toFixed(2)} s contre 282 s, soit ${(gap * 100).toFixed(1)} %`, `${ispSl.toFixed(2)} s vs 282 s, i.e. ${(gap * 100).toFixed(1)}%`), reference: tr('les quatre nombres (F_sol, F_vide, Isp sol, Isp vide) ne sont pas mutuellement cohérents : avec F_vide/F_sol = 1,082 et une Isp du vide de 311 s, l\'Isp au sol vaut 287,5 s. Le noyau tient F_sol, F_vide et ṁ (donc 287,5 s) ; l\'Isp sol de 282 s n\'est pas utilisée', 'the four numbers (F_SL, F_vac, SL Isp, vacuum Isp) are not mutually consistent: with F_vac/F_SL = 1.082 and a vacuum Isp of 311 s, the sea-level Isp is 287.5 s. The kernel keeps F_SL, F_vac and ṁ (hence 287.5 s); the 282 s SL Isp is not used'), verdict: 'info' });
  // Noyau : poussée = F_vide − p·A_e à plusieurs pressions
  const table: PropulsionTableSpec = {
    schemaVersion: '1.0',
    origin: 'épreuve',
    steadyState: { tRegimeS: 1, pcSsPa: 1e7, thrustSlSsN: FSL, thrustVacSsN: FVAC, mdotSsKgS: MD, areaExitM2: AE, rExitM: 0.4, pSlPa: PSL, tRelease90PctS: 1 },
    startupTable: { dtS: 1, tS: [0, 1], pcPa: [1e7, 1e7], thrustSlN: [FSL, FSL], mdotKgS: [MD, MD], xSepM: [0, 0], sideLoadN: [0, 0] },
  };
  const ps = [0, 1000, 20_000, 50_000, 101_325];
  let worst = 0;
  const thr: number[] = [];
  const out = { thrustN: 0, mdotKgS: 0, xSepM: 0, sideLoadN: 0 };
  for (const p of ps) {
    propEvaluate(table, p, out);
    worst = Math.max(worst, Math.abs(out.thrustN - (FVAC - p * AE)) / FVAC);
    thr.push(out.thrustN / 1000);
  }
  rows.push(rowMax(tr('Poussée du noyau (régime établi) contre F_vide − p·A_e, écart relatif maximal sur 5 pressions', 'Kernel thrust (steady state) vs F_vac − p·A_e, maximum relative error over 5 pressures'), worst, 1e-12, '(relatif)', 'F = ṁ·v_e + (p_e − p_a)·A_e'));
  const charts: VerifChart[] = [{ title: tr('Poussée selon la pression ambiante (régime établi)', 'Thrust vs ambient pressure (steady state)'), xLabel: tr('p ambiante [kPa]', 'ambient p [kPa]'), yLabel: tr('poussée [kN]', 'thrust [kN]'), series: [{ name: tr('noyau', 'kernel'), x: ps.map((p) => p / 1000), y: thr, markers: true }] }];
  return finish('fm-poussee-bilan', t0, rows, charts);
}

function propEvaluate(table: PropulsionTableSpec, p: number, out: { thrustN: number; mdotKgS: number; xSepM: number; sideLoadN: number }): void {
  new PropulsionTableModel(table).evaluate(1e9, p, 'steady_only', out);
}



// ------------------------------------------------------------------------------------------------------- calculs à la main
function runHandAero(): VerifResult {
  const t0 = performance.now();
  const v = rocket();
  const alpha = (30 * Math.PI) / 180;
  const q = 20_000;
  const ecn = v.aero.etaFiniteCyl * v.aero.cDnCrossflow;
  const pot = Math.sin(2 * alpha) * Math.cos(alpha / 2);
  const visc = ecn * (245 / S_REF) * Math.sin(alpha) ** 2;
  const cn = pot + visc;
  const k = (680 - S_REF * (70 - 44)) / (S_REF * D);
  const cm = k * pot + visc * ((44 - 35) / D);
  const r = aeroCall(v, alpha, Math.PI / 2, 300, q);
  const steps = [
    tr(String.raw`\text{Surface de référence : } A_r=\frac{\pi D^2}{4}=${S_REF.toFixed(4)}\ \text{m}^2,\quad \eta C_{d_n}=0{,}72\times1{,}15=${ecn.toFixed(3)}`, String.raw`\text{Reference area: } A_r=\frac{\pi D^2}{4}=${S_REF.toFixed(4)}\ \text{m}^2,\quad \eta C_{d_n}=0.72\times1.15=${ecn.toFixed(3)}`),
    tr(String.raw`\text{Terme potentiel à } 30^\circ : \sin 60^\circ\cos 15^\circ=${pot.toFixed(5)}`, String.raw`\text{Potential term at } 30^\circ : \sin 60^\circ\cos 15^\circ=${pot.toFixed(5)}`),
    tr(String.raw`\text{Terme visqueux : } \eta C_{d_n}\frac{A_p}{A_r}\sin^2 30^\circ=${ecn.toFixed(3)}\times\frac{245}{${S_REF.toFixed(3)}}\times0{,}25=${visc.toFixed(5)}`, String.raw`\text{Viscous term: } \eta C_{d_n}\frac{A_p}{A_r}\sin^2 30^\circ=${ecn.toFixed(3)}\times\frac{245}{${S_REF.toFixed(3)}}\times0.25=${visc.toFixed(5)}`),
    String.raw`C_N=${pot.toFixed(5)}+${visc.toFixed(5)}=${cn.toFixed(5)}\ \Rightarrow\ N=q A_r C_N=${(q * S_REF * cn).toFixed(0)}\ \text{N}`,
    String.raw`C_m=\frac{V-A_b(\ell-x_m)}{A_r D}\,\text{pot}+\text{visc}\,\frac{x_m-x_c}{D}=${k.toFixed(4)}\times${pot.toFixed(5)}+${visc.toFixed(5)}\times${((44 - 35) / D).toFixed(4)}=${cm.toFixed(4)}`,
    tr(String.raw`\text{Noyau : } N=${Math.hypot(r.f[1]!, r.f[2]!).toFixed(0)}\ \text{N},\quad C_m=${(r.m[1]! / (q * S_REF * D)).toFixed(4)}`, String.raw`\text{Kernel: } N=${Math.hypot(r.f[1]!, r.f[2]!).toFixed(0)}\ \text{N},\quad C_m=${(r.m[1]! / (q * S_REF * D)).toFixed(4)}`),
  ];
  const rows: VerifRow[] = [
    rowMax(tr('Force normale à 30° : noyau contre le calcul à la main, écart relatif', 'Normal force at 30°: kernel vs hand calculation, relative error'), Math.hypot(r.f[1]!, r.f[2]!) / (q * S_REF * cn) - 1, 1e-12, '(relatif)'),
    rowMax(tr('Coefficient de moment à 30° : noyau contre le calcul à la main, écart relatif', 'Moment coefficient at 30°: kernel vs hand calculation, relative error'), r.m[1]! / (q * S_REF * D) / cm - 1, 1e-12, '(relatif)'),
  ];
  return finish('fm-calcul-aero', t0, rows, [], steps);
}

function runHandJet(): VerifResult {
  const t0 = performance.now();
  const c = L_EXIT * L_EXIT + (R_EXIT * R_EXIT) / 4;
  const iy = 150_000;
  const dIdt = -(MDOT / 8000) * 110_000;
  const w = 0.08;
  const wdot = (-(dIdt + MDOT * c) * w) / iy;
  const on = angularAccel(new FixedGimbal(0, 0), true);
  const off = angularAccel(new FixedGimbal(0, 0), false);
  const steps = [
    tr(String.raw`\text{Gaz éjecté en } (-l,\,y,\,z)\ \text{dans un corps qui tourne à } \omega_y:\quad \vec r\times(\vec\omega\times\vec r)\big|_y=\omega_y\,(l^2+z^2)`, String.raw`\text{Gas ejected at } (-l,\,y,\,z)\ \text{in a body rotating at } \omega_y:\quad \vec r\times(\vec\omega\times\vec r)\big|_y=\omega_y\,(l^2+z^2)`),
    tr(String.raw`\text{Moyenne sur le disque de rayon } R:\ \langle z^2
angle=\frac{R^2}{4}\ \Rightarrow\ C=l^2+\frac{R^2}{4}=${L_EXIT}^2+\frac{${R_EXIT}^2}{4}=${c.toFixed(4)}\ \text{m}^2`, String.raw`\text{Average over the disk of radius } R:\ \langle z^2\rangle=\frac{R^2}{4}\ \Rightarrow\ C=l^2+\frac{R^2}{4}=${L_EXIT}^2+\frac{${R_EXIT}^2}{4}=${c.toFixed(4)}\ \text{m}^2`),
    String.raw`\dot I_y=-\frac{\dot m}{\Delta m}\,\Delta I_y=-\frac{${MDOT}}{8000}\times110000=${dIdt.toFixed(1)}\ \text{kg·m}^2/\text{s}`,
    String.raw`I_y\dot\omega_y=-(\dot I_y+\dot m\,C)\,\omega_y\ \Rightarrow\ \dot\omega_y=-\frac{(${dIdt.toFixed(1)}+${(MDOT * c).toFixed(1)})\times${w}}{${iy}}=${wdot.toExponential(4)}\ \text{rad/s}^2`,
    tr(String.raw`\text{Noyau (ON − OFF) : } ${(on.wdot[1]! - off.wdot[1]!).toExponential(4)}\ \text{rad/s}^2`, String.raw`\text{Kernel (ON − OFF): } ${(on.wdot[1]! - off.wdot[1]!).toExponential(4)}\ \text{rad/s}^2`),
  ];
  const rows: VerifRow[] = [rowMax(tr('Jet damping en tangage : noyau (ON − OFF) contre le calcul à la main, écart', 'Pitch jet damping: kernel (ON − OFF) vs hand calculation, deviation'), on.wdot[1]! - off.wdot[1]! - wdot, 1e-8, 'rad/s²')];
  return finish('fm-calcul-jet', t0, rows, [], steps);
}

export const FORCES_RUNNERS: Record<string, () => VerifResult> = {
  'fm-aero-jorgensen': runAeroJorgensen,
  'fm-aero-robuste': runAeroRobust,
  'fm-aero-amortissement': runAeroDamping,
  'fm-jet-damping': runJetDamping,
  'fm-tvc-poussee': runTvc,
  'fm-poussee-bilan': runThrustBalance,
  'fm-calcul-aero': runHandAero,
  'fm-calcul-jet': runHandJet,
};

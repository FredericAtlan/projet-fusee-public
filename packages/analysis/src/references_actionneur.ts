/**
 * Référence INDÉPENDANTE du noyau pour l'actionneur TVC électromécanique d'ordre 5 (fiche 60). Aucune importation du noyau, des specs ni du GNC.
 * Les ÉQUATIONS sont celles que le code annonce (Farì et al., EUCASS 2023, article non ouvert) : cette référence vérifie leur cohérence interne et leur
 * résolution numérique (Strang, exponentielle exacte du courant, RK4), pas les valeurs physiques des paramètres.
 *
 * x = [β, β̇, θ_m, θ̇_m, i_q] ; F = k_S (l_G θ_m − l_A β) ;
 * β̈ = (l_A F − k_E β − b_E β̇ + τ_ext)/I_p,  I_p = J_E + m_E l_E² ;
 * θ̈_m = (−(l_G/η) F − b_A θ̇_m − τ_c tanh(θ̇_m/1,5) + k_T i_q)/J_A ;
 * L_M di/dt = −R_M i − k_bemf θ̇_m + v_q,  v_q = clamp(k_pI (i_ref − i) + R_M i + k_bemf θ̇_m, ±v_max),
 * i_ref = clamp(k_pv (k_pp (θ_ref − θ_m) − θ̇_m), ±i_max),  θ_ref = (l_A/l_G)·clamp(β_cmd, ±β_max).
 */
export interface ActParams {
  jE: number; mE: number; lE: number; kE: number; bE: number; lA: number; lG: number; kS: number; etaE: number; jA: number; bA: number;
  tauCoulomb: number; kT: number; kBemf: number; rM: number; lM: number; betaMaxRad: number; vMax: number; iMax: number; kpPos: number; kpVel: number; kpCur: number;
}
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Second de la dynamique complète (frottement, saturations de courant, de tension et de braquage), écrit ici d'après les équations ci-dessus. */
export function emaDerivative(p: ActParams, x: readonly number[], betaCmd: number): number[] {
  const [b, bd, th, thd, i] = x as [number, number, number, number, number];
  const ip = p.jE + p.mE * p.lE * p.lE;
  const F = p.kS * (p.lG * th - p.lA * b);
  const thRef = (p.lA / p.lG) * clamp(betaCmd, -p.betaMaxRad, p.betaMaxRad);
  const iRef = clamp(p.kpVel * (p.kpPos * (thRef - th) - thd), -p.iMax, p.iMax);
  const v = clamp(p.kpCur * (iRef - i) + p.rM * i + p.kBemf * thd, -p.vMax, p.vMax);
  return [
    bd,
    (p.lA * F - p.kE * b - p.bE * bd) / ip,
    thd,
    (-(p.lG / p.etaE) * F - p.bA * thd - p.tauCoulomb * Math.tanh(thd / 1.5) + p.kT * i) / p.jA,
    (-p.rM * i - p.kBemf * thd + v) / p.lM,
  ];
}

/** RK4 à pas fin et fixe de la dynamique complète (référence « vraie solution » à 5 µs). */
export function emaIntegrate(p: ActParams, betaCmdIn: number | ((t: number) => number), tEnd: number, dt: number, sampleEvery: number): { t: number[]; x: number[][] } {
  const cmd = typeof betaCmdIn === 'number' ? () => betaCmdIn : betaCmdIn;
  let x = [0, 0, 0, 0, 0];
  const out = { t: [0], x: [[...x]] };
  const n = Math.round(tEnd / dt);
  const add = (a: number[], b: number[], k: number) => a.map((v, j) => v + k * b[j]!);
  for (let s = 0; s < n; s += 1) {
    const tn = s * dt;
    const k1 = emaDerivative(p, x, cmd(tn));
    const k2 = emaDerivative(p, add(x, k1, dt / 2), cmd(tn + dt / 2));
    const k3 = emaDerivative(p, add(x, k2, dt / 2), cmd(tn + dt / 2));
    const k4 = emaDerivative(p, add(x, k3, dt), cmd(tn + dt));
    x = x.map((v, j) => v + (dt / 6) * (k1[j]! + 2 * k2[j]! + 2 * k3[j]! + k4[j]!));
    if ((s + 1) % sampleEvery === 0) {
      out.t.push((s + 1) * dt);
      out.x.push([...x]);
    }
  }
  return out;
}

/** Système linéaire (frottement nul, aucune saturation) : dx/dt = A x + B β_cmd. */
export function emaLinear(p: ActParams): { A: number[][]; B: number[] } {
  const ip = p.jE + p.mE * p.lE * p.lE;
  const A = [0, 1, 2, 3, 4].map(() => [0, 0, 0, 0, 0]);
  A[0]![1] = 1;
  A[1]![0] = (-p.lA * p.lA * p.kS - p.kE) / ip;
  A[1]![1] = -p.bE / ip;
  A[1]![2] = (p.lA * p.kS * p.lG) / ip;
  A[2]![3] = 1;
  A[3]![0] = ((p.lG / p.etaE) * p.kS * p.lA) / p.jA;
  A[3]![2] = (-(p.lG / p.etaE) * p.kS * p.lG) / p.jA;
  A[3]![3] = -p.bA / p.jA;
  A[3]![4] = p.kT / p.jA;
  const c = p.kpCur / p.lM;
  A[4]![2] = -c * p.kpVel * p.kpPos;
  A[4]![3] = -c * p.kpVel;
  A[4]![4] = -c;
  const B = [0, 0, 0, 0, c * p.kpVel * p.kpPos * (p.lA / p.lG)];
  return { A, B };
}

type Mat = number[][];
const mul = (a: Mat, b: Mat): Mat => a.map((r) => b[0]!.map((_, j) => r.reduce((s, v, k) => s + v * b[k]![j]!, 0)));
const eye = (n: number): Mat => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));

/** Exponentielle de matrice par mise à l'échelle et Taylor d'ordre 20 (exacte à l'arrondi pour ces matrices 5×5). */
export function expm(a: Mat): Mat {
  const n = a.length;
  const norm = Math.max(...a.map((r) => r.reduce((s, v) => s + Math.abs(v), 0)));
  const sq = Math.max(0, Math.ceil(Math.log2(Math.max(norm, 1e-12))) + 2);
  const sc = a.map((r) => r.map((v) => v / 2 ** sq));
  let term = eye(n);
  let sum = eye(n);
  for (let k = 1; k <= 20; k += 1) {
    term = mul(term, sc).map((r) => r.map((v) => v / k));
    sum = sum.map((r, i) => r.map((v, j) => v + term[i]![j]!));
  }
  for (let s = 0; s < sq; s += 1) sum = mul(sum, sum);
  return sum;
}

/** Réponse indicielle EXACTE du système linéaire : x(t_k) = Σ A⁻¹(e^{A t} − I) B, calculée pas à pas avec e^{A h} exacte. */
export function linearStepExact(p: ActParams, u: number, h: number, n: number): number[][] {
  const { A, B } = emaLinear(p);
  const E = expm(A.map((r) => r.map((v) => v * h)));
  // x_{k+1} = E x_k + (E − I) A⁻¹ B u  ;  A⁻¹B par élimination de Gauss
  const solved = solveLinear(A, B);
  const forcing = E.map((r, i) => r.reduce((s, v, j) => s + (v - (i === j ? 1 : 0)) * solved[j]!, 0) * u);
  let x = [0, 0, 0, 0, 0];
  const out: number[][] = [[...x]];
  for (let k = 0; k < n; k += 1) {
    x = E.map((r, i) => r.reduce((s, v, j) => s + v * x[j]!, 0) + forcing[i]!);
    out.push([...x]);
  }
  return out;
}

export function solveLinear(a: Mat, b: number[]): number[] {
  const n = a.length;
  const m = a.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c += 1) {
    let piv = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    [m[c], m[piv]] = [m[piv]!, m[c]!];
    for (let r = c + 1; r < n; r += 1) {
      const f = m[r]![c]! / m[c]![c]!;
      for (let k = c; k <= n; k += 1) m[r]![k] = m[r]![k]! - f * m[c]![k]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let s = m[r]![n]!;
    for (let c = r + 1; c < n; c += 1) s -= m[r]![c]! * x[c]!;
    x[r] = s / m[r]![r]!;
  }
  return x;
}

/** Gain statique β/β_cmd, formule fermée établie à la main (voir calcul à la main) : pas de résolution matricielle. */
export function dcGainClosedForm(p: ActParams): number {
  const K = p.kpVel * p.kpPos;
  const denom = (p.kE / (p.lA * p.kS) + p.lA) / p.lG + (p.lG * p.kE) / (p.etaE * p.lA * p.kT * K);
  return (p.lA / p.lG) / denom;
}

/** Gain complexe β/β_cmd(jω) du système linéaire : (jωI − A)⁻¹ B composante 0, par élimination de Gauss complexe. */
export function frequencyResponse(p: ActParams, w: number): { gain: number; phaseDeg: number } {
  const { A, B } = emaLinear(p);
  const n = 5;
  // (jωI − A) x = B  →  séparer parties réelle et imaginaire : [−A, −ωI; ωI, −A] [xr; xi] = [B; 0]
  const big: Mat = Array.from({ length: 2 * n }, () => new Array<number>(2 * n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      big[i]![j] = -A[i]![j]!;
      big[i + n]![j + n] = -A[i]![j]!;
    }
    big[i]![i + n] = -w;
    big[i + n]![i] = w;
  }
  const rhs = [...B, ...new Array<number>(n).fill(0)];
  const x = solveLinear(big, rhs);
  const re = x[0]!;
  const im = x[n]!;
  return { gain: Math.hypot(re, im), phaseDeg: (Math.atan2(im, re) * 180) / Math.PI };
}

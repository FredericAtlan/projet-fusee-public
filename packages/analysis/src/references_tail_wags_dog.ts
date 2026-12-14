/**
 * Référence INDÉPENDANTE du noyau pour le « tail-wags-dog » (fiche 55) : deux corps rigides dans le plan (le véhicule sans tuyère et la tuyère orientable) dont les équations
 * du mouvement sont obtenues par les équations de Lagrange avec dérivées numériques (aucune formule de force ni de moment recopiée du noyau). La tuyère pivote d'un angle β(t)
 * IMPOSÉ ; la poussée T s'exerce au pivot, dans l'axe de la tuyère. Aucune importation du noyau, des specs ni du GNC.
 *
 * Coordonnées généralisées : q = (x, z, θ), x axial, z latéral (repère inertiel), θ tangage du véhicule. Repère du véhicule : axe vers l'avant, origine O = centre de gravité
 * du véhicule complet tuyère à β = 0.
 */
export interface TwdParams {
  readonly mTotal: number; // masse totale M (véhicule + tuyère) [kg]
  readonly iTotal: number; // inertie totale I₀ autour de O, tuyère à β = 0 [kg·m²]
  readonly thrustN: number;
  readonly lPivot: number; // distance de O au pivot, vers l'arrière [m]
  readonly mEngine: number;
  readonly lEngine: number; // distance du pivot au CG de la tuyère, vers l'arrière [m]
  readonly iEnginePivot: number; // inertie de la tuyère autour du PIVOT [kg·m²]
}

export interface DerivedBodies {
  readonly mRef: number;
  readonly xRef: number;
  readonly iRef: number;
  readonly iEngineCg: number;
}

/** Décompose le véhicule en « tout sauf la tuyère » + tuyère de sorte que O soit bien le CG à β = 0 et que l'inertie totale vaille I₀. */
export function deriveBodies(p: TwdParams): DerivedBodies {
  const mRef = p.mTotal - p.mEngine;
  const xRef = (p.mEngine * (p.lPivot + p.lEngine)) / mRef;
  const iEngineCg = p.iEnginePivot - p.mEngine * p.lEngine * p.lEngine; // théorème de Huygens-Steiner
  const iRef = p.iTotal - mRef * xRef * xRef - iEngineCg - p.mEngine * (p.lPivot + p.lEngine) ** 2;
  return { mRef, xRef, iRef, iEngineCg };
}

type Vec3 = [number, number, number];
export type BetaFn = (t: number) => number;

function rot(theta: number, bx: number, by: number): [number, number] {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [c * bx - s * by, s * bx + c * by];
}

/** Énergie cinétique T(q, q̇, t) ; les vitesses des centres de gravité sont obtenues par différences centrées de leurs positions. */
function kinetic(p: TwdParams, b: DerivedBodies, beta: BetaFn, q: Vec3, qd: Vec3, t: number, dBeta: number): number {
  const posRef = (qq: Vec3): [number, number] => {
    const r = rot(qq[2], b.xRef, 0);
    return [qq[0] + r[0], qq[1] + r[1]];
  };
  const posEng = (qq: Vec3, tt: number): [number, number] => {
    const bt = beta(tt);
    const r = rot(qq[2], -p.lPivot - p.lEngine * Math.cos(bt), -p.lEngine * Math.sin(bt));
    return [qq[0] + r[0], qq[1] + r[1]];
  };
  const h = 1e-6;
  const vel = (f: (qq: Vec3, tt: number) => [number, number]): [number, number] => {
    // dérivée totale = ∂f/∂q·q̇ + ∂f/∂t, par différence centrée le long de la trajectoire (q + ε q̇, t + ε)
    const a = f([q[0] + h * qd[0], q[1] + h * qd[1], q[2] + h * qd[2]], t + h);
    const c = f([q[0] - h * qd[0], q[1] - h * qd[1], q[2] - h * qd[2]], t - h);
    return [(a[0] - c[0]) / (2 * h), (a[1] - c[1]) / (2 * h)];
  };
  const vr = vel((qq) => posRef(qq));
  const ve = vel((qq, tt) => posEng(qq, tt));
  return 0.5 * b.mRef * (vr[0] ** 2 + vr[1] ** 2) + 0.5 * b.iRef * qd[2] ** 2 + 0.5 * p.mEngine * (ve[0] ** 2 + ve[1] ** 2) + 0.5 * b.iEngineCg * (qd[2] + dBeta) ** 2;
}

function betaDot(beta: BetaFn, t: number): number {
  const h = 1e-6;
  return (beta(t + h) - beta(t - h)) / (2 * h);
}

/** Accélérations généralisées (ẍ, z̈, θ̈) par les équations de Lagrange M q̈ = Q − (∂²T/∂q̇∂q)q̇ − ∂²T/∂q̇∂t + ∂T/∂q. */
export function lagrangeAccelerations(p: TwdParams, beta: BetaFn, qIn: Vec3, qdIn: Vec3, t: number): Vec3 {
  // invariance galiléenne : la vitesse axiale ne change ni z̈ ni θ̈ ; la mettre à 0 évite que l'énergie cinétique (½·M·ẋ², plus de 10⁷ J après quelques secondes de poussée) noie les différences finies
  const qd: Vec3 = [0, qdIn[1], qdIn[2]];
  // x est une coordonnée ignorable (le lagrangien n'en dépend pas) : on la met à 0 pour éviter la perte de chiffres des différences finies quand le véhicule a parcouru des dizaines de mètres
  const q: Vec3 = [0, qIn[1], qIn[2]];
  const b = deriveBodies(p);
  const T = (qq: Vec3, qdd: Vec3, tt: number) => kinetic(p, b, beta, qq, qdd, tt, betaDot(beta, tt));
  const hq = 1e-4;
  const hv = 1e-3;
  const ht = 1e-4;
  const plus = (v: Vec3, i: number, d: number): Vec3 => v.map((x, k) => (k === i ? x + d : x)) as Vec3;
  // matrice de masse : T est quadratique en q̇ → différences exactes
  const M: number[][] = [0, 1, 2].map(() => [0, 0, 0]);
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      const pp = T(q, plus(plus(qd, i, hv), j, hv), t);
      const pm = T(q, plus(plus(qd, i, hv), j, -hv), t);
      const mp = T(q, plus(plus(qd, i, -hv), j, hv), t);
      const mm = T(q, plus(plus(qd, i, -hv), j, -hv), t);
      M[i]![j] = (pp - pm - mp + mm) / (4 * hv * hv);
    }
  }
  // dérivées croisées ∂²T/∂q̇_i∂q_j · q̇_j et ∂²T/∂q̇_i∂t
  const cross: number[] = [0, 0, 0];
  const dTdq: number[] = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    let s = 0;
    for (let j = 0; j < 3; j += 1) {
      const pp = T(plus(q, j, hq), plus(qd, i, hv), t);
      const pm = T(plus(q, j, hq), plus(qd, i, -hv), t);
      const mp = T(plus(q, j, -hq), plus(qd, i, hv), t);
      const mm = T(plus(q, j, -hq), plus(qd, i, -hv), t);
      s += ((pp - pm - mp + mm) / (4 * hq * hv)) * qd[j]!;
    }
    const tp = (T(q, plus(qd, i, hv), t + ht) - T(q, plus(qd, i, -hv), t + ht) - T(q, plus(qd, i, hv), t - ht) + T(q, plus(qd, i, -hv), t - ht)) / (4 * hv * ht);
    cross[i] = s + tp;
    dTdq[i] = (T(plus(q, i, hq), qd, t) - T(plus(q, i, -hq), qd, t)) / (2 * hq);
  }
  // forces généralisées : poussée T au pivot, dans l'axe tuyère (angle θ + β)
  const bt = beta(t);
  const th = q[2];
  const fx = p.thrustN * Math.cos(th + bt);
  const fz = p.thrustN * Math.sin(th + bt);
  const pivot = (qq: Vec3): [number, number] => {
    const r = rot(qq[2], -p.lPivot, 0);
    return [qq[0] + r[0], qq[1] + r[1]];
  };
  const Q: number[] = [0, 1, 2].map((j) => {
    const a = pivot(plus(q, j, hq));
    const c = pivot(plus(q, j, -hq));
    return fx * ((a[0] - c[0]) / (2 * hq)) + fz * ((a[1] - c[1]) / (2 * hq));
  });
  const rhs = [0, 1, 2].map((i) => Q[i]! - cross[i]! + dTdq[i]!);
  return solve3(M, rhs);
}

function solve3(m: number[][], b: number[]): Vec3 {
  const a = m.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < 3; c += 1) {
    let piv = c;
    for (let r = c + 1; r < 3; r += 1) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
    [a[c], a[piv]] = [a[piv]!, a[c]!];
    for (let r = c + 1; r < 3; r += 1) {
      const f = a[r]![c]! / a[c]![c]!;
      for (let k = c; k < 4; k += 1) a[r]![k] = a[r]![k]! - f * a[c]![k]!;
    }
  }
  const x: Vec3 = [0, 0, 0];
  for (let r = 2; r >= 0; r -= 1) {
    let s = a[r]![3]!;
    for (let c = r + 1; c < 3; c += 1) s -= a[r]![c]! * x[c]!;
    x[r] = s / a[r]![r]!;
  }
  return x;
}

/** Intégration RK4 du modèle de Lagrange avec β(t) imposé. */
export function integrateLagrange(p: TwdParams, beta: BetaFn, tEnd: number, dt: number, sample: number): { t: number[]; z: number[]; theta: number[]; states: { q: Vec3; qd: Vec3; t: number }[] } {
  let q: Vec3 = [0, 0, 0];
  let qd: Vec3 = [0, 0, 0];
  const out: { t: number[]; z: number[]; theta: number[]; states: { q: Vec3; qd: Vec3; t: number }[] } = { t: [0], z: [0], theta: [0], states: [{ q: [0, 0, 0], qd: [0, 0, 0], t: 0 }] };
  const n = Math.round(tEnd / dt);
  const f = (qq: Vec3, vv: Vec3, tt: number): { dq: Vec3; dv: Vec3 } => ({ dq: vv, dv: lagrangeAccelerations(p, beta, qq, vv, tt) });
  const axpy = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
  for (let i = 0; i < n; i += 1) {
    const t = i * dt;
    const k1 = f(q, qd, t);
    const k2 = f(axpy(q, k1.dq, dt / 2), axpy(qd, k1.dv, dt / 2), t + dt / 2);
    const k3 = f(axpy(q, k2.dq, dt / 2), axpy(qd, k2.dv, dt / 2), t + dt / 2);
    const k4 = f(axpy(q, k3.dq, dt), axpy(qd, k3.dv, dt), t + dt);
    q = [0, 1, 2].map((j) => q[j]! + (dt / 6) * (k1.dq[j]! + 2 * k2.dq[j]! + 2 * k3.dq[j]! + k4.dq[j]!)) as Vec3;
    qd = [0, 1, 2].map((j) => qd[j]! + (dt / 6) * (k1.dv[j]! + 2 * k2.dv[j]! + 2 * k3.dv[j]! + k4.dv[j]!)) as Vec3;
    if ((i + 1) % sample === 0) {
      out.t.push((i + 1) * dt);
      out.z.push(q[1]);
      out.theta.push(q[2]);
      out.states.push({ q: [...q] as Vec3, qd: [...qd] as Vec3, t: (i + 1) * dt });
    }
  }
  return out;
}

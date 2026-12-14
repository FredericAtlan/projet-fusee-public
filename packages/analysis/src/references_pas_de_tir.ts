/**
 * Références INDÉPENDANTES du noyau pour le pas de tir (fiche 63) : lâcher des pinces, twang, dégagement de la tour. Aucune importation du noyau, des specs ni du GNC.
 */
export const G = 9.80665;

/** Pente verticale d'équilibre de n pinces identiques sans précharge : z_eq = −m g /(n k). */
export const staticZ = (m: number, n: number, k: number): number => -(m * G) / (n * k);

/**
 * Équilibre statique de 4 pinces d'abscisses x_i avec précharges P_i, masse m, raideur axiale k, au centre de gravité à la hauteur h au-dessus du pad (plan z–θ).
 * Forces : f_i = −k (z − x_i θ) + P_i ; équilibre : Σ f_i = m g ; moment : Σ(−x_i f_i) = 0 (les pinces latérales sont au repos).
 * Résolution du système 2×2 en (z, θ).
 */
export function padEquilibrium(m: number, k: number, x: readonly number[], preload: readonly number[]): { z: number; theta: number } {
  const n = x.length;
  const sx = x.reduce((a, v) => a + v, 0);
  const sxx = x.reduce((a, v) => a + v * v, 0);
  const sp = preload.reduce((a, v) => a + v, 0);
  const spx = preload.reduce((a, v, i) => a + v * x[i]!, 0);
  // Σ f_i = −k(n z − sx θ) + sp = m g ; −Σ x_i f_i = k(sx z − sxx θ) − spx = 0
  const a11 = -k * n, a12 = k * sx, b1 = m * G - sp;
  const a21 = k * sx, a22 = -k * sxx, b2 = spx;
  const det = a11 * a22 - a12 * a21;
  return { z: (b1 * a22 - a12 * b2) / det, theta: (a11 * b2 - a21 * b1) / det };
}

/** Intégration RK4 d'un système y' = f(t, y) à pas fixe, renvoie les états aux temps demandés (multiples du pas). */
export function rk4(f: (t: number, y: number[]) => number[], y0: number[], tEnd: number, h: number): { t: number[]; y: number[][] } {
  let y = [...y0];
  const out = { t: [0], y: [[...y]] };
  const n = Math.round(tEnd / h);
  const add = (a: number[], b: number[], k: number) => a.map((v, i) => v + k * b[i]!);
  for (let s = 0; s < n; s += 1) {
    const t = s * h;
    const k1 = f(t, y);
    const k2 = f(t + h / 2, add(y, k1, h / 2));
    const k3 = f(t + h / 2, add(y, k2, h / 2));
    const k4 = f(t + h, add(y, k3, h));
    y = y.map((v, i) => v + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
    out.t.push((s + 1) * h);
    out.y.push([...y]);
  }
  return out;
}

export interface TowerParams {
  m: number; iYy: number; thrustN: number; lGimbal: number; towerH: number; gap: number; beta: number; ecc: number; cpAboveCg: number; aPlan: number;
  windToward: number; kp: number; kd: number; ki: number;
}
/**
 * Mouvement en montée le long de la tour (z, y, θ) : même modèle écrit ici en équations différentielles (forces : poussée inclinée de θ, déviation TVC, traînée latérale
 * 0,5 ρ C aire |v_rel| v_rel avec ρ = 1,225 et C = 1,15 ; moments : TVC, vent au centre de poussée aérodynamique, excentrement de poussée), intégré en RK4 fin.
 * Renvoie le dégagement minimal à la tour tant que z ≤ hauteur de la tour.
 */
export function towerClearanceRk4(p: TowerParams, h = 0.001): { minClearance: number; maxDrift: number; maxTiltDeg: number } {
  const cl = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const f = (_t: number, s: number[]): number[] => {
    const [, vz, , vy, th, thd, ti] = s as [number, number, number, number, number, number, number];
    const vRel = -p.windToward - vy;
    const fW = 0.5 * 1.225 * 1.15 * p.aPlan * Math.abs(vRel) * vRel;
    const mW = fW * p.cpAboveCg;
    const mE = -p.thrustN * p.ecc;
    const braw = -p.kp * th - p.kd * thd + p.ki * ti;
    const b = cl(braw, -p.beta, p.beta);
    return [vz, (p.thrustN * Math.cos(th) - p.m * G) / p.m, vy, (p.thrustN * Math.sin(th) - p.thrustN * Math.sin(b) + fW) / p.m, thd, (p.thrustN * p.lGimbal * b + mW + mE) / p.iYy, -th];
  };
  // état [z, vz, y, vy, θ, θ̇, ∫θ] ; l'intégrale est bornée à ±0,25 (comme le code) : appliquée à chaque pas
  let s = [0, 0, 0, 0, 0, 0, 0];
  let minClear = p.gap;
  let maxDrift = 0;
  let maxTilt = 0;
  const g = (t: number, y: number[]) => f(t, y);
  for (let step = 0; step < 800000 && s[0]! < p.towerH + 2; step += 1) {
    const t = step * h;
    const k1 = g(t, s);
    const k2 = g(t + h / 2, s.map((v, i) => v + (h / 2) * k1[i]!));
    const k3 = g(t + h / 2, s.map((v, i) => v + (h / 2) * k2[i]!));
    const k4 = g(t + h, s.map((v, i) => v + h * k3[i]!));
    s = s.map((v, i) => v + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
    s[6] = cl(s[6]!, -0.25, 0.25);
    if (s[0]! <= p.towerH) {
      const lean = Math.min(0, p.lGimbal * Math.sin(s[4]!));
      minClear = Math.min(minClear, p.gap + s[2]! + lean);
      maxDrift = Math.max(maxDrift, -s[2]!);
      maxTilt = Math.max(maxTilt, Math.abs((s[4]! * 180) / Math.PI));
    }
  }
  return { minClearance: Math.max(0, minClear), maxDrift, maxTiltDeg: maxTilt };
}

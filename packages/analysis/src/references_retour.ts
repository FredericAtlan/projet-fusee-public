/**
 * Références INDÉPENDANTES du retour du premier étage (fiche 67) : chute libre, combustion verticale (Tsiolkovsky avec pesanteur), couple de cardan, traînée quadratique,
 * chute avec traînée, orbite képlérienne (énergie, moment cinétique, apogée), flux de chaleur de Sutton-Graves. N'importe rien du noyau ni du GNC ; les constantes sont passées en paramètres.
 */

/** Chute libre sans traînée : z(t), vz(t). */
export const freeFallRef = (h0: number, vz0: number, g: number, t: number): { z: number; vz: number } => ({ z: h0 + vz0 * t - 0.5 * g * t * t, vz: vz0 - g * t });

/**
 * Poussée constante F sur une masse décroissante (débit µ) avec pesanteur constante g : vz(t) = vz0 + (F/µ) ln(m0/m) − g t,
 * z(t) = h0 + vz0 t − g t²/2 + (F/µ)(µ t − m ln(m0/m))/µ, m = m0 − µ t.
 */
export function verticalBurnRef(h0: number, vz0: number, m0: number, F: number, mu: number, g: number, t: number): { z: number; vz: number; m: number } {
  const m = m0 - mu * t;
  const c = F / mu;
  return { m, vz: vz0 + c * Math.log(m0 / m) - g * t, z: h0 + vz0 * t - 0.5 * g * t * t + (c * (mu * t - m * Math.log(m0 / m))) / mu };
}

/** Vitesse angulaire due à un braquage constant δ : ω = −(12 F l sin δ / (L² µ)) ln(m0/m) (barre de longueur L, inertie m L²/12, bras l, sens « inclinaison vers l'avant » positif). */
export const gimbalOmegaRef = (F: number, l: number, delta: number, L: number, mu: number, m0: number, m: number): number => (-12 * F * l * Math.sin(delta)) / (L * L * mu) * Math.log(m0 / m);

/** Accélération de traînée quadratique d'un corps de masse m dans l'air de densité rho, vitesse air (vax, vaz) : −½ ρ |va| va Cd A / m. */
export const dragAccelRef = (rho: number, vax: number, vaz: number, cd: number, area: number, m: number): [number, number] => {
  const va = Math.hypot(vax, vaz);
  const k = (-0.5 * rho * va * cd * area) / m;
  return [k * vax, k * vaz];
};

/** Chute verticale avec traînée quadratique depuis le repos : distance parcourue d(t) = ln(cosh(√(gk) t))/k, vitesse s(t) = √(g/k) tanh(√(gk) t), k = ρ Cd A/(2m). Renvoie la vitesse après une distance d. */
export function fallSpeedAfterDistance(d: number, rho: number, cd: number, area: number, m: number, g: number): number {
  const k = (rho * cd * area) / (2 * m);
  let lo = 0;
  let hi = 100;
  for (let i = 0; i < 100; i += 1) { const t = 0.5 * (lo + hi); if (Math.log(Math.cosh(Math.sqrt(g * k) * t)) / k < d) lo = t; else hi = t; }
  const t = 0.5 * (lo + hi);
  return Math.sqrt(g / k) * Math.tanh(Math.sqrt(g * k) * t);
}

/** Énergie spécifique, moment cinétique spécifique et apogée d'une orbite képlérienne à partir de (r, vr, vd) : E = v²/2 − µ/r, h = r vd, r_apo = (−µ − √(µ² + 2 E h²))/(2E) pour E < 0. */
export function keplerRef(mu: number, r: number, vr: number, vd: number): { E: number; h: number; rApo: number } {
  const E = 0.5 * (vr * vr + vd * vd) - mu / r;
  const h = r * vd;
  return { E, h, rApo: E < 0 ? (-mu - Math.sqrt(mu * mu + 2 * E * h * h)) / (2 * E) : Infinity };
}

/** Flux de chaleur de point d'arrêt de Sutton-Graves : q = k √(ρ/R_n) v³, k = 1,7415·10⁻⁴ (SI, W/m²). Renvoie des kW/m². */
export const suttonGravesKw = (rho: number, noseRadiusM: number, v: number): number => (1.7415e-4 * Math.sqrt(rho / noseRadiusM) * v ** 3) / 1e3;

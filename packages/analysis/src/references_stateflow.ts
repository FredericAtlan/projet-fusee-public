/**
 * Références INDÉPENDANTES du Stateflow (fiche 66) : classification des phases de vol écrite d'après les gardes IMPRIMÉES dans FLIGHT_STATEFLOW_META (texte), avec les
 * seuils d'hystérésis du commentaire du code ; cadence d'avance de la mémoire discrète d'un régulateur selon le motif d'appels RK4 ; fréquence effective d'un coupe-bande
 * numérique calculé pour un autre pas. N'importe rien du noyau ni du GNC.
 */
export type SfId = 'ON_PAD' | 'TOWER_CLEAR' | 'SUBSONIC_ASCENT' | 'MAX_Q_TRANSONIC' | 'SUPERSONIC_ASCENT' | 'EXOATM_COAST' | 'ENTRY_DESCENT' | 'TERMINAL_LANDING' | 'TOUCHDOWN';
export interface SfIn { alt: number; vz: number; q: number; mach: number; thrust: number; mass: number; tower: number }
const G = 9.80665;

/** Gardes par priorité décroissante : atterrissage, pas de tir, descente, balistique, tour, puis ascension (Max-Q avec hystérésis). */
export function refStateflow(prev: SfId, i: SfIn, airborne: boolean): SfId {
  const twr = i.thrust / Math.max(i.mass * G, 1);
  const on = i.thrust > 500;
  if (airborne && i.alt <= 0.6 && i.vz <= 0.5 && Math.abs(i.vz) < 4.5) return 'TOUCHDOWN';
  if (prev === 'TOUCHDOWN' && i.alt <= 1 && !on) return 'TOUCHDOWN';
  if (!airborne && i.alt < 0.8 && i.vz < 0.8 && twr < 1.05) return 'ON_PAD';
  const descending = i.vz < -1;
  if (descending && i.alt <= 3500) return 'TERMINAL_LANDING';
  if (descending && i.q >= 400 && i.vz < -10) return 'ENTRY_DESCENT';
  if (descending && !on) return 'EXOATM_COAST';
  if (descending) return 'ENTRY_DESCENT';
  if (!on && i.alt > 120 && i.q < 500) return 'EXOATM_COAST';
  if (i.alt <= i.tower + 15 && i.vz >= -1) return 'TOWER_CLEAR';
  const enter = (i.q >= 15000 && i.mach <= 2.2) || (i.mach >= 0.85 && i.mach <= 1.35);
  const stay = (i.q >= 12500 && i.mach <= 2.4) || (i.mach >= 0.8 && i.mach <= 1.42);
  if (prev === 'MAX_Q_TRANSONIC' ? stay : enter) return 'MAX_Q_TRANSONIC';
  if (i.mach > 1.35 || (prev === 'SUPERSONIC_ASCENT' && i.mach > 1.25 && on)) return 'SUPERSONIC_ASCENT';
  return 'SUBSONIC_ASCENT';
}

/**
 * Instants et incréments d'avance de la mémoire d'un régulateur qui n'avance que si t ≥ dernier + seuil, pour une intégration RK4 de pas h dont les étages sont évalués
 * à t0 + 1e-12·h, t0 + h/2 (deux fois) et t0 + h. Renvoie les incréments d'avance observés sur nSteps pas.
 */
export function advanceIncrements(h: number, threshold: (lastT: number, t: number) => boolean, nSteps = 6): number[] {
  const incs: number[] = [];
  let last = -1;
  for (let s = 0; s < nSteps; s += 1) {
    const t0 = s * h;
    for (const t of [t0 + 1e-12 * h, t0 + 0.5 * h, t0 + 0.5 * h, t0 + h]) {
      if (last < 0) { last = t; continue; }
      if (threshold(last, t)) { incs.push(t - last); last = t; }
    }
  }
  return incs;
}

/** Fréquence à laquelle un coupe-bande bilinéaire calculé pour (f0, dtRef) présente son creux quand il est cadencé à dt : f = atan(tan(π f0 dtRef))/(π dt). */
export const effectiveNotchHz = (f0: number, dtRef: number, dt: number): number => Math.atan(Math.tan(Math.PI * f0 * dtRef)) / (Math.PI * dt);

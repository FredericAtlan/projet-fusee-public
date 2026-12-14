/**
 * Mesures PUBLIÉES de démarrage de moteurs-fusées (fiche 48, § 11), lues À L'ŒIL sur des figures de rapports NASA. Aucune importation du noyau.
 *
 * Incertitude de lecture : ±0,15 s sur le temps et ±5 % de l'échelle finale sur l'ordonnée. Ces moteurs ne sont PAS le moteur modélisé :
 *  - RL10A-3-3A : LOX/LH₂, cycle à détente (expander), p_c nominale 475 psia (≈ 33 bar), rapport de mélange 5, essai au sol ;
 *  - SSME (RS-25) : LOX/LH₂, cycle à combustion étagée, 2,1 MN, p_c ≈ 207 bar (3006 psia nominal), essai E3001 démarré en dessous de 80 % de la puissance nominale.
 * Aucune mesure de démarrage d'un moteur LOX/CH₄ à pompes n'est publique à notre connaissance : ces deux séries ne permettent donc qu'un contrôle de PLAUSIBILITÉ
 * des durées et des formes, pas une validation.
 */
export interface Series {
  readonly name: string;
  readonly source: string;
  readonly finalValue: number;
  readonly unit: string;
  readonly t: readonly number[];
  readonly v: readonly number[];
}

/** NASA CR-195478 (Binder, 1995), figure 8(a) et 8(b) : RL10A-3-3A, essai au sol, temps depuis l'ordre de démarrage (MES). */
export const RL10_PC: Series = {
  name: 'RL10A-3-3A, pression de chambre (essai au sol)',
  source: 'NASA CR-195478, fig. 8(a), p. 17 du rapport',
  finalValue: 490,
  unit: 'psia',
  t: [0, 0.5, 1.0, 1.5, 1.8, 1.9, 2.0, 2.1, 2.3, 3.0, 4.0],
  v: [0, 15, 20, 35, 60, 230, 440, 470, 485, 490, 490],
};
export const RL10_PUMP: Series = {
  name: 'RL10A-3-3A, vitesse de la pompe à oxygène (essai au sol)',
  source: 'NASA CR-195478, fig. 8(b), p. 17 du rapport',
  finalValue: 13_300,
  unit: 'tr/min',
  t: [0, 0.5, 1.0, 1.5, 1.8, 2.0, 2.2, 2.3, 3.0, 4.0],
  v: [0, 900, 2000, 3800, 6800, 11_500, 14_000, 14_000, 13_300, 13_300],
};
/** AIAA 97-2687 / NASA CR-205359 (Bradley, 1997), figures 12 et 14 : SSME E3001, essai 902-641, démarrage jusqu'à 80 % de la puissance nominale. */
export const SSME_PC: Series = {
  name: 'SSME E3001, pression de la chambre principale (essai 902-641)',
  source: 'AIAA 97-2687, fig. 12, p. 9',
  finalValue: 2450,
  unit: 'psia',
  t: [0, 1.6, 1.8, 2.0, 2.2, 2.4, 2.6, 3.0, 3.4, 3.7, 4.0, 6.0],
  v: [0, 0, 100, 500, 850, 950, 1000, 1650, 2250, 2420, 2450, 2450],
};
export const SSME_PUMP: Series = {
  name: 'SSME E3001, vitesse de la turbopompe haute pression de carburant',
  source: 'AIAA 97-2687, fig. 14, p. 10',
  finalValue: 30_000,
  unit: 'tr/min',
  t: [0, 0.8, 1.0, 1.3, 1.7, 2.0, 2.2, 2.6, 3.0, 3.4, 3.8, 4.0, 6.0],
  v: [0, 0, 1500, 4500, 10_500, 16_000, 17_000, 17_500, 24_000, 28_500, 29_800, 30_000, 30_000],
};

/** Interpolation linéaire ; temps (s) auquel la série atteint la fraction `f` de sa valeur finale (première traversée). */
export function timeToFraction(s: Series, f: number): number {
  const target = f * s.finalValue;
  for (let i = 1; i < s.t.length; i += 1) {
    if (s.v[i]! >= target && s.v[i - 1]! < target) return s.t[i - 1]! + ((target - s.v[i - 1]!) / (s.v[i]! - s.v[i - 1]!)) * (s.t[i]! - s.t[i - 1]!);
  }
  return NaN;
}

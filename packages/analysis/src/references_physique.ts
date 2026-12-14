/**
 * Références INDÉPENDANTES du noyau pour la vérification physique par physique (fiches 43 et 44).
 *
 * Règle d'indépendance : ce fichier n'importe NI `@projetfusee/kernel`, NI `@projetfusee/specs`, NI `@projetfusee/gnc`.
 * Les constantes sont recopiées ici depuis la source citée (identifiants `V…` de `catalogue/verifications/_sources.json`),
 * puis comparées à celles du noyau par les épreuves : une faute de frappe d'un côté ne peut donc pas passer inaperçue
 * de l'autre. Un test automatique (`verification_runs.test.ts`) vérifie l'absence d'importation interdite.
 */

/**
 * Valeurs imprimées dans le DOCUMENT PRIMAIRE (V1, NIMA TR8350.2 3e éd. amendée 2000, copie Internet Archive de 2016) :
 * tableau 3.1 (p. 3-5) paramètres définissants ; tableau 3.3 (p. 3-7) constantes géométriques dérivées ;
 * tableau 3.4 (p. 3-7) constantes physiques dérivées ; tableau 5.1 (p. 5-4) coefficient dynamique EGM96 ; équation (4-1) : formule de gravité normale
 * « closed formula of Somigliana [33] ».
 */
export const WGS84_PRIMARY = {
  a: 6378137.0,
  invF: 298.257223563,
  omega: 7292115.0e-11,
  GM: 3986004.418e8,
  b: 6356752.3142,
  e2: 6.69437999014e-3,
  c20Geometric: -0.484166774985e-3, // tableau 3.3 : normalisé, dérivé des quatre paramètres définissants
  c20GeometricOriginalDelta: 7.5015e-11, // p. 3-6 : « diffère du C2,0 WGS 84 original de 7,5015×10⁻¹¹ »
  c20DynamicEgm96: -0.484165371736e-3, // tableau 5.1 : à utiliser pour la détermination d'orbite
  gammaE: 9.7803253359,
  gammaP: 9.8321849378,
  k: 0.00193185265241,
  m: 0.00344978650684,
} as const;

/** Conversion du coefficient normalisé C̄₂,₀ en J₂ : J₂ = −√5 · C̄₂,₀ (relation standard ; non imprimée dans les tableaux lus). */
export const j2FromC20 = (c20: number): number => -Math.sqrt(5) * c20;

/** Constantes WGS-84 telles qu'imprimées dans les sources lues (V2, V3, V4). */
export const WGS84_SOURCE = {
  a: 6378137.0, // V2 : « 6378137.0 m »
  invF: 298.257223563, // V2, V4
  omega: 72.92115e-6, // V2 : « 72.92115×10⁻⁶ rad/s » (imprimé ainsi)
  GM: 3.986004418e14, // V2 : « 3.986004418×10^14 m³/s² » (atmosphère comprise)
  bPrinted: 6356752.314245, // V2 : « ≈ 6356752.314245 m »
  e2Printed: 6.69437999014e-3, // V2, V4 : « 6.69437999014×10⁻³ »
  gammaE: 9.7803253359, // V3 : pesanteur normale à l'équateur [m/s²]
  gammaP: 9.8321849378, // V3 : pesanteur normale au pôle [m/s²]
} as const;

/** Valeurs de J₂ rencontrées dans les sources lues. Aucune source lue n'imprime un J₂ « WGS-84 » : voir `j2FromDefiningParameters`. */
export const J2_CANDIDATES = [
  { id: 'V16-GRS80', valeur: 1.08263e-3, note: 'GRS 80 : « J₂ = 108263×10⁻⁸ » (Wikipedia, Geodetic Reference System 1980)' },
  { id: 'V6-JGM3', valeur: 1.082635854e-3, note: 'JGM-3 : J̃₂ = −0,1082635854×10⁻² (page Geopotential_model)' },
  { id: 'V5-exemple', valeur: 1.08262668e-3, note: 'exemple de la page Nodal_precession : correspond au C̄₂,₀ dynamique EGM96 du tableau 5.1 de V1' },
] as const;

/** Paramètres définissants imprimés par la documentation de GeographicLib, qui cite « TR8350.2, table 3.1 » (V14). */
export const WGS84_DEFINING_V14 = { a: 6378137, invF: 298.257223563, omega: 7292115e-11, GM: 3986004.418e8 } as const;

/** GRS 80 imprimé (V16) : J₂ est un paramètre définissant, f en dérive. */
export const GRS80_SOURCE = { a: 6378137, GM: 3986005e8, omega: 7292115e-11, j2: 108263e-8, f: 0.003352810681183637418 } as const;

/** Forme numérique WGS-84 de la formule de gravité normale imprimée en V15 (k et e² tels qu'imprimés). */
export const SOMIGLIANA_WGS84_V15 = { gammaE: 9.7803253359, k: 0.00193185265241, e2: 0.00669437999013, gammaP: 9.8321849378 } as const;

/** Gradient vertical de la pesanteur normale en air libre [s⁻²] : valeur usuelle ; les pages lues impriment 3,0877, 3,08 et 3,0851 ×10⁻⁶ (V15). */
export const FREE_AIR_GRADIENT = 3.086e-6;
export const FREE_AIR_GRADIENTS_PRINTED = [3.0877e-6, 3.08e-6, 3.0851e-6] as const;

/**
 * J₂ (facteur de forme dynamique) déduit des quatre paramètres définissants (a, f, GM, ω) par la relation de
 * Heiskanen & Moritz (éq. 2-90 et 2-92, citées dans le commentaire du code de GeographicLib `FlatteningToJ2`, V18 ; le livre n'a
 * pas été ouvert) : J₂ = (e²/3) [1 − (2/15) m e' / q₀], m = ω² a² b / GM, e'² = e²/(1 − e²),
 * q₀ = ½ [(1 + 3/e'²) arctan e' − 3/e'].
 */
export function j2FromDefiningParameters(a: number, f: number, gm: number, omega: number): number {
  const b = a * (1 - f);
  const e2 = f * (2 - f);
  const ep = Math.sqrt(e2 / (1 - e2));
  const m = (omega * omega * a * a * b) / gm;
  const q0 = 0.5 * ((1 + 3 / (ep * ep)) * Math.atan(ep) - 3 / ep);
  return (e2 / 3) * (1 - (2 * m * ep) / (15 * q0));
}

export function wgs84Derived(): { f: number; b: number; e2: number; k: number } {
  const { a, invF, gammaE, gammaP } = WGS84_SOURCE;
  const f = 1 / invF;
  const b = a * (1 - f);
  const e2 = f * (2 - f);
  const k = (b * gammaP - a * gammaE) / (a * gammaE); // V3 : k = (b γp − a γe)/(a γe)
  return { f, b, e2, k };
}

/** Pesanteur normale de Somigliana [m/s²] à la latitude géodésique (rad), sur l'ellipsoïde. */
export function somiglianaGravity(latRad: number): number {
  const { e2, k } = wgs84Derived();
  const s2 = Math.sin(latRad) ** 2;
  return (WGS84_SOURCE.gammaE * (1 + k * s2)) / Math.sqrt(1 - e2 * s2);
}

/** Vitesse circulaire et période pour une orbite de rayon r (solution exacte du problème de Kepler). */
export function circularOrbit(mu: number, r: number): { v: number; period: number } {
  return { v: Math.sqrt(mu / r), period: 2 * Math.PI * Math.sqrt((r * r * r) / mu) };
}

/** Potentiel de gravité positif U = μ/r [1 − J₂ (R/r)² P₂(sin φ)], P₂(x) = (3x² − 1)/2 (V6, signe de U opposé à celui de la page). */
export function potentialJ2(x: number, y: number, z: number, mu: number, j2: number, re: number): number {
  const r = Math.hypot(x, y, z);
  const p2 = 0.5 * (3 * (z / r) ** 2 - 1);
  return (mu / r) * (1 - j2 * (re / r) ** 2 * p2);
}

/** Gradient de U par différences finies centrées (pas h en mètres) : l'accélération de gravité est ∇U. */
export function gradientNumeric(
  f: (x: number, y: number, z: number) => number,
  x: number,
  y: number,
  z: number,
  h = 1.0,
): [number, number, number] {
  return [
    (f(x + h, y, z) - f(x - h, y, z)) / (2 * h),
    (f(x, y + h, z) - f(x, y - h, z)) / (2 * h),
    (f(x, y, z + h) - f(x, y, z - h)) / (2 * h),
  ];
}

/** Dérive séculaire du nœud ascendant due à J₂ [rad/s] (V5) : −(3/2) J₂ (R/p)² n cos i, p = a(1 − e²), n = √(μ/a³). */
export function nodalRegressionRate(mu: number, a: number, e: number, incRad: number, j2: number, re: number): number {
  const p = a * (1 - e * e);
  const n = Math.sqrt(mu / (a * a * a));
  return -1.5 * j2 * (re / p) ** 2 * n * Math.cos(incRad);
}

/** Un pas de Runge-Kutta d'ordre 4 classique (V7), pour un système y' = f(t, y). */
export function rk4Step(f: (t: number, y: number[]) => number[], t: number, y: number[], h: number): number[] {
  const add = (u: number[], v: number[], s: number) => u.map((ui, i) => ui + s * v[i]!);
  const k1 = f(t, y);
  const k2 = f(t + h / 2, add(y, k1, h / 2));
  const k3 = f(t + h / 2, add(y, k2, h / 2));
  const k4 = f(t + h, add(y, k3, h));
  return y.map((yi, i) => yi + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
}

export interface DropTrace {
  readonly t: number[];
  readonly vEast: number[];
  readonly vNorth: number[];
  readonly xEast: number[];
  readonly altitude: number[];
  readonly tContact: number;
  readonly vEastContact: number;
  readonly vNorthContact: number;
  readonly xEastContact: number;
}

/**
 * Chute libre sans air depuis l'altitude h0, partant du repos par rapport à la Terre, dans le repère tournant local ENU :
 *   dv/dt = (0, 0, −g(h)) − 2 Ω × v ,  Ω = ω (0, cos φ, sin φ) , g(h) = γ(φ) − gradient · h .
 * Formulation DIFFÉRENTE de celle du noyau (qui intègre en repère inertiel) : c'est le point de la comparaison.
 */
export function dropInRotatingFrame(latRad: number, h0: number, omega: number, dt = 0.001, gradient = FREE_AIR_GRADIENT): DropTrace {
  const g0 = somiglianaGravity(latRad);
  const om = [0, omega * Math.cos(latRad), omega * Math.sin(latRad)];
  const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const f = (_t: number, y: number[]): number[] => {
    const c = cross(om, [y[3]!, y[4]!, y[5]!]);
    return [y[3]!, y[4]!, y[5]!, -2 * c[0]!, -2 * c[1]!, -(g0 - gradient * y[2]!) - 2 * c[2]!];
  };
  let y = [0, 0, h0, 0, 0, 0];
  let t = 0;
  const T: number[] = [0];
  const VE: number[] = [0];
  const VN: number[] = [0];
  const XE: number[] = [0];
  const ALT: number[] = [h0];
  for (let guard = 0; guard < 2_000_000; guard += 1) {
    const prev = y;
    const next = rk4Step(f, t, y, dt);
    if (next[2]! <= 0) {
      const s = prev[2]! / (prev[2]! - next[2]!);
      const lerp = (i: number) => prev[i]! + s * (next[i]! - prev[i]!);
      const tc = t + s * dt;
      T.push(tc);
      VE.push(lerp(3));
      VN.push(lerp(4));
      XE.push(lerp(0));
      ALT.push(0);
      return { t: T, vEast: VE, vNorth: VN, xEast: XE, altitude: ALT, tContact: tc, vEastContact: lerp(3), vNorthContact: lerp(4), xEastContact: lerp(0) };
    }
    y = next;
    t += dt;
    if (Math.round(t / dt) % 50 === 0) {
      T.push(t);
      VE.push(y[3]!);
      VN.push(y[4]!);
      XE.push(y[0]!);
      ALT.push(y[2]!);
    }
  }
  throw new Error('dropInRotatingFrame : pas de contact');
}

/** Résultat de premier ordre en Ω (dérivé à la main dans la page de vérification) : v_E = ω g cos φ t². */
export function eastVelocityFirstOrder(omega: number, g: number, latRad: number, t: number): number {
  return omega * g * Math.cos(latRad) * t * t;
}

/** Pente de convergence entre deux pas successifs : log₂(e₁/e₂) quand h est divisé par 2. */
export function observedOrder(hCoarse: number, errCoarse: number, hFine: number, errFine: number): number {
  return Math.log(errCoarse / errFine) / Math.log(hCoarse / hFine);
}

/**
 * Composante Nord de la dérive d'une chute libre quand la rotation est coupée (Terre « gelée ») : sans force centrifuge,
 * la gravité ne suit plus la verticale géodésique. Accélération horizontale = ω² p sin φ, avec p = (N + h) cos φ la
 * distance à l'axe et N le rayon de courbure de la verticale principale ; la vitesse acquise vaut cette accélération × t.
 */
export function centrifugalNorthDrift(latRad: number, h: number, omega: number, tFall: number): number {
  const { a } = WGS84_SOURCE;
  const { e2 } = wgs84Derived();
  const n = a / Math.sqrt(1 - e2 * Math.sin(latRad) ** 2);
  const p = (n + h) * Math.cos(latRad);
  return omega * omega * p * Math.sin(latRad) * tFall;
}

/**
 * Matrice C_{NED/ECEF} (lignes : Nord, Est, Bas ; 9 nombres, ligne par ligne) construite par la GÉOMÉTRIE de l'ellipsoïde, sans reprendre
 * la formule trigonométrique du noyau :
 *  - Nord = tangente au méridien : dérivée numérique (différences centrées) de la surface paramétrée en latitude, normalisée ;
 *  - Est = tangente au parallèle : dérivée numérique en longitude, normalisée ;
 *  - Bas = opposé de la normale à l'ellipsoïde, gradient de F = (x² + y²)/a² + z²/b² normalisé (la verticale géodésique).
 */
export function nedFromGeometry(latRad: number, lonRad: number): number[] {
  const { a } = WGS84_SOURCE;
  const { e2, b } = wgs84Derived();
  const surf = (la: number, lo: number): [number, number, number] => {
    const n = a / Math.sqrt(1 - e2 * Math.sin(la) ** 2);
    return [n * Math.cos(la) * Math.cos(lo), n * Math.cos(la) * Math.sin(lo), n * (1 - e2) * Math.sin(la)];
  };
  const h = 1e-6;
  const unit = (v: number[]) => {
    const n = Math.hypot(v[0]!, v[1]!, v[2]!);
    return v.map((c) => c / n);
  };
  const p1 = surf(latRad + h, lonRad);
  const p0 = surf(latRad - h, lonRad);
  const north = unit([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]);
  const q1 = surf(latRad, lonRad + h);
  const q0 = surf(latRad, lonRad - h);
  const east = unit([q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]]);
  const s = surf(latRad, lonRad);
  const down = unit([-2 * s[0] / (a * a), -2 * s[1] / (a * a), -2 * s[2] / (b * b)]);
  return [...north, ...east, ...down];
}

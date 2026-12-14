/**
 * Marges à plusieurs points de vol (fiche 84) : le modèle de marges est linéaire autour d'UN point ; ici on le recalcule en cinq points de
 * l'ascension du micro-lanceur (masse, pression, pression dynamique, poussée) avec les gains et le coupe-bande donnés.
 * Les trois points intermédiaires viennent de data/gnc/tvc_gains_generique.json (flight_points) ; décollage et fin de combustion sont des HYPOTHÈSES.
 */
import { CoupledFlexibleRocket, DEFAULT_EMA_PARAMS, EmaActuator5thOrder, deriveFlexParamsFromVehicle, type ClosedLoopGustGains, type EmaParams, type FlexibleVehicleParams } from '@projetfusee/kernel';
import { getLang, type PropulsionTableSpec, type VehicleSpec } from '@projetfusee/specs';
import { AUTHORITY_SCALE_MAX, AUTHORITY_SCALE_MIN } from '@projetfusee/gnc';
import { evaluateClosedLoopSpectrum17, evaluateExactMargins17, type ExactMarginsReport, type NicholsAlert } from './margins.js';

export interface FlightPointSpec {
  readonly name: string;
  readonly source: 'fichier de conception' | 'hypothèse';
  readonly massKg: number;
  readonly pAmbPa: number;
  readonly qDynPa: number;
  readonly vAirMS: number;
  readonly throttle: number;
}

export const FLIGHT_POINTS_GENERIQUE: readonly FlightPointSpec[] = [
  { name: 'décollage', source: 'hypothèse', massKg: 18_500, pAmbPa: 101_325, qDynPa: 50, vAirMS: 10, throttle: 1.0 },
  { name: 'post_liftoff', source: 'fichier de conception', massKg: 17_213, pAmbPa: 95_274, qDynPa: 4_051, vAirMS: 83.4, throttle: 1.0 },
  { name: 'pre_maxq', source: 'fichier de conception', massKg: 15_952, pAmbPa: 78_233, qDynPa: 16_212, vAirMS: 180.7, throttle: 1.0 },
  { name: 'maxq', source: 'fichier de conception', massKg: 14_231, pAmbPa: 40_721, qDynPa: 26_891, vAirMS: 303.1, throttle: 0.7244 },
  { name: 'après Max-Q', source: 'hypothèse', massKg: 9_000, pAmbPa: 12_000, qDynPa: 14_000, vAirMS: 700, throttle: 1.0 },
  { name: 'fin de combustion', source: 'hypothèse', massKg: 3_000, pAmbPa: 1_500, qDynPa: 3_000, vAirMS: 1_500, throttle: 1.0 },
];

export interface MarginsAtPoint {
  readonly point: FlightPointSpec;
  /** Autorité de commande T·l/I_yy [rad/s²] au point et facteur de gain appliqué par la programmation par l'autorité (1 si désactivée). */
  readonly authorityRadS2: number;
  readonly gainScale: number;
  readonly margins: ExactMarginsReport;
  /** Alerte du gabarit de Nichols (informative : n'entre pas dans `compliant`). */
  readonly nichols: NicholsAlert;
  readonly compliant: boolean;
}

/**
 * Critères de conformité (≥ 6 dB, ≥ 6 dB, ≥ 30°, ≥ 100 ms) ; le critère de pôle (< −0,01 s⁻¹) porte sur les pôles OSCILLANTS (|Im| > 2 rad/s), un pôle réel lent (corps rigide
 * quasi libre au décollage ou à gain réduit en fin de combustion) étant seulement exigé stable (fiche 88).
 */
export function isCompliant(m: ExactMarginsReport): boolean {
  return m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < 0 && m.maxOscillatoryRe < -0.01;
}

export function evaluateMarginsAtFlightPoints(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  gains: ClosedLoopGustGains,
  points: readonly FlightPointSpec[] = FLIGHT_POINTS_GENERIQUE,
  opts: { authorityScheduling?: boolean; authorityRefPoint?: string; derive?: (point: FlightPointSpec) => FlexibleVehicleParams; /** Échelles appliquées aux paramètres flexibles (incertitudes : fréquence f₁, pente modale ψ_imu). */ flexScale?: { f1?: number; psiImu?: number }; /** Retard pur supplémentaire de la boucle [s] (capteur) : phase et retard de phase réduits au premier ordre, croisement supposé inchangé. */ extraDelayS?: number; emaParams?: EmaParams } = {},
): MarginsAtPoint[] {
  const ema = new EmaActuator5thOrder(opts.emaParams ?? DEFAULT_EMA_PARAMS);
  const derive0 = opts.derive ?? ((point: FlightPointSpec) => deriveFlexParamsFromVehicle(vehicle, propTable, { massKg: point.massKg, pAmbPa: point.pAmbPa, qDynPa: point.qDynPa, vAirMS: point.vAirMS, throttle: point.throttle }));
  const derive = (point: FlightPointSpec): FlexibleVehicleParams => {
    const p = derive0(point);
    const fs = opts.flexScale;
    if (!fs) return p;
    return { ...p, freqModesHz: [p.freqModesHz[0] * (fs.f1 ?? 1), p.freqModesHz[1]], psiImu: [p.psiImu[0] * (fs.psiImu ?? 1), p.psiImu[1] * (fs.psiImu ?? 1)] };
  };
  const authority = (point: FlightPointSpec): number => { const p = derive(point); return (p.thrustN * p.lGimbal) / p.iFixed; };
  const refPoint = points.find((x) => x.name === (opts.authorityRefPoint ?? 'post_liftoff')) ?? points[0]!;
  const muRef = authority(refPoint);
  return points.map((point) => {
    const params = derive(point);
    const mu = authority(point);
    const gainScale = opts.authorityScheduling ? Math.min(AUTHORITY_SCALE_MAX, Math.max(AUTHORITY_SCALE_MIN, muRef / mu)) : 1.0;
    const g = { ...gains, kp: gains.kp * gainScale, kd: gains.kd * gainScale };
    const rocket = new CoupledFlexibleRocket(params, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false });
    const margins0 = evaluateExactMargins17(rocket, ema, g, true);
    const dl = opts.extraDelayS ?? 0;
    const margins: ExactMarginsReport = dl > 0 && margins0.stable && margins0.delayMarginMs > 0 ? { ...margins0, phaseMarginDeg: margins0.phaseMarginDeg * Math.max(0, 1 - (dl * 1000) / margins0.delayMarginMs), delayMarginMs: margins0.delayMarginMs - dl * 1000 } : margins0;
    const nichols = margins.stable ? evaluateClosedLoopSpectrum17(rocket, ema, g, true, 400).nicholsAlert : { hit: false, freqHz: 0, depth: 0 };
    return { point, authorityRadS2: mu, gainScale, margins, nichols, compliant: isCompliant(margins) };
  });
}

/** Libellé affichable d'un point de vol (les noms français servent de clés dans le code ; seul l'affichage change). */
export function flightPointLabel(name: string): string {
  const en: Record<string, string> = { 'décollage': 'liftoff', 'après Max-Q': 'after Max-Q', 'fin de combustion': 'burnout' };
  return getLang() === 'en' ? (en[name] ?? name) : name;
}

/** Libellé affichable de la source d'un point de vol. */
export function flightPointSourceLabel(source: string): string {
  const en: Record<string, string> = { 'fichier de conception': 'design file', 'hypothèse': 'assumption' };
  return getLang() === 'en' ? (en[source] ?? source) : source;
}

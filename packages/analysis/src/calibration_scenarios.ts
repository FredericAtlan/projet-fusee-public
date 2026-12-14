/**
 * Bibliothèque headless des scénarios de calibration avec chronogrammes,
 * cartographies de gains (Gain Scheduling) et évaluateurs multi-scénarios
 * réellement couplés au véhicule (2a) et aux drapeaux physiques (2b).
 * Zéro DOM, 100 % exécutable sous Node (CLI/CI) et dans le navigateur.
 */

import type {
  ArtifactNode,
  AscentRegulatorParams,
  FirstStageReturnSpec,
  GainSchedulePoint,
  LandingRegulatorParams,
  PhysicsFlags,
  PropulsionTableSpec,
  ReturnPhysicsFlags,
  VehicleSpec,
} from '@projetfusee/specs';
import { tr } from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  DEFAULT_FLEX_PARAMS,
  EmaActuator5thOrder,
  deriveFlexParamsFromVehicle,
  simulateClosedLoopGust,
  simulateFullReturn,
  simulateLandingBurn,
  type FlexibleVehicleParams,
} from '@projetfusee/kernel';
import {
  ASCENT_MLP_E_SCALE,
  ASCENT_MLP_OMEGA_SCALE,
  FLIGHT_STATEFLOW_META,
  NeuralMlpModel,
  buildSeededAscentMlpSpec,
  createLandingGuidanceFromParams,
} from '@projetfusee/gnc';
import { evaluateClosedLoopSpectrum17, type ClosedLoopSpectrum17 } from './margins.js';

export interface ChronogramSeries {
  readonly label: string;
  readonly unit: string;
  readonly color: string;
  readonly points: readonly { readonly x: number; readonly y: number }[];
}

export interface CalibrationScenarioDef {
  readonly id: string;
  readonly domain: 'ascent' | 'landing';
  readonly title: string;
  readonly badge: string;
  readonly description: string;
  readonly defaultSelected: boolean;
  readonly xAxisLabel: string;
  readonly series: readonly ChronogramSeries[];
  /** Paramètres physiques spécifiques du scénario (utilisés par les évaluateurs headless). */
  readonly ascentCfg?: {
    readonly gustPeakMS: number;
    readonly gustDurationS: number;
    readonly f1Scale: number;
    readonly psiImuScale: number;
    readonly qDynScale: number;
    readonly extraDelayMs: number;
    readonly initialThetaDeg: number;
    /** Si défini, simule également le dégagement métrique de la tour sous vent latéral constant (m/s). */
    readonly towerWindMS?: number;
  };
  readonly landingCfg?: {
    readonly fullReturn: boolean;
    readonly x0M: number;
    readonly windHorizontalMS: number;
    readonly massErrorFrac: number;
    readonly thrustErrorFrac: number;
  };
}

function makeGustSeries(tMax: number, tStart: number, dur: number, peak: number): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  const N = 40;
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * tMax;
    const y =
      t >= tStart && t <= tStart + dur
        ? 0.5 * peak * (1 - Math.cos((2 * Math.PI * (t - tStart)) / Math.max(dur, 0.1)))
        : 0;
    pts.push({ x: Number(t.toFixed(2)), y: Number(y.toFixed(2)) });
  }
  return pts;
}

function makeStepSeries(tMax: number, tStep: number, val: number): { x: number; y: number }[] {
  return [
    { x: 0, y: 0 },
    { x: Math.max(0, tStep - 0.05), y: 0 },
    { x: tStep, y: val },
    { x: tMax, y: val },
  ];
}

function makeConstSeries(xMax: number, val: number): { x: number; y: number }[] {
  return [
    { x: 0, y: val },
    { x: xMax, y: val },
  ];
}

/** 6 scénarios transparents de calibration / robustesse pour le Décollage. */
export const ASCENT_CALIBRATION_SCENARIOS: readonly CalibrationScenarioDef[] = [
  {
    id: 'asc-maxq-gust-15',
    domain: 'ascent',
    title: tr('Max-Q nominal — Rafale 1-cosinus 15 m/s', 'Nominal Max-Q — 15 m/s 1-cosine gust'),
    badge: 'NOMINAL',
    description: tr('Rafale latérale 1-cosinus de 15 m/s (durée 3,0 s) au pic de pression dynamique Max-Q. Critères : marges 6 dB / 30° / 100 ms et |θ| < 4°.', '15 m/s lateral 1-cosine gust (duration 3.0 s) at the Max-Q dynamic pressure peak. Criteria: margins 6 dB / 30° / 100 ms and |θ| < 4°.'),
    defaultSelected: true,
    xAxisLabel: tr('Temps [s]', 'Time [s]'),
    series: [
      { label: tr('Rafale vent', 'Wind gust'), unit: 'm/s', color: '#38bdf8', points: makeGustSeries(6.0, 0.5, 3.0, 15) },
      { label: 'q_dyn / 1000', unit: 'kPa', color: '#fbbf24', points: makeConstSeries(6.0, 28) },
    ],
    ascentCfg: { gustPeakMS: 15, gustDurationS: 3.0, f1Scale: 1.0, psiImuScale: 1.0, qDynScale: 1.0, extraDelayMs: 0, initialThetaDeg: 0 },
  },
  {
    id: 'asc-flex-disp-low',
    domain: 'ascent',
    title: tr('Robustesse souple — Flexion f₁ −15 % & IMU +20 %', 'Flexible robustness — Bending f₁ −15% & IMU +20%'),
    badge: tr('DISPERSION', 'DISPERSION'),
    description: tr('Dispersion basse sur la 1re fréquence propre structurale (−15 %) avec pente modale IMU amplifiée (+20 %) : teste la largeur du filtre notch.', 'Low dispersion on the 1st structural natural frequency (−15%) with amplified IMU mode slope (+20%): tests the width of the notch filter.'),
    defaultSelected: true,
    xAxisLabel: tr('Temps [s]', 'Time [s]'),
    series: [
      { label: tr('Rafale vent', 'Wind gust'), unit: 'm/s', color: '#38bdf8', points: makeGustSeries(6.0, 0.5, 2.5, 12) },
      { label: tr('Écart f₁', 'f₁ offset'), unit: '%', color: '#f472b6', points: makeConstSeries(6.0, -15) },
    ],
    ascentCfg: { gustPeakMS: 12, gustDurationS: 2.5, f1Scale: 0.85, psiImuScale: 1.2, qDynScale: 1.0, extraDelayMs: 0, initialThetaDeg: 0 },
  },
  {
    id: 'asc-flex-disp-high',
    domain: 'ascent',
    title: tr('Robustesse souple — Flexion f₁ +15 %', 'Flexible robustness — Bending f₁ +15%'),
    badge: tr('DISPERSION', 'DISPERSION'),
    description: tr('Dispersion haute de la fréquence du 1er mode propre (+15 %) à Max-Q : vérifie l’absence d’instabilité haute fréquence au-dessus du notch.', 'High dispersion of the 1st mode frequency (+15%) at Max-Q: checks that there is no high-frequency instability above the notch.'),
    defaultSelected: true,
    xAxisLabel: tr('Temps [s]', 'Time [s]'),
    series: [
      { label: tr('Rafale vent', 'Wind gust'), unit: 'm/s', color: '#38bdf8', points: makeGustSeries(6.0, 0.5, 2.5, 12) },
      { label: tr('Écart f₁', 'f₁ offset'), unit: '%', color: '#a78bfa', points: makeConstSeries(6.0, 15) },
    ],
    ascentCfg: { gustPeakMS: 12, gustDurationS: 2.5, f1Scale: 1.15, psiImuScale: 1.0, qDynScale: 1.0, extraDelayMs: 0, initialThetaDeg: 0 },
  },
  {
    id: 'asc-pad-twang-wind',
    domain: 'ascent',
    title: tr('Sortie de tour — Vent latéral 12 m/s & déport initial', 'Tower exit — 12 m/s crosswind & initial offset'),
    badge: tr('PAS DE TIR', 'LAUNCH PAD'),
    description: tr('Écart angulaire initial de +1,5° au lâcher des pinces sous vent latéral : vérifie le rappel rapide sans saturation TVC.', 'Initial angular error of +1.5° at hold-down release under crosswind: checks the fast recovery without TVC saturation.'),
    defaultSelected: true,
    xAxisLabel: tr('Temps [s]', 'Time [s]'),
    series: [
      { label: tr('Vent pas de tir', 'Launch pad wind'), unit: 'm/s', color: '#38bdf8', points: makeGustSeries(6.0, 0.2, 4.0, 12) },
      { label: tr('Écart θ₀', 'θ₀ offset'), unit: 'deg', color: '#34d399', points: makeStepSeries(6.0, 0.2, 1.5) },
    ],
    ascentCfg: { gustPeakMS: 12, gustDurationS: 4.0, f1Scale: 0.92, psiImuScale: 1.0, qDynScale: 0.35, extraDelayMs: 0, initialThetaDeg: 1.5 },
  },
  {
    id: 'asc-tower-clearance-wind',
    domain: 'ascent',
    title: tr('Dégagement de la tour — Vent latéral 14 m/s vers la tour', 'Tower clearance — 14 m/s crosswind toward the tower'),
    badge: tr('TOUR', 'TOWER'),
    description: tr('Vent latéral soutenu poussant la fusée vers la tour + excentrement de poussée : mesure la distance réelle minimale à la tour (en mètres) jusqu’au dégagement complet.', 'Sustained crosswind pushing the rocket toward the tower + thrust offset: measures the actual minimum distance to the tower (in metres) until complete clearance.'),
    defaultSelected: true,
    xAxisLabel: tr('Temps [s]', 'Time [s]'),
    series: [
      { label: tr('Vent vers tour', 'Wind toward tower'), unit: 'm/s', color: '#f59e0b', points: makeConstSeries(6.0, 14) },
      { label: tr('Altitude tour', 'Tower altitude'), unit: 'm', color: '#34d399', points: [{ x: 0, y: 0 }, { x: 2.0, y: 8 }, { x: 4.0, y: 32 }, { x: 6.0, y: 72 }] },
    ],
    ascentCfg: { gustPeakMS: 14, gustDurationS: 4.5, f1Scale: 0.9, psiImuScale: 1.0, qDynScale: 0.25, extraDelayMs: 0, initialThetaDeg: 0, towerWindMS: 14 },
  },
  {
    id: 'asc-step-pitch',
    domain: 'ascent',
    title: tr('Échelon d’attitude +2,5° (temps de réponse)', '+2.5° attitude step (response time)'),
    badge: tr('STIMULUS', 'STIMULUS'),
    description: tr('Stimulus d’échelon angulaire en vol (basculement virage gravitaire) : évalue l’amortissement et le braquage pic de la tuyère.', 'Angular step stimulus in flight (gravity-turn pitchover): evaluates damping and peak nozzle deflection.'),
    defaultSelected: false,
    xAxisLabel: tr('Temps [s]', 'Time [s]'),
    series: [
      { label: tr('Consigne θ_ref', 'Command θ_ref'), unit: 'deg', color: '#34d399', points: makeStepSeries(6.0, 0.4, 2.5) },
    ],
    ascentCfg: { gustPeakMS: 0, gustDurationS: 1.0, f1Scale: 1.0, psiImuScale: 1.0, qDynScale: 0.8, extraDelayMs: 0, initialThetaDeg: 2.5 },
  },
  {
    id: 'asc-extreme-gust-25',
    domain: 'ascent',
    title: tr('Cas extrême — Rafale 25 m/s + q_dyn +15 % + latence', 'Extreme case — 25 m/s gust + q_dyn +15% + latency'),
    badge: tr('EXTRÊME', 'EXTREME'),
    description: tr('Rafale sévère de 25 m/s combinée à +15 % de pression dynamique et +20 ms de retard calculateur : sollicite les butées TVC et la marge de retard.', 'Severe 25 m/s gust combined with +15% dynamic pressure and +20 ms computer delay: stresses the TVC stops and the delay margin.'),
    defaultSelected: false,
    xAxisLabel: tr('Temps [s]', 'Time [s]'),
    series: [
      { label: tr('Rafale extrême', 'Extreme gust'), unit: 'm/s', color: '#f87171', points: makeGustSeries(6.0, 0.5, 2.2, 25) },
      { label: 'q_dyn (+15%)', unit: 'kPa', color: '#fbbf24', points: makeConstSeries(6.0, 32.2) },
    ],
    ascentCfg: { gustPeakMS: 25, gustDurationS: 2.2, f1Scale: 1.0, psiImuScale: 1.1, qDynScale: 1.15, extraDelayMs: 20, initialThetaDeg: 0 },
  },
];

/** 6 scénarios transparents de calibration / validation pour le Retour sur Terre (Falcon 9). */
export const LANDING_CALIBRATION_SCENARIOS: readonly CalibrationScenarioDef[] = [
  {
    id: 'ret-nominal-150m',
    domain: 'landing',
    title: tr('Approche barge nominale — Déport latéral x₀ = +150 m', 'Nominal barge approach — Lateral offset x₀ = +150 m'),
    badge: 'NOMINAL',
    description: tr('Hoverslam terminal depuis 3 km avec décalage initial de 150 m par rapport au centre de la barge, vent calme.', 'Terminal hoverslam from 3 km with an initial offset of 150 m from the barge centre, calm wind.'),
    defaultSelected: true,
    xAxisLabel: 'Altitude [km]',
    series: [
      { label: tr('Déport x₀', 'Offset x₀'), unit: 'm', color: '#38bdf8', points: [{ x: 0, y: 0 }, { x: 1.2, y: 45 }, { x: 3.0, y: 150 }] },
      { label: tr('Vent', 'Wind'), unit: 'm/s', color: '#94a3b8', points: makeConstSeries(3.0, 0) },
    ],
    landingCfg: { fullReturn: false, x0M: 150, windHorizontalMS: 0, massErrorFrac: 0, thrustErrorFrac: 0 },
  },
  {
    id: 'ret-crosswind-15',
    domain: 'landing',
    title: tr('Vent traversier soutenu 15 m/s (x₀ = 0 m)', 'Sustained 15 m/s crosswind (x₀ = 0 m)'),
    badge: tr('VENT', 'WIND'),
    description: tr('Cisaillement horizontal constant de 15 m/s en phase finale : teste le rejet de perturbation latérale et la verticalisation avant contact.', 'Constant 15 m/s horizontal shear in the final phase: tests lateral disturbance rejection and verticalization before contact.'),
    defaultSelected: true,
    xAxisLabel: 'Altitude [km]',
    series: [
      { label: tr('Vent traversier', 'Crosswind'), unit: 'm/s', color: '#fbbf24', points: [{ x: 0, y: 6 }, { x: 1.0, y: 15 }, { x: 3.0, y: 15 }] },
    ],
    landingCfg: { fullReturn: false, x0M: 0, windHorizontalMS: 15, massErrorFrac: 0, thrustErrorFrac: 0 },
  },
  {
    id: 'ret-combined-150-10',
    domain: 'landing',
    title: tr('Combiné — Déport +150 m + Vent 10 m/s', 'Combined — Offset +150 m + 10 m/s wind'),
    badge: tr('COMBINÉ', 'COMBINED'),
    description: tr('Combine rattrapage de trajectoire latérale et vent de travers : vérifie la garde d’inclinaison max et les butées cardan.', 'Combines lateral trajectory recovery and crosswind: checks the max tilt guard and the gimbal stops.'),
    defaultSelected: true,
    xAxisLabel: 'Altitude [km]',
    series: [
      { label: tr('Déport x₀', 'Offset x₀'), unit: 'm', color: '#38bdf8', points: [{ x: 0, y: 0 }, { x: 3.0, y: 150 }] },
      { label: tr('Vent', 'Wind'), unit: 'm/s', color: '#fbbf24', points: makeConstSeries(3.0, 10) },
    ],
    landingCfg: { fullReturn: false, x0M: 150, windHorizontalMS: 10, massErrorFrac: 0, thrustErrorFrac: 0 },
  },
  {
    id: 'ret-mass-err-10',
    domain: 'landing',
    title: tr('Incertitude masse +10 % (test estimateur accélérométrique)', 'Mass uncertainty +10% (accelerometer estimator test)'),
    badge: tr('ROBUSTESSE', 'ROBUSTNESS'),
    description: tr('Masse réelle supérieure de +10 % au modèle embarqué : démontre le rôle critique de l’estimateur de masse coché en 2b.', 'Actual mass 10% above the onboard model: demonstrates the critical role of the mass estimator ticked in 2b.'),
    defaultSelected: true,
    xAxisLabel: 'Altitude [km]',
    series: [
      { label: tr('Erreur masse', 'Mass error'), unit: '%', color: '#f472b6', points: makeConstSeries(3.0, 10) },
      { label: tr('Déport x₀', 'Offset x₀'), unit: 'm', color: '#38bdf8', points: [{ x: 0, y: 0 }, { x: 3.0, y: 100 }] },
    ],
    landingCfg: { fullReturn: false, x0M: 100, windHorizontalMS: 0, massErrorFrac: 0.1, thrustErrorFrac: 0 },
  },
  {
    id: 'ret-far-offset-225',
    domain: 'landing',
    title: tr('Déport extrême x₀ = +225 m', 'Extreme offset x₀ = +225 m'),
    badge: tr('EXTRÊME', 'EXTREME'),
    description: tr('Limite d’enveloppe latérale : met en défaut les lois simples (bascule/hors barge) et valide la loi convexe à temps final libre.', 'Lateral envelope limit: defeats the simple laws (tumble / off the barge) and validates the convex law with free final time.'),
    defaultSelected: false,
    xAxisLabel: 'Altitude [km]',
    series: [
      { label: tr('Déport extrême', 'Extreme offset'), unit: 'm', color: '#f87171', points: [{ x: 0, y: 0 }, { x: 3.0, y: 225 }] },
    ],
    landingCfg: { fullReturn: false, x0M: 225, windHorizontalMS: 0, massErrorFrac: 0, thrustErrorFrac: 0 },
  },
  {
    id: 'ret-full-return-180',
    domain: 'landing',
    title: tr('Retour complet MECO → Flip 180° → Entry Burn → Barge', 'Full return MECO → 180° Flip → Entry Burn → Barge'),
    badge: 'MISSION',
    description: tr('Chaîne complète depuis 83 km : sollicite l’écrantage rétropropulsif supersonique et la perte transsonique des grid fins cochés en 2b.', 'Full chain from 83 km: stresses the supersonic retropropulsion shielding and the transonic loss of the grid fins ticked in 2b.'),
    defaultSelected: false,
    xAxisLabel: 'Altitude [km]',
    series: [
      { label: tr('Profil altitude', 'Altitude profile'), unit: 'km', color: '#34d399', points: [{ x: 0, y: 83 }, { x: 0.8, y: 118 }, { x: 1.8, y: 55 }, { x: 2.6, y: 12 }, { x: 3.0, y: 0 }] },
    ],
    landingCfg: { fullReturn: true, x0M: 0, windHorizontalMS: 8, massErrorFrac: 0.05, thrustErrorFrac: 0 },
  },
];

/** Génère la cartographie de gains par défaut (4 points de vol : Pas de tir -> Fin combustion). */
export function buildDefaultGainSchedule(
  vehicleId: 'veh-falcon9-b5' | 'veh-generique-n2',
  baseKp: number,
  baseKd: number,
  baseKi: number,
  notchF0Hz: number,
): GainSchedulePoint[] {
  if (vehicleId === 'veh-falcon9-b5') {
    return [
      { phase: tr('Dégagement tour (TOWER_CLEAR)', 'Tower clearance (TOWER_CLEAR)'), stateflowState: 'TOWER_CLEAR', tS: 2, qDynKpa: 0.1, mach: 0.04, kp: Number((baseKp * 1.15).toFixed(2)), kd: Number((baseKd * 1.1).toFixed(2)), ki: Number((baseKi * 1.2).toFixed(3)), notchF0Hz: Number((notchF0Hz * 0.85).toFixed(2)) },
      { phase: tr('Ascension subsonique (SUBSONIC)', 'Subsonic ascent (SUBSONIC)'), stateflowState: 'SUBSONIC_ASCENT', tS: 22, qDynKpa: 8.5, mach: 0.45, kp: Number((baseKp * 1.05).toFixed(2)), kd: Number((baseKd * 1.02).toFixed(2)), ki: Number(baseKi.toFixed(3)), notchF0Hz: Number((notchF0Hz * 0.94).toFixed(2)) },
      { phase: tr('Max-Q / Transsonique (MAX_Q)', 'Max-Q / Transonic (MAX_Q)'), stateflowState: 'MAX_Q_TRANSONIC', tS: 64, qDynKpa: 30.5, mach: 1.25, kp: Number(baseKp.toFixed(2)), kd: Number(baseKd.toFixed(2)), ki: Number((baseKi * 0.6).toFixed(3)), notchF0Hz: Number(notchF0Hz.toFixed(2)) },
      { phase: tr('Supersonique / MECO (SUPERSONIC)', 'Supersonic / MECO (SUPERSONIC)'), stateflowState: 'SUPERSONIC_ASCENT', tS: 145, qDynKpa: 1.2, mach: 7.2, kp: Number((baseKp * 0.72).toFixed(2)), kd: Number((baseKd * 0.75).toFixed(2)), ki: 0, notchF0Hz: Number((notchF0Hz * 1.18).toFixed(2)) },
    ];
  }
  return [
    { phase: tr('Dégagement tour (TOWER_CLEAR)', 'Tower clearance (TOWER_CLEAR)'), stateflowState: 'TOWER_CLEAR', tS: 2, qDynKpa: 0.1, mach: 0.05, kp: Number((baseKp * 1.22).toFixed(2)), kd: Number((baseKd * 1.12).toFixed(2)), ki: Number((baseKi * 1.2).toFixed(3)), notchF0Hz: Number((notchF0Hz * 0.78).toFixed(2)) },
    { phase: tr('Ascension subsonique (SUBSONIC)', 'Subsonic ascent (SUBSONIC)'), stateflowState: 'SUBSONIC_ASCENT', tS: 18, qDynKpa: 9.0, mach: 0.5, kp: Number((baseKp * 1.08).toFixed(2)), kd: Number((baseKd * 1.04).toFixed(2)), ki: Number(baseKi.toFixed(3)), notchF0Hz: Number((notchF0Hz * 0.92).toFixed(2)) },
    { phase: tr('Max-Q / Transsonique (MAX_Q)', 'Max-Q / Transonic (MAX_Q)'), stateflowState: 'MAX_Q_TRANSONIC', tS: 48, qDynKpa: 26.9, mach: 1.15, kp: Number(baseKp.toFixed(2)), kd: Number(baseKd.toFixed(2)), ki: Number((baseKi * 0.5).toFixed(3)), notchF0Hz: Number(notchF0Hz.toFixed(2)) },
    { phase: tr('Supersonique / Fin (SUPERSONIC)', 'Supersonic / End (SUPERSONIC)'), stateflowState: 'SUPERSONIC_ASCENT', tS: 105, qDynKpa: 2.5, mach: 4.1, kp: Number((baseKp * 0.76).toFixed(2)), kd: Number((baseKd * 0.78).toFixed(2)), ki: 0, notchF0Hz: Number((notchF0Hz * 1.16).toFixed(2)) },
  ];
}

/** Dérive les paramètres flexibles Max-Q cohérents pour le véhicule choisi en 2a et les drapeaux physiques de 2b. */
export function buildVehicleFlexParams(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  flags: PhysicsFlags,
  scenarioOverrides?: { f1Scale?: number; psiImuScale?: number; qDynScale?: number; flightPoint?: { massKg: number; pAmbPa: number; qDynPa: number; vAirMS: number; throttle?: number } },
): FlexibleVehicleParams {
  const isF9 = vehicle.mass.m0Kg > 100_000;
  const flightPoint = scenarioOverrides?.flightPoint ?? (isF9
    ? { massKg: 350_000, pAmbPa: 22_600, qDynPa: 30_500 * (scenarioOverrides?.qDynScale ?? 1), vAirMS: 380, throttle: 0.78 }
    : { massKg: 13_200, pAmbPa: 26_500, qDynPa: 26_900 * (scenarioOverrides?.qDynScale ?? 1), vAirMS: 340, throttle: 0.65 });

  // Paramètres modaux & réservoir dimensionnellement exacts pour Falcon 9 (70 m, 350 t à Max-Q : f1 = 2,15 Hz)
  // φ ~ 1/sqrt(m), ψ = dφ/dx ~ 1/(L * sqrt(m)) afin de préserver μ_k = 1 kg
  const mRatio = Math.sqrt(350_000 / 13_200);
  const lRatio = 70 / 19;
  const vehicleOverrides = isF9
    ? {
        // la masse de liquide suit la masse courante (hypothèse : proportionnelle aux ergols restants ; valeurs de Max-Q à 350 t : 95 t de liquide, 255 t fixes)
        mFixed: flightPoint.massKg - 95_000 * Math.max(0, Math.min(1.6, (flightPoint.massKg - 138_054) / (350_000 - 138_054))),
        freqModesHz: [2.15, 5.8] as readonly [number, number],
        tankRadiusM: 1.85,
        tankFillHeightM: 12.0,
        tankLiquidMassKg: 95_000 * Math.max(0, Math.min(1.6, (flightPoint.massKg - 138_054) / (350_000 - 138_054))),
        tankBottomXM: -6.0,
        // mEngine, lEngine, iEnginePivot : lus dans vehicle.propulsion.gimbal (data/vehicles/falcon9.json, source unique avec le noyau 6-DOF) ; avant le 2026-12-13 : 3 600 kg, 1,3 m, 6 500 kg·m² codés ici
        phiGimbal: [0.012 / mRatio, -0.014 / mRatio] as readonly [number, number],
        psiGimbal: [-0.0022 / (mRatio * lRatio), 0.0045 / (mRatio * lRatio)] as readonly [number, number],
        phiSlosh: [-0.005 / mRatio, 0.006 / mRatio] as readonly [number, number],
        psiImu: [0.002 / (mRatio * lRatio), 0.001 / (mRatio * lRatio)] as readonly [number, number],
        aeroStations: DEFAULT_FLEX_PARAMS.aeroStations.map((st) => ({
          ...st,
          xFromCgM: st.xFromCgM * lRatio,
          phi: [st.phi[0] / mRatio, st.phi[1] / mRatio] as readonly [number, number],
          psi: [st.psi[0] / (mRatio * lRatio), st.psi[1] / (mRatio * lRatio)] as readonly [number, number],
        })),
      }
    : {};

  const base = deriveFlexParamsFromVehicle(vehicle, propTable, flightPoint, vehicleOverrides);
  const f1Scale = scenarioOverrides?.f1Scale ?? 1.0;
  const psiScale = scenarioOverrides?.psiImuScale ?? 1.0;

  // Respect réel des cases cochées en 2b sur le modèle linéarisé !
  const sloshMass = flags.slosh3D ? base.tankLiquidMassKg : 0.0;
  const mFixed = flags.slosh3D ? base.mFixed : base.mFixed + base.tankLiquidMassKg;
  const phiGimbal: readonly [number, number] = flags.flexBending3D ? base.phiGimbal : [0, 0];
  const psiGimbal: readonly [number, number] = flags.flexBending3D ? base.psiGimbal : [0, 0];
  const psiImu: readonly [number, number] =
    flags.flexBending3D && flags.imuModalSlope
      ? [base.psiImu[0] * psiScale, base.psiImu[1] * psiScale]
      : [0, 0];
  const mEngine = flags.tailWagsDog ? base.mEngine : 0.0;
  // drapeau désactivé : ni force ni couple de pivot (avant le 2026-12-13 iEnginePivot subsistait : 12 % du couple de réaction, fiche 55)
  const iEnginePivot = flags.tailWagsDog ? base.iEnginePivot : 0.0;
  const qDynPa = flags.atmosphere ? base.qDynPa : 0.0;

  return {
    ...base,
    mFixed,
    qDynPa,
    tankLiquidMassKg: sloshMass,
    mEngine,
    iEnginePivot,
    freqModesHz: [base.freqModesHz[0] * f1Scale, base.freqModesHz[1] * f1Scale],
    phiGimbal,
    psiGimbal,
    psiImu,
  };
}

export interface AscentScenarioEval {
  readonly scenarioId: string;
  readonly title: string;
  readonly status: 'pass' | 'warn' | 'fail';
  readonly stable: boolean;
  readonly lfgmDb: number;
  readonly hfgmDb: number;
  readonly pmDeg: number;
  readonly dmMs: number;
  readonly maxThetaDeg: number;
  readonly maxBetaDeg: number;
  readonly maxQAlphaKpaDeg: number;
  readonly saturatedGimbal: boolean;
  readonly saturatedCurrent: boolean;
  readonly maxCurrentA: number;
  /** Distance minimale réelle à la tour [m] (renseignée sur le scénario `asc-tower-clearance-wind`). */
  readonly towerClearanceM?: number;
}

/**
 * Simule la montée verticale de z = 0 jusqu'au sommet de la tour sous vent latéral poussant vers la tour
 * et excentrement de poussée, avec le régulateur PID TVC courant : renvoie le dégagement minimal [m].
 */
export function simulateTowerClearanceUnderWind(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  windTowardTowerMS: number,
  kp: number,
  kd: number,
  ki: number,
  betaMaxDeg: number,
): { readonly minClearanceM: number; readonly maxDriftTowardTowerM: number; readonly maxTiltDeg: number } {
  const isF9 = vehicle.mass.m0Kg > 100_000;
  const m = vehicle.mass.m0Kg;
  const iYy = vehicle.inertia.fullBodyKgM2[1];
  const lengthM = vehicle.geometry.lengthM;
  const diamM = vehicle.geometry.diameterM;
  const lGimbal = Math.max(2.0, lengthM - vehicle.geometry.xCgFromNoseM);
  const thrustN = Math.max(m * 11.8, propTable.steadyState.thrustSlSsN);
  const towerHeightM = isF9 ? 65.0 : 22.0;
  const initialGapM = isF9 ? 11.5 : 6.5;
  const betaMaxRad = (Math.max(betaMaxDeg, 2.0) * Math.PI) / 180.0;
  const eccM = isF9 ? 0.08 : 0.05;
  const cpAboveCgM = 0.08 * lengthM;
  const aPlan = lengthM * diamM;

  let z = 0;
  let vz = 0;
  let y = 0; // +y = s'éloigne de la tour, -y = vers la tour
  let vy = 0;
  let theta = 0; // +theta = penche loin de la tour, -theta = penche vers la tour
  let thetaDot = 0;
  let thetaInt = 0;

  let minClear = initialGapM;
  let maxDrift = 0;
  let maxTiltDeg = 0;

  const dt = 0.01;
  for (let step = 0; step < 800 && z < towerHeightM + 2.0; step += 1) {
    // Vent latéral poussant vers la tour (-y)
    const vRelY = -windTowardTowerMS - vy;
    const fWind = 0.5 * 1.225 * 1.15 * aPlan * Math.abs(vRelY) * vRelY;
    const mWind = fWind * cpAboveCgM;
    const mEcc = -thrustN * eccM;

    thetaInt = Math.max(-0.25, Math.min(0.25, thetaInt - theta * dt));
    const betaRaw = -kp * theta - kd * thetaDot + ki * thetaInt;
    const beta = Math.max(-betaMaxRad, Math.min(betaMaxRad, betaRaw));

    const mTvc = thrustN * lGimbal * beta;
    const az = (thrustN * Math.cos(theta) - m * 9.80665) / m;
    const ay = (thrustN * Math.sin(theta) - thrustN * Math.sin(beta) + fWind) / m;
    const alphaTh = (mTvc + mWind + mEcc) / iYy;

    vz += az * dt;
    z += vz * dt;
    vy += ay * dt;
    y += vy * dt;
    thetaDot += alphaTh * dt;
    theta += thetaDot * dt;

    if (z <= towerHeightM) {
      // Partie de la fusée au niveau de la tour (du culot jusqu'à z_cg)
      const leanTowardTower = Math.min(0, lGimbal * Math.sin(theta));
      const clearance = initialGapM + y + leanTowardTower;
      if (clearance < minClear) minClear = clearance;
      if (-y > maxDrift) maxDrift = -y;
      maxTiltDeg = Math.max(maxTiltDeg, Math.abs((theta * 180) / Math.PI));
    }
  }
  return { minClearanceM: Math.max(0, minClear), maxDriftTowardTowerM: maxDrift, maxTiltDeg };
}

export interface AscentEvaluationSummary {
  readonly spectrum: ClosedLoopSpectrum17;
  readonly flexParams: FlexibleVehicleParams;
  readonly results: readonly AscentScenarioEval[];
  readonly passCount: number;
  readonly totalCount: number;
  readonly worstMinMarginRatio: number;
  readonly anySaturatedGimbal: boolean;
  readonly anySaturatedCurrent: boolean;
}

/** Normalise les gains de pilotage vers l'échelle du modèle 17 états du véhicule courant. */
function effectiveLinearGains(vehicle: VehicleSpec, params: AscentRegulatorParams): { kp: number; kd: number } {
  const isF9 = vehicle.mass.m0Kg > 100_000;
  const scaleKp = isF9 ? 5.5 : 1.0;
  const scaleKd = isF9 ? 4.5 : 1.0;

  // Si architecture Réseau de Neurones End-to-End (IIR-MLP 13→16→10→2) : linéarisation analytique exacte au point Max-Q
  if (params.controlArchitecture === 'neural_mlp') {
    const validEndToEnd = params.neuralMlp && params.neuralMlp.inputSize === 13 && params.neuralMlp.outputSize === 2;
    const spec = validEndToEnd
      ? params.neuralMlp!
      : buildSeededAscentMlpSpec({
          kp: params.kp,
          kd: params.kd,
          ki: params.ki ?? 0.08,
          betaMaxDeg: params.betaMaxDeg,
          notchF0Hz: params.notchF0Hz,
          notchZetaNum: params.notchZetaNum,
          notchZetaDen: params.notchZetaDen,
          throttleMin: params.throttleMin,
          qBucketStartPa: params.qBucketStartPa,
          qLimitPa: params.qLimitPa,
        });
    const model = new NeuralMlpModel(spec);
    const trim = new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1.0, 0.25, 0.0, FLIGHT_STATEFLOW_META.MAX_Q_TRANSONIC.neuralCode]);
    const lin = model.linearizePitchLoop(trim, ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, 1e-4, params.notchF0Hz);
    return { kp: Math.max(0.05, lin.kpEq / scaleKp), kd: Math.max(0.05, lin.kdEq / scaleKd) };
  }

  // Si cartographie activée, on lit le point Max-Q de la table (index 2), sinon les gains directs
  const schedMaxQ = params.gainScheduleEnabled && params.gainSchedule && params.gainSchedule.length >= 3
    ? params.gainSchedule[2]!
    : null;
  const rawKp = schedMaxQ ? schedMaxQ.kp : params.kp;
  const rawKd = schedMaxQ ? schedMaxQ.kd : params.kd;
  return { kp: rawKp / scaleKp, kd: rawKd / scaleKd };
}

/** Évalue tous les scénarios Décollage cochés sur le véhicule (2a) et les physiques (2b). */
export function evaluateSelectedAscentScenarios(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  flags: PhysicsFlags,
  params: AscentRegulatorParams,
  selectedIds: readonly string[],
): AscentEvaluationSummary {
  const betaLimitDeg = params.betaMaxDeg || 8.0;
  const emaParams = flags.emaActuator5thOrder
    ? { ...DEFAULT_EMA_PARAMS, betaMaxRad: (betaLimitDeg * Math.PI) / 180 }
    : {
        ...DEFAULT_EMA_PARAMS,
        betaMaxRad: (betaLimitDeg * Math.PI) / 180,
        iMax: 999,
        kS: DEFAULT_EMA_PARAMS.kS * 6,
      };
  const ema = new EmaActuator5thOrder(emaParams);
  const { kp, kd } = effectiveLinearGains(vehicle, params);
  const schedMaxQ =
    params.gainScheduleEnabled && params.gainSchedule && params.gainSchedule.length >= 3
      ? params.gainSchedule[2]!
      : null;
  const notchF0 = schedMaxQ ? schedMaxQ.notchF0Hz : params.notchF0Hz;
  const delayBaseMs = params.calcDelayMs ?? 15;

  const nomFlex = buildVehicleFlexParams(vehicle, propTable, flags);
  const nomRocket = new CoupledFlexibleRocket(nomFlex, { distributedAeroFlex: flags.distributedAeroFlex && flags.flexBending3D });
  const spectrum = evaluateClosedLoopSpectrum17(
    nomRocket,
    ema,
    {
      kp,
      kd,
      notchF0Hz: notchF0,
      notchZetaNum: params.notchZetaNum,
      notchZetaDen: params.notchZetaDen,
    },
    params.useNotch,
    80,
  );

  const chosen = ASCENT_CALIBRATION_SCENARIOS.filter((s) => selectedIds.includes(s.id));
  const list = chosen.length > 0 ? chosen : [ASCENT_CALIBRATION_SCENARIOS[0]!];

  const results: AscentScenarioEval[] = [];
  let worstRatio = Number.POSITIVE_INFINITY;
  let anySatGimbal = false;
  let anySatCurr = false;

  for (const sc of list) {
    const cfg = sc.ascentCfg!;
    const flex = buildVehicleFlexParams(vehicle, propTable, flags, {
      f1Scale: cfg.f1Scale,
      psiImuScale: cfg.psiImuScale,
      qDynScale: cfg.qDynScale,
    });
    const rocket = new CoupledFlexibleRocket(flex, { distributedAeroFlex: flags.distributedAeroFlex && flags.flexBending3D });
    const sp = evaluateClosedLoopSpectrum17(
      rocket,
      ema,
      {
        kp,
        kd,
        notchF0Hz: notchF0,
        notchZetaNum: params.notchZetaNum,
        notchZetaDen: params.notchZetaDen,
      },
      params.useNotch,
      55,
    );

    // Simulation temporelle rafale / échelon couplée (respecte windAndDryden, betaMaxDeg et calcDelayMs)
    const effectiveGust = flags.windAndDryden ? cfg.gustPeakMS : cfg.gustPeakMS * 0.15;
    const gustRes = simulateClosedLoopGust(
      rocket,
      {
        kp,
        kd,
        notchF0Hz: notchF0,
        notchZetaNum: params.notchZetaNum,
        notchZetaDen: params.notchZetaDen,
      },
      {
        emaParams,
        useNotch: params.useNotch,
        windGustMS: effectiveGust,
        gustStartS: 0.35,
        gustDurationS: cfg.gustDurationS,
        tEndS: 4.5,
        dtOutS: 0.01,
        extraDelayS: (delayBaseMs + cfg.extraDelayMs) / 1000,
        initialThetaRad: (cfg.initialThetaDeg * Math.PI) / 180,
      },
    );

    let maxThetaDeg = 0;
    let maxBetaDeg = 0;
    let maxCurrentA = 0;
    for (let i = 0; i < gustRes.thetaDeg.length; i += 1) {
      maxThetaDeg = Math.max(maxThetaDeg, Math.abs(gustRes.thetaDeg[i]!));
      maxBetaDeg = Math.max(maxBetaDeg, Math.abs(gustRes.betaDeg[i]!));
      maxCurrentA = Math.max(maxCurrentA, Math.abs(gustRes.iQA[i]!));
    }
    const maxAlphaDeg = maxThetaDeg + (effectiveGust / Math.max(flex.vAirMS, 50)) * (180 / Math.PI);
    const maxQAlphaKpaDeg = (flex.qDynPa / 1000) * maxAlphaDeg;

    const dmEffMs = Math.max(0, sp.margins.delayMarginMs - (delayBaseMs + cfg.extraDelayMs));
    const satGimbal = maxBetaDeg >= betaLimitDeg * 0.94;
    const satCurr = flags.emaActuator5thOrder && maxCurrentA >= emaParams.iMax * 0.94;
    if (satGimbal) anySatGimbal = true;
    if (satCurr) anySatCurr = true;

    const minRatio = sp.margins.stable
      ? Math.min(sp.margins.lfgmDb / 6, sp.margins.hfgmDb / 6, sp.margins.phaseMarginDeg / 30, dmEffMs / 100)
      : 0;
    worstRatio = Math.min(worstRatio, minRatio);

    let towerClearanceM: number | undefined;
    if (cfg.towerWindMS !== undefined) {
      const effectiveTowerWind = flags.windAndDryden ? cfg.towerWindMS : cfg.towerWindMS * 0.15;
      const padSched =
        params.gainScheduleEnabled && params.gainSchedule && params.gainSchedule.length >= 1
          ? params.gainSchedule[0]!
          : null;
      const padKp = padSched ? padSched.kp : params.kp;
      const padKd = padSched ? padSched.kd : params.kd;
      const padKi = padSched ? padSched.ki : (params.ki ?? 0.08);
      const tc = simulateTowerClearanceUnderWind(
        vehicle,
        propTable,
        effectiveTowerWind,
        padKp,
        padKd,
        padKi,
        betaLimitDeg,
      );
      towerClearanceM = tc.minClearanceM;
      maxThetaDeg = Math.max(maxThetaDeg, tc.maxTiltDeg);
    }

    const towerOk = towerClearanceM === undefined || towerClearanceM >= 3.0;
    const towerCrash = towerClearanceM !== undefined && towerClearanceM < 1.5;
    const compliant = sp.margins.stable && minRatio >= 1.0 && maxThetaDeg < 6.5 && !satGimbal && towerOk;
    const status: 'pass' | 'warn' | 'fail' =
      !sp.margins.stable || maxThetaDeg > 12 || towerCrash ? 'fail' : compliant ? 'pass' : 'warn';

    results.push({
      scenarioId: sc.id,
      title: sc.title,
      status,
      stable: sp.margins.stable,
      lfgmDb: sp.margins.lfgmDb,
      hfgmDb: sp.margins.hfgmDb,
      pmDeg: sp.margins.phaseMarginDeg,
      dmMs: dmEffMs,
      maxThetaDeg,
      maxBetaDeg,
      maxQAlphaKpaDeg,
      saturatedGimbal: satGimbal,
      saturatedCurrent: satCurr,
      maxCurrentA,
      towerClearanceM,
    });
  }

  return {
    spectrum,
    flexParams: nomFlex,
    results,
    passCount: results.filter((r) => r.status === 'pass').length,
    totalCount: results.length,
    worstMinMarginRatio: Number.isFinite(worstRatio) ? worstRatio : 0,
    anySaturatedGimbal: anySatGimbal,
    anySaturatedCurrent: anySatCurr,
  };
}

export interface AscentBatchHeatmapCell {
  readonly kp: number;
  readonly kd: number;
  readonly stable: boolean;
  readonly compliant: boolean;
  readonly minRatio: number;
  readonly lfgmDb: number;
  readonly hfgmDb: number;
  readonly pmDeg: number;
  readonly dmMs: number;
}

export interface AscentCalibrationBatchResult {
  readonly batchNode: ArtifactNode;
  readonly paramNode: ArtifactNode;
  readonly cells: readonly AscentBatchHeatmapCell[];
  readonly kpGrid: readonly number[];
  readonly kdGrid: readonly number[];
  readonly bestKp: number;
  readonly bestKd: number;
}

/** Exécute une calibration batch multi-scénarios sur les scénarios Décollage cochés + génère la cartographie. */
export function runAscentCalibrationBatch(
  vehicle: VehicleSpec,
  vehicleArtifactId: 'veh-falcon9-b5' | 'veh-generique-n2',
  propTable: PropulsionTableSpec,
  flags: PhysicsFlags,
  currentParams: AscentRegulatorParams,
  selectedScenarioIds: readonly string[],
  parentArtifactId: string,
): AscentCalibrationBatchResult {
  const isF9 = vehicleArtifactId === 'veh-falcon9-b5';
  const kpGrid = isF9 ? [3.2, 4.0, 4.5, 5.2] : [1.15, 1.35, 1.45, 1.6];
  const kdGrid = isF9 ? [2.8, 3.6, 4.2] : [0.65, 0.75, 0.85];
  const chosen = ASCENT_CALIBRATION_SCENARIOS.filter((s) => selectedScenarioIds.includes(s.id));
  const activeScenarios = chosen.length > 0 ? chosen : [ASCENT_CALIBRATION_SCENARIOS[0]!];

  const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
  const cells: AscentBatchHeatmapCell[] = [];
  let bestCell: AscentBatchHeatmapCell | null = null;

  for (const kp of kpGrid) {
    for (const kd of kdGrid) {
      const trialParams: AscentRegulatorParams = {
        ...currentParams,
        kp,
        kd,
        gainScheduleEnabled: false,
      };
      const lin = effectiveLinearGains(vehicle, trialParams);
      let minRatio = Number.POSITIVE_INFINITY;
      let worstLfgm = Number.POSITIVE_INFINITY;
      let worstHfgm = Number.POSITIVE_INFINITY;
      let worstPm = Number.POSITIVE_INFINITY;
      let worstDm = Number.POSITIVE_INFINITY;
      let allStable = true;

      for (const sc of activeScenarios) {
        const cfg = sc.ascentCfg!;
        const flex = buildVehicleFlexParams(vehicle, propTable, flags, {
          f1Scale: cfg.f1Scale,
          psiImuScale: cfg.psiImuScale,
          qDynScale: cfg.qDynScale,
        });
        const rocket = new CoupledFlexibleRocket(flex, { distributedAeroFlex: flags.distributedAeroFlex && flags.flexBending3D });
        const sp = evaluateClosedLoopSpectrum17(
          rocket,
          ema,
          {
            kp: lin.kp,
            kd: lin.kd,
            notchF0Hz: currentParams.notchF0Hz,
            notchZetaNum: currentParams.notchZetaNum,
            notchZetaDen: currentParams.notchZetaDen,
          },
          currentParams.useNotch,
          45,
        );
        const dmEff = Math.max(0, sp.margins.delayMarginMs - ((currentParams.calcDelayMs ?? 15) + cfg.extraDelayMs));
        if (!sp.margins.stable) {
          allStable = false;
          minRatio = 0;
        } else {
          const r = Math.min(sp.margins.lfgmDb / 6, sp.margins.hfgmDb / 6, sp.margins.phaseMarginDeg / 30, dmEff / 100);
          minRatio = Math.min(minRatio, r);
          worstLfgm = Math.min(worstLfgm, sp.margins.lfgmDb);
          worstHfgm = Math.min(worstHfgm, sp.margins.hfgmDb);
          worstPm = Math.min(worstPm, sp.margins.phaseMarginDeg);
          worstDm = Math.min(worstDm, dmEff);
        }
      }

      const cell: AscentBatchHeatmapCell = {
        kp,
        kd,
        stable: allStable,
        compliant: allStable && minRatio >= 1.0,
        minRatio: Number.isFinite(minRatio) ? minRatio : 0,
        lfgmDb: Number.isFinite(worstLfgm) ? worstLfgm : 0,
        hfgmDb: Number.isFinite(worstHfgm) ? worstHfgm : 0,
        pmDeg: Number.isFinite(worstPm) ? worstPm : 0,
        dmMs: Number.isFinite(worstDm) ? worstDm : 0,
      };
      cells.push(cell);
      if (!bestCell || cell.minRatio > bestCell.minRatio) {
        bestCell = cell;
      }
    }
  }

  const bestKp = bestCell?.kp ?? currentParams.kp;
  const bestKd = bestCell?.kd ?? currentParams.kd;
  const ki = currentParams.ki ?? 0.08;
  const schedule = buildDefaultGainSchedule(vehicleArtifactId, bestKp, bestKd, ki, currentParams.notchF0Hz);

  const nowTag = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
  const batchId = `batch-asc-${nowTag}`;
  const paramId = `param-asc-${nowTag}`;
  const createdAtIso = new Date().toISOString();

  const batchNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: batchId,
    kind: 'batch_campaign',
    label: tr(`Batch Décollage (${activeScenarios.length} scénarios · ${cells.length} couples kp×kd)`, `Liftoff batch (${activeScenarios.length} scenarios · ${cells.length} kp×kd pairs)`),
    status: bestCell?.compliant ? 'pass' : bestCell?.stable ? 'warn' : 'fail',
    parentIds: [parentArtifactId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Calibration multi-scénarios (${activeScenarios.map((s) => s.id).join(', ')}) avec D1=${flags.distributedAeroFlex}, Flex=${flags.flexBending3D}, Slosh=${flags.slosh3D}`, `Multi-scenario calibration (${activeScenarios.map((s) => s.id).join(', ')}) with D1=${flags.distributedAeroFlex}, Flex=${flags.flexBending3D}, Slosh=${flags.slosh3D}`),
    },
    metrics: {
      scenarios: activeScenarios.length,
      gridPoints: cells.length,
      compliantPoints: cells.filter((c) => c.compliant).length,
      bestKp,
      bestKd,
      worstLfgmDb: Number((bestCell?.lfgmDb ?? 0).toFixed(2)),
      worstHfgmDb: Number((bestCell?.hfgmDb ?? 0).toFixed(2)),
      worstPmDeg: Number((bestCell?.pmDeg ?? 0).toFixed(1)),
      worstDmMs: Number((bestCell?.dmMs ?? 0).toFixed(0)),
    },
  };

  const paramNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: paramId,
    kind: 'param_set',
    label: tr(`Décollage calibré (${isF9 ? 'Falcon 9' : 'Micro-N2'} · kp=${bestKp}, kd=${bestKd}, Carto)`, `Calibrated liftoff (${isF9 ? 'Falcon 9' : 'Micro-N2'} · kp=${bestKp}, kd=${bestKd}, Map)`),
    status: batchNode.status,
    parentIds: [batchId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Cartographie & gains synthétisés sur ${activeScenarios.length} scénario(s) coché(s) depuis ${batchId}`, `Map & gains synthesized over ${activeScenarios.length} ticked scenario(s) from ${batchId}`),
    },
    metrics: {
      kp: bestKp,
      kd: bestKd,
      ki,
      notchF0Hz: currentParams.notchF0Hz,
      schedulePoints: schedule.length,
    },
    params: {
      ...currentParams,
      kp: bestKp,
      kd: bestKd,
      ki,
      controlArchitecture: 'pid_scheduled_notch',
      gainScheduleEnabled: true,
      stateflowEnabled: true,
      gainSchedule: schedule,
      distributedAeroFlex: flags.distributedAeroFlex,
    },
  };

  return { batchNode, paramNode, cells, kpGrid, kdGrid, bestKp, bestKd };
}

export interface LandingScenarioEval {
  readonly scenarioId: string;
  readonly title: string;
  readonly outcome: string;
  readonly status: 'pass' | 'fail';
  readonly xContactM: number;
  readonly vContactMS: number;
  readonly maxTiltDeg: number;
  readonly maxGimbalDeg: number;
  readonly propellantUsedKg: number;
  readonly saturatedGimbal: boolean;
}

/** Évalue tous les scénarios Retour sur Terre cochés en respectant les drapeaux 2b (`ReturnPhysicsFlags`). */
export function evaluateSelectedLandingScenarios(
  retSpec: FirstStageReturnSpec,
  returnFlags: ReturnPhysicsFlags,
  params: LandingRegulatorParams,
  selectedIds: readonly string[],
): readonly LandingScenarioEval[] {
  const chosen = LANDING_CALIBRATION_SCENARIOS.filter((s) => selectedIds.includes(s.id));
  const list = chosen.length > 0 ? chosen : [LANDING_CALIBRATION_SCENARIOS[0]!];
  const law = createLandingGuidanceFromParams(params);
  const gLim = retSpec.gimbalMaxDeg || 10;

  return list.map((sc) => {
    const cfg = sc.landingCfg!;
    const res = cfg.fullReturn
      ? simulateFullReturn(retSpec, law, {
          windHorizontalMS: cfg.windHorizontalMS,
          massErrorFrac: cfg.massErrorFrac,
          thrustErrorFrac: cfg.thrustErrorFrac,
          dtS: 0.04,
          enableRetroScreening: returnFlags.enableRetroScreening,
          enableGridFinTransonicLoss: returnFlags.enableGridFinTransonicLoss,
          enableMassEstimator: returnFlags.enableMassEstimator,
        })
      : simulateLandingBurn(retSpec, law, {
          x0M: cfg.x0M,
          windHorizontalMS: cfg.windHorizontalMS,
          massErrorFrac: cfg.massErrorFrac,
          thrustErrorFrac: cfg.thrustErrorFrac,
          enableMassEstimator: returnFlags.enableMassEstimator,
        });

    return {
      scenarioId: sc.id,
      title: sc.title,
      outcome: res.outcome,
      status: res.outcome === 'pose' ? 'pass' : 'fail',
      xContactM: res.xContactM,
      vContactMS: res.vContactMS,
      maxTiltDeg: res.maxTiltDeg,
      maxGimbalDeg: res.maxGimbalDeg,
      propellantUsedKg: res.propellantUsedKg,
      saturatedGimbal: res.maxGimbalDeg >= gLim * 0.94,
    };
  });
}

export interface LandingCalibrationBatchResult {
  readonly batchNode: ArtifactNode;
  readonly paramNode: ArtifactNode;
  readonly byLaw: readonly {
    readonly law: LandingRegulatorParams['guidanceLaw'];
    readonly passCount: number;
    readonly totalCount: number;
    readonly meanPropKg: number;
    readonly worstXErrM: number;
    readonly results: readonly LandingScenarioEval[];
  }[];
  readonly bestLaw: LandingRegulatorParams['guidanceLaw'];
}

/** Calibre & compare les 3 lois de guidage retour sur les scénarios cochés (en respectant les drapeaux 2b). */
export function runLandingCalibrationBatch(
  retSpec: FirstStageReturnSpec,
  returnFlags: ReturnPhysicsFlags,
  currentParams: LandingRegulatorParams,
  selectedScenarioIds: readonly string[],
  parentArtifactId: string,
): LandingCalibrationBatchResult {
  const laws: readonly LandingRegulatorParams['guidanceLaw'][] = [
    'hoverslam-1d-vertical',
    'closed-form-spring',
    'convex-free-tf',
    'neural-mlp',
  ];

  const byLaw = laws.map((law) => {
    const results = evaluateSelectedLandingScenarios(
      retSpec,
      returnFlags,
      { ...currentParams, guidanceLaw: law },
      selectedScenarioIds,
    );
    const passCount = results.filter((r) => r.status === 'pass').length;
    const meanPropKg = results.reduce((acc, r) => acc + r.propellantUsedKg, 0) / Math.max(results.length, 1);
    const worstXErrM = Math.max(...results.map((r) => Math.abs(r.xContactM)));
    return { law, passCount, totalCount: results.length, meanPropKg, worstXErrM, results };
  });

  const sorted = [...byLaw].sort((a, b) => {
    if (b.passCount !== a.passCount) return b.passCount - a.passCount;
    return a.worstXErrM - b.worstXErrM;
  });
  const winner = sorted[0]!;

  const nowTag = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
  const batchId = `batch-ret-${nowTag}`;
  const paramId = `param-ret-${nowTag}`;
  const createdAtIso = new Date().toISOString();

  const batchNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: batchId,
    kind: 'batch_campaign',
    label: tr(`Batch Retour F9 (${winner.totalCount} scénarios × 3 lois · gagnant ${winner.law})`, `F9 return batch (${winner.totalCount} scenarios × 3 laws · winner ${winner.law})`),
    status: winner.passCount === winner.totalCount ? 'pass' : winner.passCount > 0 ? 'warn' : 'fail',
    parentIds: [parentArtifactId],
    vehicleId: 'veh-falcon9-b5',
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Scénarios (${selectedScenarioIds.join(', ')}) · Rétro=${returnFlags.enableRetroScreening}, GridFin=${returnFlags.enableGridFinTransonicLoss}, EstMasse=${returnFlags.enableMassEstimator}`, `Scenarios (${selectedScenarioIds.join(', ')}) · Retro=${returnFlags.enableRetroScreening}, GridFin=${returnFlags.enableGridFinTransonicLoss}, MassEst=${returnFlags.enableMassEstimator}`),
    },
    metrics: {
      scenarios: winner.totalCount,
      bestLaw: winner.law,
      bestScore: `${winner.passCount}/${winner.totalCount}`,
      worstXErrM: Number(winner.worstXErrM.toFixed(2)),
      meanPropKg: Number(winner.meanPropKg.toFixed(0)),
    },
  };

  const paramNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: paramId,
    kind: 'param_set',
    label: tr(`Retour calibré (${winner.law} · ${winner.passCount}/${winner.totalCount} posés)`, `Calibrated return (${winner.law} · ${winner.passCount}/${winner.totalCount} landed)`),
    status: batchNode.status,
    parentIds: [batchId],
    vehicleId: 'veh-falcon9-b5',
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Sélectionné sur ${winner.totalCount} scénario(s) retour coché(s) depuis ${batchId}`, `Selected from ${winner.totalCount} ticked return scenario(s) from ${batchId}`),
    },
    metrics: {
      guidanceLaw: winner.law,
      passRate: `${winner.passCount}/${winner.totalCount}`,
      worstXErrM: Number(winner.worstXErrM.toFixed(2)),
    },
    params: {
      ...currentParams,
      guidanceLaw: winner.law,
    },
  };

  return { batchNode, paramNode, byLaw, bestLaw: winner.law };
}

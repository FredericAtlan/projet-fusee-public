/**
 * Parcours pédagogique du banc de réglage (fiche 91) : huit expériences, chacune avec son réglage, ce qu'elle montre et un critère
 * vérifiable (`attendu`) : un test lance les huit et échoue si une expérience ne montre plus ce que son texte annonce.
 */
import { tr } from '@projetfusee/specs';
import { defaultGains, defaultLanding, runAscentBench, runReturnBench, type BenchAscentResult, type BenchGains, type BenchLandingParams, type BenchOptions, type BenchReturnResult, type BenchVehicleData, type BenchVehicleId } from './tuning_bench.js';

export interface BenchExperience {
  readonly titre: string;
  readonly veh: BenchVehicleId;
  readonly lancer: 'decollage' | 'retour';
  readonly pourquoi: string;
  readonly regarder: string;
  readonly gains?: Partial<BenchGains>;
  readonly land?: Partial<BenchLandingParams>;
  readonly sensor?: { gyroNoiseRadS: number; attNoiseRad: number; delayMs: number };
  readonly panne?: boolean;
  readonly servoHz?: number;
  readonly guidageSol?: boolean;
  /** Vérifie que le résultat montre bien ce que l'expérience annonce ; `base` donne le décollage par défaut de l'appareil. */
  readonly attendu: (r: { asc?: BenchAscentResult; ret?: BenchReturnResult }, base: BenchAscentResult) => boolean;
}

export const EXPERIENCES: readonly BenchExperience[] = [
  { titre: tr('1. Un décollage réglé', '1. A tuned liftoff'), veh: 'micro', lancer: 'decollage', pourquoi: tr("Le régulateur PD+I garde l'axe de la fusée aligné sur la direction du vol ; le coupe-bande retire du braquage la fréquence de flexion de la structure.", "The PD+I controller keeps the rocket's axis aligned with the flight direction; the notch filter removes the structure's bending frequency from the gimbal command."), regarder: tr("Incidence maximale sous 4°, braquage de moins d'un degré, six points de vol conformes dans le tableau des marges.", 'Maximum angle of attack under 4°, gimbal deflection under one degree, six compliant flight points in the margins table.'), attendu: (r) => r.asc!.ok && r.asc!.kpis.maxAlphaDeg < 4 && r.asc!.kpis.maxBetaDeg < 1 && (r.asc!.margins ?? []).every((m) => m.compliant) },
  { titre: tr("2. Casser le réglage : plus d'amortissement", '2. Breaking the tuning: no more damping'), veh: 'micro', lancer: 'decollage', gains: { kd: 0.1 }, pourquoi: tr("Le gain kd amortit la rotation. Presque nul, la fusée oscille de plus en plus fort : le moindre écart devient un basculement.", 'The kd gain damps the rotation. Near zero, the rocket oscillates harder and harder: the slightest error turns into a tumble.'), regarder: tr("Incidence à plusieurs dizaines de degrés (la fusée bascule), altitude très basse, marges hors critères.", 'Angle of attack of several tens of degrees (the rocket tumbles), very low altitude, margins out of criteria.'), attendu: (r) => !r.asc!.ok && r.asc!.kpis.maxAlphaDeg > 90 },
  { titre: tr('3. Un réglage qui vole mais qui est fragile', '3. A tuning that flies but is fragile'), veh: 'micro', lancer: 'decollage', gains: { kp: 3, kd: 2 }, pourquoi: tr("Des gains trop élevés tiennent en simulation parfaite mais n'ont plus de marge : un retard ou un mode de flexion les déstabiliserait.", 'Gains that are too high hold in a perfect simulation but have no margin left: a delay or a bending mode would destabilize them.'), regarder: tr("Le vol est conforme mais les marges aux points de vol sont hors critères : c'est pour cela qu'on regarde les marges et pas seulement le vol.", 'The flight is compliant but the margins at the flight points are out of criteria: that is why we look at the margins and not only at the flight.'), attendu: (r) => r.asc!.kpis.maxAlphaDeg < 20 && r.asc!.kpis.altKm > 15 && !r.asc!.ok && (r.asc!.margins ?? []).some((m) => !m.compliant) },
  { titre: tr('4. Le vent à la montée (12 m/s)', '4. Wind during ascent (12 m/s)'), veh: 'micro', lancer: 'decollage', gains: { windMS: 12 }, pourquoi: tr("Le régulateur guide sur la vitesse par rapport à l'air : le vent ne crée pas d'incidence permanente. Avec la vitesse sol, la limite était de 4,7 m/s (fiche 86).", 'The controller guides on airspeed: the wind does not create a permanent angle of attack. With ground speed, the limit was 4.7 m/s (sheet 86).'), regarder: tr("Incidence maximale d'environ 14° (limite 20°). Essayez 20 m/s : la fusée bascule.", 'Maximum angle of attack of about 14° (limit 20°). Try 20 m/s: the rocket tumbles.'), attendu: (r) => r.asc!.ok && r.asc!.kpis.maxAlphaDeg > 8 && r.asc!.kpis.maxAlphaDeg < 20 },
  { titre: tr("5. Le même vent avec l'ancien guidage sur la vitesse sol", '5. The same wind with the old ground-speed guidance'), veh: 'micro', lancer: 'decollage', gains: { windMS: 8 }, guidageSol: true, pourquoi: tr("Guider sur la vitesse par rapport au sol laisse le vent créer une incidence que le régulateur prend pour la trajectoire : elle grandit jusqu'au basculement (limite 4,7 m/s).", 'Guiding on ground speed lets the wind create an angle of attack that the controller mistakes for the trajectory: it grows until the vehicle tumbles (limit 4.7 m/s).'), regarder: tr("Avec 8 m/s de vent la fusée bascule (incidence de plus de 90°) ; cochez ou décochez « guidage sur la vitesse sol » pour comparer avec l'expérience 4.", 'With 8 m/s of wind the rocket tumbles (angle of attack above 90°); check or uncheck “ground-speed guidance” to compare with experiment 4.'), attendu: (r) => !r.asc!.ok && r.asc!.kpis.maxAlphaDeg > 90 },
  { titre: tr('6. Capteur retardé de 100 ms', '6. Sensor delayed by 100 ms'), veh: 'falcon9', lancer: 'decollage', sensor: { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 100 }, pourquoi: tr("Un retard dans la mesure ajoute du déphasage à la boucle, comme un actionneur trop lent : la marge de phase fond du rapport retard / marge de retard.", 'A measurement delay adds phase lag to the loop, like a sluggish actuator: the phase margin shrinks by the ratio of delay to delay margin.'), regarder: tr("Le vol simulé tient (incidence sous 1°, braquage de moins d'un demi-degré) mais les marges aux points de vol sortent des critères : la simulation ne voit pas le danger, les marges oui.", 'The simulated flight holds (angle of attack under 1°, gimbal deflection under half a degree) but the margins at the flight points fall out of criteria: the simulation does not see the danger, the margins do.'), attendu: (r, base) => !r.asc!.ok && r.asc!.kpis.maxAlphaDeg < 20 && r.asc!.kpis.altKm > 15 && r.asc!.kpis.maxBetaDeg > base.kpis.maxBetaDeg && (r.asc!.margins ?? []).some((m) => !m.compliant) },
  { titre: tr("7. Panne d'un moteur sur neuf (Falcon 9)", '7. One engine out of nine fails (Falcon 9)'), veh: 'falcon9', lancer: 'decollage', panne: true, pourquoi: tr("À 60 s un moteur s'éteint : la poussée et le débit passent à 8/9 de leur valeur, la fusée monte moins vite et brûle plus longtemps.", 'At 60 s one engine shuts down: thrust and mass flow drop to 8/9 of their value, the rocket climbs more slowly and burns longer.'), regarder: tr("Altitude à 100 s plus basse d'environ 1,1 km ; le pilotage reste conforme.", 'Altitude at 100 s lower by about 1.1 km; the attitude control stays compliant.'), attendu: (r, base) => r.asc!.ok && base.kpis.altKm - r.asc!.kpis.altKm > 0.5 && base.kpis.altKm - r.asc!.kpis.altKm < 2 },
  { titre: tr('8. Le retour propulsif', '8. The propulsive return'), veh: 'micro', lancer: 'retour', pourquoi: tr("Le moteur ne peut pas descendre sous 30 % de sa poussée : il est trop puissant pour stationner. On le rallume au dernier moment (hoverslam) pour arriver à vitesse presque nulle.", 'The engine cannot throttle below 30% of its thrust: it is too powerful to hover. It is relit at the last moment (hoverslam) to arrive at nearly zero speed.'), regarder: tr("Animation : retombée moteur éteint, allumage vers 550 m, pose à moins de 2 m/s.", 'Animation: engine-off fall, ignition around 550 m, touchdown below 2 m/s.'), attendu: (r) => r.ret!.ok && Math.abs(r.ret!.result.vContactMS) < 2 && (r.ret!.result.ignitionAltM ?? 0) > 300 },
  { titre: tr('9. Le vent pendant le retour', '9. Wind during the return'), veh: 'micro', lancer: 'retour', land: { windHorizontalMS: 4 }, pourquoi: tr("Pendant 80 s de chute le vent décale la fusée de centaines de mètres ; 7 s de freinage ne suffisent pas à rattraper.", 'During 80 s of fall the wind shifts the rocket by hundreds of metres; 7 s of braking is not enough to make up for it.'), regarder: tr("La fusée se pose hors de la cible avec une vitesse latérale élevée : c'est la limite connue (vent ±2 m/s, fiche 90).", 'The rocket lands off target with a high lateral speed: this is the known limit (wind ±2 m/s, sheet 90).'), attendu: (r) => !r.ret!.ok && r.ret!.result.outcome !== 'pose' },
];

export interface ExperienceSetup { gains: BenchGains; land: BenchLandingParams; options: BenchOptions }

export function experienceSetup(e: BenchExperience): ExperienceSetup {
  return {
    gains: { ...defaultGains(e.veh), ...(e.gains ?? {}) },
    land: { ...defaultLanding(e.veh), ...(e.land ?? {}) },
    options: { sensor: e.sensor ?? null, engineFailure: e.panne ? { tS: 60, thrustFraction: 8 / 9 } : null, servoBandwidthHz: e.servoHz ?? null, groundGuidance: e.guidageSol ?? false },
  };
}

export function runExperience(e: BenchExperience, data: Record<BenchVehicleId, BenchVehicleData>): { asc?: BenchAscentResult; ret?: BenchReturnResult } {
  const s = experienceSetup(e);
  return e.lancer === 'decollage' ? { asc: runAscentBench(data[e.veh], s.gains, 100, s.options) } : { ret: runReturnBench(data[e.veh], s.land) };
}

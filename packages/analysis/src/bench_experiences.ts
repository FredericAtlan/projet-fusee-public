/**
 * Parcours pédagogique du banc de réglage (fiche 91) : huit expériences, chacune avec son réglage, ce qu'elle montre et un critère
 * vérifiable (`attendu`) : un test lance les huit et échoue si une expérience ne montre plus ce que son texte annonce.
 */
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
  { titre: '1. Un décollage réglé', veh: 'micro', lancer: 'decollage', pourquoi: "Le régulateur PD+I garde l'axe de la fusée aligné sur la direction du vol ; le coupe-bande retire du braquage la fréquence de flexion de la structure.", regarder: "Incidence maximale sous 4°, braquage de moins d'un degré, six points de vol conformes dans le tableau des marges.", attendu: (r) => r.asc!.ok && r.asc!.kpis.maxAlphaDeg < 4 && r.asc!.kpis.maxBetaDeg < 1 && (r.asc!.margins ?? []).every((m) => m.compliant) },
  { titre: "2. Casser le réglage : plus d'amortissement", veh: 'micro', lancer: 'decollage', gains: { kd: 0.1 }, pourquoi: "Le gain kd amortit la rotation. Presque nul, la fusée oscille de plus en plus fort : le moindre écart devient un basculement.", regarder: "Incidence à plusieurs dizaines de degrés (la fusée bascule), altitude très basse, marges hors critères.", attendu: (r) => !r.asc!.ok && r.asc!.kpis.maxAlphaDeg > 90 },
  { titre: '3. Un réglage qui vole mais qui est fragile', veh: 'micro', lancer: 'decollage', gains: { kp: 3, kd: 2 }, pourquoi: "Des gains trop élevés tiennent en simulation parfaite mais n'ont plus de marge : un retard ou un mode de flexion les déstabiliserait.", regarder: "Le vol est conforme mais les marges aux points de vol sont hors critères : c'est pour cela qu'on regarde les marges et pas seulement le vol.", attendu: (r) => r.asc!.kpis.maxAlphaDeg < 20 && r.asc!.kpis.altKm > 15 && !r.asc!.ok && (r.asc!.margins ?? []).some((m) => !m.compliant) },
  { titre: '4. Le vent à la montée (12 m/s)', veh: 'micro', lancer: 'decollage', gains: { windMS: 12 }, pourquoi: "Le régulateur guide sur la vitesse par rapport à l'air : le vent ne crée pas d'incidence permanente. Avec la vitesse sol, la limite était de 4,7 m/s (fiche 86).", regarder: "Incidence maximale d'environ 14° (limite 20°). Essayez 20 m/s : la fusée bascule.", attendu: (r) => r.asc!.ok && r.asc!.kpis.maxAlphaDeg > 8 && r.asc!.kpis.maxAlphaDeg < 20 },
  { titre: "5. Le même vent avec l'ancien guidage sur la vitesse sol", veh: 'micro', lancer: 'decollage', gains: { windMS: 8 }, guidageSol: true, pourquoi: "Guider sur la vitesse par rapport au sol laisse le vent créer une incidence que le régulateur prend pour la trajectoire : elle grandit jusqu'au basculement (limite 4,7 m/s).", regarder: "Avec 8 m/s de vent la fusée bascule (incidence de plus de 90°) ; cochez ou décochez « guidage sur la vitesse sol » pour comparer avec l'expérience 4.", attendu: (r) => !r.asc!.ok && r.asc!.kpis.maxAlphaDeg > 90 },
  { titre: '6. Capteur retardé de 100 ms', veh: 'falcon9', lancer: 'decollage', sensor: { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 100 }, pourquoi: "Un retard dans la mesure ajoute du déphasage à la boucle, comme un actionneur trop lent : la marge de phase fond du rapport retard / marge de retard.", regarder: "Le vol simulé tient (incidence sous 1°, braquage de moins d'un demi-degré) mais les marges aux points de vol sortent des critères : la simulation ne voit pas le danger, les marges oui.", attendu: (r, base) => !r.asc!.ok && r.asc!.kpis.maxAlphaDeg < 20 && r.asc!.kpis.altKm > 15 && r.asc!.kpis.maxBetaDeg > base.kpis.maxBetaDeg && (r.asc!.margins ?? []).some((m) => !m.compliant) },
  { titre: "7. Panne d'un moteur sur neuf (Falcon 9)", veh: 'falcon9', lancer: 'decollage', panne: true, pourquoi: "À 60 s un moteur s'éteint : la poussée et le débit passent à 8/9 de leur valeur, la fusée monte moins vite et brûle plus longtemps.", regarder: "Altitude à 100 s plus basse d'environ 1,1 km ; le pilotage reste conforme.", attendu: (r, base) => r.asc!.ok && base.kpis.altKm - r.asc!.kpis.altKm > 0.5 && base.kpis.altKm - r.asc!.kpis.altKm < 2 },
  { titre: '8. Le retour propulsif', veh: 'micro', lancer: 'retour', pourquoi: "Le moteur ne peut pas descendre sous 30 % de sa poussée : il est trop puissant pour stationner. On le rallume au dernier moment (hoverslam) pour arriver à vitesse presque nulle.", regarder: "Animation : retombée moteur éteint, allumage vers 550 m, pose à moins de 2 m/s.", attendu: (r) => r.ret!.ok && Math.abs(r.ret!.result.vContactMS) < 2 && (r.ret!.result.ignitionAltM ?? 0) > 300 },
  { titre: '9. Le vent pendant le retour', veh: 'micro', lancer: 'retour', land: { windHorizontalMS: 4 }, pourquoi: "Pendant 80 s de chute le vent décale la fusée de centaines de mètres ; 7 s de freinage ne suffisent pas à rattraper.", regarder: "La fusée se pose hors de la cible avec une vitesse latérale élevée : c'est la limite connue (vent ±2 m/s, fiche 90).", attendu: (r) => !r.ret!.ok && r.ret!.result.outcome !== 'pose' },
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

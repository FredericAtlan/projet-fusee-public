/**
 * Défis pédagogiques du banc (fiche 94) : chaque défi fixe une condition dure ; l'utilisateur règle les gains ou la loi d'atterrissage jusqu'à ce que le défi soit réussi.
 * Les défis « résolubles » ont une solution connue testée ; les défis « ouverts » n'ont aucune solution connue (limites mesurées des fiches 90 et 94).
 */
import { defaultGains, defaultLanding, runAscentBench, runAscentRobustness, runReturnBench, type BenchGains, type BenchLandingParams, type BenchVehicleData, type BenchVehicleId } from './tuning_bench.js';

export interface BenchChallenge {
  readonly id: string;
  readonly titre: string;
  readonly veh: BenchVehicleId;
  readonly kind: 'decollage' | 'retour';
  readonly enonce: string;
  readonly indice: string;
  readonly ouvert: boolean;
  readonly solution?: { readonly gains?: Partial<BenchGains>; readonly land?: Partial<BenchLandingParams> };
  readonly check: (d: BenchVehicleData, g: BenchGains, l: BenchLandingParams) => { ok: boolean; detail: string };
}

const SENSOR60 = { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 60 };

export const CHALLENGES: readonly BenchChallenge[] = [
  { id: 'f9-traînée', titre: 'Falcon 9 : se poser avec 5 % de traînée en moins', veh: 'falcon9', kind: 'retour', ouvert: false, enonce: "Le coefficient de traînée est surestimé de 5 % : le réglage par défaut bascule (vitesse latérale 2,0 m/s pour 1,5). Réglez la loi d'atterrissage pour que le retour soit posé.", indice: "La porte terminale (hauteur sous laquelle le guidage latéral devient serré) est plus utile qu'une grande inclinaison.", solution: { land: { gateAltM: 50 } }, check: (d, _g, l) => { const r = runReturnBench(d, l, { dragErrorFrac: -0.05 }); return { ok: r.ok, detail: `${r.result.outcome}, vitesse latérale ${r.result.vxContactMS.toFixed(2)} m/s` }; } },
  { id: 'f9-capteur', titre: 'Falcon 9 : décoller avec un capteur retardé de 60 ms', veh: 'falcon9', kind: 'decollage', ouvert: false, enonce: "La mesure d'attitude arrive 60 ms trop tard : le réglage par défaut perd des marges (4 points de vol sur 6 hors critères). Trouvez des gains qui gardent le décollage conforme.", indice: 'Un retard de mesure consomme de la phase : il faut moins de gain, pas plus.', solution: { gains: { kp: 2.5, kd: 2.5 } }, check: (d, g) => { const r = runAscentBench(d, g, 100, { sensor: SENSOR60 }); return { ok: r.ok, detail: `${r.margins?.filter((m) => m.compliant).length ?? 0}/${r.margins?.length ?? 0} points conformes, incidence ${r.kpis.maxAlphaDeg.toFixed(1)}°` }; } },
  { id: 'f9-f1', titre: 'Falcon 9 : décoller avec une première fréquence de flexion 20 % trop haute', veh: 'falcon9', kind: 'decollage', ouvert: false, enonce: "La structure est plus raide que prévu (f₁ × 1,2) : le coupe-bande par défaut ne la voit plus et la boucle devient instable. Déplacez et élargissez le coupe-bande.", indice: 'Le coupe-bande doit être au-dessus de la nouvelle fréquence, et assez large.', solution: { gains: { notchF0Hz: 2.75, notchZetaDen: 1.5 } }, check: (d, g) => { const r = runAscentBench(d, g, 100, { flexScale: { f1: 1.2 } }); return { ok: r.ok, detail: `${r.margins?.filter((m) => m.compliant).length ?? 0}/${r.margins?.length ?? 0} points conformes` }; } },
  { id: 'micro-robuste', titre: 'Micro-lanceur : un réglage qui encaisse 9 cas de robustesse sur 13', veh: 'micro', kind: 'decollage', ouvert: true, enonce: "Le test de robustesse rejoue le réglage avec des écarts de gains, de coupe-bande, de capteur et de servo. Le défaut en réussit 6 sur 13 (marges comprises). Atteignez 9 sur 13.", indice: "Aucune solution connue : les écarts de capteur (60 ms) et de servo (3 à 5 Hz) font tomber les marges du micro-lanceur pour tous les réglages essayés.", check: (d, g) => { const r = runAscentRobustness(d, g); return { ok: r.nOk >= 9, detail: `${r.nOk}/${r.n} cas conformes` }; } },
  { id: 'micro-vent-retour', titre: 'Micro-lanceur : se poser avec 4 m/s de vent', veh: 'micro', kind: 'retour', ouvert: true, enonce: "Posez le micro-lanceur avec 4 m/s de vent horizontal pendant le retour.", indice: "Aucune solution connue (fiche 90) : 80 s de chute décalent le point d'arrivée de centaines de mètres, que 7 s de freinage ne rattrapent pas. 144 combinaisons de lois et 36 réglages d'ailettes ont échoué.", check: (d, _g, l) => { const r = runReturnBench(d, { ...l, windHorizontalMS: 4 }); return { ok: r.ok, detail: `${r.result.outcome}, ${r.result.vxContactMS.toFixed(1)} m/s latéral` }; } },
  { id: 'micro-vent-montee', titre: 'Micro-lanceur : décoller conforme avec 18 m/s de vent', veh: 'micro', kind: 'decollage', ouvert: true, enonce: "Avec 18 m/s de vent le braquage atteint sa butée de 6° (incidence correcte, 14,9°) : le décollage est hors critères. Trouvez des gains qui le gardent conforme.", indice: "Aucune solution connue sur la grille testée (kp 1 à 2, kd 0,5 à 1) : le braquage reste en butée ou les marges tombent.", check: (d, g) => { const r = runAscentBench(d, { ...g, windMS: 18 }); return { ok: r.ok, detail: `incidence ${r.kpis.maxAlphaDeg.toFixed(1)}°, braquage ${r.kpis.maxBetaDeg.toFixed(2)}°` }; } },
];

export function defaultsFor(id: BenchVehicleId): { gains: BenchGains; land: BenchLandingParams } {
  return { gains: defaultGains(id), land: defaultLanding(id) };
}

/** Réglage de la solution connue d'un défi (valeurs par défaut de l'appareil, surchargées par la solution). */
export function solutionSetting(c: BenchChallenge): { gains: BenchGains; land: BenchLandingParams } | null {
  if (!c.solution) return null;
  const b = defaultsFor(c.veh);
  return { gains: { ...b.gains, ...(c.solution.gains ?? {}) }, land: { ...b.land, ...(c.solution.land ?? {}) } };
}

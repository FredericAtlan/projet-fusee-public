/** Web Worker du banc de réglage : cartes et tests de robustesse hors du fil de l'interface, avec progression. */
import { CHALLENGES, runAscentRobustness, runGainMap, runHypothesisSensitivity, runLandingMap, runReturnRobustness, type BenchGains, type BenchLandingParams, type BenchVehicleId } from '@projetfusee/analysis';
import { tr } from '@projetfusee/specs';
import { BENCH_DATA } from './bench_data.js';

export type BenchTask =
  | { id: number; task: 'gainMap'; veh: BenchVehicleId; gains: BenchGains; kpMult: number[]; kdMult: number[] }
  | { id: number; task: 'landingMap'; veh: BenchVehicleId; land: BenchLandingParams }
  | { id: number; task: 'robAscent'; veh: BenchVehicleId; gains: BenchGains }
  | { id: number; task: 'robReturn'; veh: BenchVehicleId; land: BenchLandingParams }
  | { id: number; task: 'sensitivity'; veh: BenchVehicleId }
  | { id: number; task: 'challenge'; veh: BenchVehicleId; challengeId: string; gains: BenchGains; land: BenchLandingParams };

self.onmessage = (e: MessageEvent<BenchTask>) => {
  const m = e.data;
  const d = BENCH_DATA[m.veh];
  try {
    let result: unknown;
    if (m.task === 'gainMap') result = runGainMap(d, m.gains, m.kpMult, m.kdMult, 80, (i, n) => (self as unknown as Worker).postMessage({ id: m.id, progress: i / n }));
    else if (m.task === 'landingMap') result = runLandingMap(d, m.land);
    else if (m.task === 'robAscent') result = runAscentRobustness(d, m.gains);
    else if (m.task === 'sensitivity') result = runHypothesisSensitivity(d);
    else if (m.task === 'challenge') { const c = CHALLENGES.find((x) => x.id === m.challengeId); result = c ? c.check(d, m.gains, m.land) : { ok: false, detail: tr('défi inconnu', 'unknown challenge') }; }
    else result = runReturnRobustness(d, m.land);
    (self as unknown as Worker).postMessage({ id: m.id, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: m.id, error: String(err) });
  }
};

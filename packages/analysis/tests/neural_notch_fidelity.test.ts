/**
 * Caractérisation (pas une preuve d'exactitude) : le réseau End-to-End d'ascension, amorcé par buildSeededAscentMlpSpec, est comparé à un filtre classique de
 * référence écrit ici (proportionnel −kp·e suivi du coupe-bande de Tustin) sur trois fréquences. Les écarts mesurés le 2026-12-12 (1,3 à 3,9 %, 0,3 à 5 %
 * sans les canaux contextuels) sont figés : une dérive les ferait échouer. L'ancien commentaire du code annonçait ±0,1 %, ce qui était faux.
 */
import { describe, expect, it } from 'vitest';
import { NeuralMlpModel, buildSeededAscentMlpSpec, ASCENT_MLP_E_SCALE } from '@projetfusee/gnc';

function run(fHz: number, noSide: boolean): number {
  const kp = 1.2, kd = 0.9, ki = 0.08, bm = 6, f0 = 2.35, zn = 0.018, zd = 1.25, dt = 0.004, amp = 0.02;
  const spec = buildSeededAscentMlpSpec({ kp, kd, ki, betaMaxDeg: bm, notchF0Hz: f0, notchZetaNum: zn, notchZetaDen: zd });
  const w = [...spec.weights];
  if (noSide) {
    // poids de sortie des canaux contextuels (couche 3, ligne 0, colonnes 4 et 5) : 13·16 + 16 + 16·10 + 10 = 394 = début de la couche 3
    w[394 + 4] = 0;
    w[394 + 5] = 0;
  }
  const m = new NeuralMlpModel({ ...spec, weights: w });
  const bmR = (bm * Math.PI) / 180;
  const kT = Math.tan(Math.PI * f0 * dt), k2 = kT * kT, ia = 1 / (1 + 2 * zd * kT + k2);
  const b0 = (1 + 2 * zn * kT + k2) * ia, b1 = 2 * (k2 - 1) * ia, b2 = (1 - 2 * zn * kT + k2) * ia;
  const a1 = 2 * (k2 - 1) * ia, a2 = (1 - 2 * zd * kT + k2) * ia;
  const out = new Float64Array(2), outN = new Float64Array(2);
  let e1 = 0, e2 = 0, u1 = 0, u2 = 0, y1 = 0, y2 = 0, maxErr = 0, maxRef = 0;
  for (let k = 0; k < 2500; k += 1) {
    const e = amp * Math.sin(2 * Math.PI * fHz * k * dt);
    const inp = (s: number) => new Float64Array([(s * e) / ASCENT_MLP_E_SCALE, 0, 0, (s * e1) / ASCENT_MLP_E_SCALE, (s * e2) / ASCENT_MLP_E_SCALE, 0, 0, (s * u1) / bmR, (s * u2) / bmR, 0, 0, 0, 0]);
    m.forward(inp(1), out);
    m.forward(inp(-1), outN);
    const u = 0.5 * (out[0]! - outN[0]!);
    const y = b0 * (-kp * e) + b1 * (-kp * e1) + b2 * (-kp * e2) - a1 * y1 - a2 * y2;
    maxErr = Math.max(maxErr, Math.abs(u - y));
    maxRef = Math.max(maxRef, Math.abs(y));
    e2 = e1; e1 = e; u2 = u1; u1 = u; y2 = y1; y1 = y;
  }
  return maxErr / maxRef;
}

describe("Réseau End-to-End d'ascension contre un coupe-bande classique de référence (caractérisation)", () => {
  it('écart relatif figé aux trois fréquences (avec canaux contextuels : ≤ 5 % ; sans : ≤ 6 %)', () => {
    for (const f of [0.3, 2.35, 6]) {
      expect(run(f, false)).toBeLessThan(0.05);
      expect(run(f, true)).toBeLessThan(0.06);
    }
    // la mesure n'est pas triviale : l'écart à f₀ avec les canaux contextuels dépasse 1 %
    expect(run(2.35, false)).toBeGreaterThan(0.01);
  });
});

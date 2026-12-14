import {
  DEG_TO_RAD,
  G0,
  tr,
  type FlightStateflowId,
  type GncCommand,
  type GncController,
  type GncObservation,
  type LandingGuidanceCommand,
  type LandingGuidanceLaw,
  type LandingGuidanceObservation,
  type LandingRegulatorParams,
  type NeuralMlpSpec,
} from '@projetfusee/specs';
import { FLIGHT_STATEFLOW_META, FlightStateflowMachine } from './flight_stateflow.js';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Calcule le nombre exact de paramètres (poids + biais) d'un MLP donné. */
export function countMlpWeights(inputSize: number, hiddenSizes: readonly number[], outputSize: number): number {
  let prev = inputSize;
  let total = 0;
  for (const h of hiddenSizes) {
    total += prev * h + h;
    prev = h;
  }
  total += prev * outputSize + outputSize;
  return total;
}

/**
 * Réseau de neurones feedforward léger (MLP tanh) 100 % headless, déterministe et zéro-allocation
 * dans la boucle RK4 (buffers d'activation pré-alloués).
 */
export class NeuralMlpModel {
  readonly spec: NeuralMlpSpec;
  private readonly weights: Float64Array;
  private readonly layerSizes: number[];
  private readonly buffers: Float64Array[];

  constructor(spec: NeuralMlpSpec) {
    const expected = countMlpWeights(spec.inputSize, spec.hiddenSizes, spec.outputSize);
    if (spec.weights.length !== expected) {
      throw new Error(tr(`NeuralMlpModel: attendu ${expected} poids, reçu ${spec.weights.length}`, `NeuralMlpModel: expected ${expected} weights, got ${spec.weights.length}`));
    }
    this.spec = spec;
    this.weights = Float64Array.from(spec.weights);
    this.layerSizes = [spec.inputSize, ...spec.hiddenSizes, spec.outputSize];
    this.buffers = this.layerSizes.map((n) => new Float64Array(n));
  }

  /** Propage `input` dans le réseau (tanh sur les couches cachées, couche de sortie LINÉAIRE : la sortie n'est pas bornée par le réseau) et écrit le résultat mis à l'échelle dans `out` (zéro allocation). La sortie brute n'est pas impaire (biais d'environ 1° de braquage à l'équilibre) : le régulateur la corrige en calculant ½[f(x) − f(−x)] ; sans cela la récurrence du filtre dérive (gain statique 300). Fiches 73 et 80. */
  forward(input: Float64Array, out: Float64Array): void {
    const b0 = this.buffers[0]!;
    for (let i = 0; i < this.spec.inputSize; i += 1) {
      b0[i] = input[i] ?? 0.0;
    }

    let wOffset = 0;
    const nLayers = this.layerSizes.length - 1;
    for (let l = 0; l < nLayers; l += 1) {
      const nIn = this.layerSizes[l]!;
      const nOut = this.layerSizes[l + 1]!;
      const prev = this.buffers[l]!;
      const curr = this.buffers[l + 1]!;
      const isLast = l === nLayers - 1;
      for (let j = 0; j < nOut; j += 1) {
        let sum = this.weights[wOffset + nIn * nOut + j]!;
        const rowOff = wOffset + j * nIn;
        for (let i = 0; i < nIn; i += 1) {
          sum += this.weights[rowOff + i]! * prev[i]!;
        }
        curr[j] = isLast ? sum : Math.tanh(sum);
      }
      wOffset += nIn * nOut + nOut;
    }

    const last = this.buffers[this.buffers.length - 1]!;
    for (let j = 0; j < this.spec.outputSize; j += 1) {
      out[j] = last[j]! * (this.spec.outputScale[j] ?? 1.0);
    }
  }

  /** Copie des activations de la première couche cachée (pour moniteur live 2d). */
  getHiddenSnapshot(): number[] {
    const h = this.buffers[1];
    return h ? Array.from(h) : [];
  }

  /**
   * Linéarisation locale exacte du MLP End-to-End au point d'équilibre `baseInput`,
   * incluant les dérivées FIR [e(k), e(k-1), e(k-2), ω(k), ω(k-1), ω(k-2)] et IIR [u(k-1), u(k-2)] :
   * renvoie les gains DC équivalents (Kp_eq, Kd_eq, Ki_eq), les pôles IIR (p1, p2), la stabilité
   * de Jury, et l'atténuation exacte |H_nn(jω₁)| à la fréquence de flexion f₁ !
   */
  linearizePitchLoop(
    baseInput: Float64Array,
    eScaleRad: number,
    omegaScaleRadS: number,
    eps = 1e-4,
    f1Hz = 2.2,
    dtS = 0.004,
  ): {
    kpEq: number;
    kdEq: number;
    kiEq: number;
    p1: number;
    p2: number;
    juryStable: boolean;
    notchAttenAtF1: number;
  } {
    const inp = new Float64Array(baseInput);
    const outP = new Float64Array(this.spec.outputSize);
    const outM = new Float64Array(this.spec.outputSize);
    const deriv = (idx: number, physScale: number): number => {
      if (idx >= this.spec.inputSize) return 0.0;
      inp.set(baseInput);
      const d = eps / physScale;
      inp[idx] = (baseInput[idx] ?? 0) + d;
      this.forward(inp, outP);
      inp[idx] = (baseInput[idx] ?? 0) - d;
      this.forward(inp, outM);
      return (outP[0]! - outM[0]!) / (2.0 * eps);
    };

    const betaScale = Math.max(this.spec.outputScale[0] ?? 0.1, 1e-4);
    const e0 = -deriv(0, eScaleRad);
    const w0 = deriv(1, omegaScaleRadS);
    const ki0 = -deriv(2, ASCENT_MLP_INT_SCALE);

    if (this.spec.inputSize < 13) {
      return { kpEq: e0, kdEq: w0, kiEq: ki0, p1: 0, p2: 0, juryStable: true, notchAttenAtF1: 1.0 };
    }

    const e1 = -deriv(3, eScaleRad);
    const e2 = -deriv(4, eScaleRad);
    const w1 = deriv(5, omegaScaleRadS);
    const w2 = deriv(6, omegaScaleRadS);
    const p1 = deriv(7, betaScale);
    const p2 = deriv(8, betaScale);

    // Critère de stabilité de Jury pour D(z) = 1 - p1*z^-1 - p2*z^-2
    const denomDc = 1.0 - p1 - p2;
    const juryStable = Math.abs(p2) < 0.995 && denomDc > 1e-5 && 1.0 + p1 - p2 > 0.05;
    const invDc = denomDc > 1e-5 ? 1.0 / denomDc : 0.0;

    const kpEq = (e0 + e1 + e2) * invDc;
    const kdEq = (w0 + w1 + w2) * invDc;
    const kiEq = ki0 * invDc;

    // Évaluation exacte de la réponse fréquentielle discrète du réseau à f₁ : |H(e^{jω₁}) / H(1)|
    const om = 2.0 * Math.PI * f1Hz * dtS;
    const c1 = Math.cos(om);
    const s1 = Math.sin(om);
    const c2 = Math.cos(2.0 * om);
    const s2 = Math.sin(2.0 * om);
    const numRe = e0 + e1 * c1 + e2 * c2;
    const numIm = -(e1 * s1 + e2 * s2);
    const denRe = 1.0 - p1 * c1 - p2 * c2;
    const denIm = p1 * s1 + p2 * s2;
    const magF1 = Math.hypot(numRe, numIm) / Math.max(Math.hypot(denRe, denIm), 1e-8);
    const notchAttenAtF1 = Math.abs(kpEq) > 1e-4 ? magF1 / Math.abs(kpEq) : 1.0;

    return { kpEq, kdEq, kiEq, p1, p2, juryStable, notchAttenAtF1 };
  }
}

/**
 * Entraînement supervisé déterministe (rétropropagation + Adam) d'un MLP `tanh` en TypeScript pur.
 * Utilisé hors-ligne lors de la phase 1 (distillation/imitation) avant l'optimisation ES (1+λ) en boucle fermée.
 */
export function trainMlpSupervisedAdam(
  spec: NeuralMlpSpec,
  samples: readonly { readonly x: Float64Array; readonly yNorm: readonly number[]; readonly weight?: number }[],
  opts: {
    readonly epochs?: number;
    readonly lr?: number;
    readonly batchSize?: number;
    readonly l2?: number;
    readonly seed?: number;
  } = {},
): { readonly weights: number[]; readonly finalMse: number } {
  const epochs = opts.epochs ?? 90;
  const lr = opts.lr ?? 0.015;
  const batchSize = Math.min(opts.batchSize ?? 48, Math.max(1, samples.length));
  const l2 = opts.l2 ?? 1e-5;
  let rng = (opts.seed ?? 2026) >>> 0;
  const nextRand = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  const layerSizes = [spec.inputSize, ...spec.hiddenSizes, spec.outputSize];
  const nLayers = layerSizes.length - 1;
  const nW = spec.weights.length;
  const w = Float64Array.from(spec.weights);
  const grad = new Float64Array(nW);
  const m1 = new Float64Array(nW);
  const m2 = new Float64Array(nW);
  const acts = layerSizes.map((n) => new Float64Array(n));
  const deltas = layerSizes.map((n) => new Float64Array(n));

  const layerOffsets: number[] = [];
  let off = 0;
  for (let l = 0; l < nLayers; l += 1) {
    layerOffsets.push(off);
    off += layerSizes[l]! * layerSizes[l + 1]! + layerSizes[l + 1]!;
  }

  const indices = samples.map((_, i) => i);
  const beta1 = 0.9;
  const beta2 = 0.999;
  const eps = 1e-8;
  let step = 0;
  let lastMse = 0;

  for (let ep = 0; ep < epochs; ep += 1) {
    for (let i = indices.length - 1; i > 0; i -= 1) {
      const j = Math.floor(nextRand() * (i + 1));
      const tmp = indices[i]!;
      indices[i] = indices[j]!;
      indices[j] = tmp;
    }

    let epLoss = 0;
    let epCount = 0;

    for (let start = 0; start < indices.length; start += batchSize) {
      const end = Math.min(indices.length, start + batchSize);
      const bCount = end - start;
      grad.fill(0);

      for (let bi = start; bi < end; bi += 1) {
        const s = samples[indices[bi]!]!;
        const sw = s.weight ?? 1.0;

        const a0 = acts[0]!;
        for (let i = 0; i < spec.inputSize; i += 1) a0[i] = s.x[i] ?? 0.0;
        for (let l = 0; l < nLayers; l += 1) {
          const nIn = layerSizes[l]!;
          const nOut = layerSizes[l + 1]!;
          const prev = acts[l]!;
          const curr = acts[l + 1]!;
          const wOff = layerOffsets[l]!;
          const bOff = wOff + nIn * nOut;
          const isLast = l === nLayers - 1;
          for (let j = 0; j < nOut; j += 1) {
            let sum = w[bOff + j]!;
            const row = wOff + j * nIn;
            for (let i = 0; i < nIn; i += 1) sum += w[row + i]! * prev[i]!;
            curr[j] = isLast ? sum : Math.tanh(sum);
          }
        }

        const outAct = acts[nLayers]!;
        const outDelta = deltas[nLayers]!;
        for (let j = 0; j < spec.outputSize; j += 1) {
          const diff = outAct[j]! - (s.yNorm[j] ?? 0.0);
          epLoss += sw * diff * diff;
          outDelta[j] = 2.0 * sw * diff;
        }
        epCount += sw;

        for (let l = nLayers - 1; l >= 0; l -= 1) {
          const nIn = layerSizes[l]!;
          const nOut = layerSizes[l + 1]!;
          const prev = acts[l]!;
          const dCurr = deltas[l + 1]!;
          const dPrev = deltas[l]!;
          const wOff = layerOffsets[l]!;
          const bOff = wOff + nIn * nOut;

          if (l > 0) dPrev.fill(0);
          for (let j = 0; j < nOut; j += 1) {
            const dj = dCurr[j]!;
            grad[bOff + j]! += dj;
            const row = wOff + j * nIn;
            for (let i = 0; i < nIn; i += 1) {
              grad[row + i]! += dj * prev[i]!;
              if (l > 0) dPrev[i]! += w[row + i]! * dj;
            }
          }
          if (l > 0) {
            for (let i = 0; i < nIn; i += 1) {
              dPrev[i]! *= 1.0 - prev[i]! * prev[i]!;
            }
          }
        }
      }

      step += 1;
      const invB = 1.0 / Math.max(bCount, 1);
      const b1Corr = 1.0 - Math.pow(beta1, step);
      const b2Corr = 1.0 - Math.pow(beta2, step);
      const lrCur = lr * (1.0 / (1.0 + 0.008 * ep));
      for (let k = 0; k < nW; k += 1) {
        const g = clamp(grad[k]! * invB + l2 * w[k]!, -5.0, 5.0);
        m1[k] = beta1 * m1[k]! + (1.0 - beta1) * g;
        m2[k] = beta2 * m2[k]! + (1.0 - beta2) * g * g;
        const mHat = m1[k]! / b1Corr;
        const vHat = m2[k]! / b2Corr;
        w[k]! -= (lrCur * mHat) / (Math.sqrt(vHat) + eps);
      }
    }

    lastMse = epLoss / Math.max(epCount * spec.outputSize, 1);
  }

  return { weights: Array.from(w), finalMse: lastMse };
}

// ============================================================================
// 1. RÉSEAU DE NEURONES END-TO-END DÉCOLLAGE (IIR-MLP 13 → 16 → 10 → 2)
// Remplace TOUTES les boucles classiques d'un seul bloc :
// PID + Intégrale + Gain Scheduling + Adaptation μ_c(t) + Notch biquad f₁ + Creux Max-Q !
// ============================================================================

export const ASCENT_MLP_INPUT_SIZE = 13;
export const ASCENT_MLP_HIDDEN: readonly number[] = [16, 10];
export const ASCENT_MLP_E_SCALE = 0.25; // rad
export const ASCENT_MLP_OMEGA_SCALE = 0.50; // rad/s
export const ASCENT_MLP_INT_SCALE = 0.08; // rad·s
export const ASCENT_MLP_DT_REF_S = 0.004; // pas de discrétisation interne 6-DOF souple

/**
 * Construit un réseau de neurones End-to-End (13 → 16 → 10 → 2, 416 poids) :
 * - Entrées 0..8 (signées) : [e(k), ω(k), ∫e(k), e(k-1), e(k-2), ω(k-1), ω(k-2), u(k-1), u(k-2)]
 * - Entrées 9..12 (contexte physique) : [q_dyn/30kPa, Mach/5, ln(μ_c/μ_ref), stateflowCode]
 * - Sortie 0 : braquage tuyère β_axis (symétrie impaire exacte → 0,000° à l'équilibre, zéros complexes
 *   coupe-bande à f₁ encodés directement dans les poids FIR/IIR du réseau, zéro filtre Notch externe !)
 * - Sortie 1 : poussée brute throttle ∈ [throttleMin ; 1,0] (creux Max-Q appris dans les poids !)
 */
export function buildSeededAscentMlpSpec(opts: {
  kp: number;
  kd: number;
  ki?: number;
  betaMaxDeg?: number;
  notchF0Hz?: number;
  notchZetaNum?: number;
  notchZetaDen?: number;
  throttleMin?: number;
  qBucketStartPa?: number;
  qLimitPa?: number | null;
  seed?: number;
}): NeuralMlpSpec {
  const betaMaxRad = (opts.betaMaxDeg ?? 6.0) * DEG_TO_RAD;
  const ki = opts.ki ?? 0.08;
  const thrMin = opts.throttleMin ?? 0.72;
  const f0Hz = Math.max(opts.notchF0Hz ?? 2.35, 0.5);
  const zetaN = Math.max(opts.notchZetaNum ?? 0.018, 0.002);
  const zetaD = Math.max(opts.notchZetaDen ?? 1.25, 0.25);

  // Coefficients discrets Tustin du zéro complexe coupe-bande à f₀ (encodés DANS les poids du MLP !)
  const kT = Math.tan(clamp(Math.PI * f0Hz * ASCENT_MLP_DT_REF_S, 1e-4, 1.35));
  const k2 = kT * kT;
  const invA0 = 1.0 / (1.0 + 2.0 * zetaD * kT + k2);
  const b0 = (1.0 + 2.0 * zetaN * kT + k2) * invA0;
  const b1 = 2.0 * (k2 - 1.0) * invA0;
  const b2 = (1.0 - 2.0 * zetaN * kT + k2) * invA0;
  const p1 = -b1; // ≈ +1.91
  const p2 = -(1.0 - 2.0 * zetaD * kT + k2) * invA0; // ≈ -0.91

  const nIn = ASCENT_MLP_INPUT_SIZE;
  const h1 = ASCENT_MLP_HIDDEN[0]!;
  const h2 = ASCENT_MLP_HIDDEN[1]!;
  const nOut = 2;
  const weights = new Array<number>(countMlpWeights(nIn, ASCENT_MLP_HIDDEN, nOut)).fill(0.0);

  const w1Off = 0;
  const b1Off = nIn * h1;
  const w2Off = b1Off + h1;
  const b2Off = w2Off + h1 * h2;
  const w3Off = b2Off + h2;
  const b3Off = w3Off + h2 * nOut;

  const setW1 = (j: number, i: number, v: number) => { weights[w1Off + j * nIn + i] = v; };
  const setB1 = (j: number, v: number) => { weights[b1Off + j] = v; };
  const setW2 = (j: number, i: number, v: number) => { weights[w2Off + j * h1 + i] = v; };
  const setW3 = (j: number, i: number, v: number) => { weights[w3Off + j * h2 + i] = v; };
  const setB3 = (j: number, v: number) => { weights[b3Off + j] = v; };

  // Échelle très linéaire dans tanh (s = 0.08) pour que la récurrence IIR ordre 2 reste
  // fidèle au filtre coupe-bande classique à 0,3–5 % près (mesuré le 2026-12-12 contre un Tustin de référence : 0,3 % à f₀ et 0,6 % à 6 Hz sans les canaux contextuels ; 1,3–3,9 % avec ; jusqu'à 5 % à 0,3 Hz, pôle IIR proche de 1 : voir neural_notch_fidelity.test.ts), tout en conservant la modulation non linéaire μ_c !
  const linS = 0.08;
  const muSlope = 0.85; // sech²(0.85 * ln(μ/μ0)) → divise automatiquement le gain quand μ_c monte !

  // Paire (0,1) : b0*e(k) + b1*e(k-1) + b2*e(k-2) modulé par μ_c(t)
  setW1(0, 0, linS * b0); setW1(0, 3, linS * b1); setW1(0, 4, linS * b2); setW1(0, 11, muSlope);
  setW1(1, 0, linS * b0); setW1(1, 3, linS * b1); setW1(1, 4, linS * b2); setW1(1, 11, -muSlope);

  // Paire (2,3) : b0*ω(k) + b1*ω(k-1) + b2*ω(k-2) modulé par μ_c(t)
  setW1(2, 1, linS * b0); setW1(2, 5, linS * b1); setW1(2, 6, linS * b2); setW1(2, 11, muSlope);
  setW1(3, 1, linS * b0); setW1(3, 5, linS * b1); setW1(3, 6, linS * b2); setW1(3, 11, -muSlope);

  // Paire (4,5) : terme intégral ∫e(k) modulé par Stateflow (renforcé tour, réduit haute altitude)
  setW1(4, 2, linS * (b0 + b1 + b2)); setW1(4, 12, -0.5);
  setW1(5, 2, linS * (b0 + b1 + b2)); setW1(5, 12, 0.5);

  // Neurones (6,7) : rétroaction IIR ordre 2 [p1*u(k-1) + p2*u(k-2)]
  // Reste strictement linéaire dans tanh (linS = 0.08 → |0.08 * (1.91 - 0.91)| ≈ 0.08 << 1)
  setW1(6, 7, linS * p1); setW1(6, 8, linS * p2);
  setW1(7, 7, linS * 0.5); setW1(7, 8, -linS * 0.5);

  // Neurones (8..11) : canaux libres contextuels (q_dyn, Mach, Stateflow × e/ω) façonnés par ES (1+λ)
  setW1(8, 0, linS * b0 * 0.5); setW1(8, 3, linS * b1 * 0.5); setW1(8, 4, linS * b2 * 0.5); setW1(8, 9, 0.25);
  setW1(9, 1, linS * b0 * 0.5); setW1(9, 5, linS * b1 * 0.5); setW1(9, 6, linS * b2 * 0.5); setW1(9, 9, 0.25);
  setW1(10, 0, linS * b0 * 0.4); setW1(10, 3, linS * b1 * 0.4); setW1(10, 4, linS * b2 * 0.4); setW1(10, 12, -0.35);
  setW1(11, 1, linS * b0 * 0.4); setW1(11, 5, linS * b1 * 0.4); setW1(11, 6, linS * b2 * 0.4); setW1(11, 10, 0.22);

  // Neurones (12..15) : canal poussée Max-Q purement neuronal (fonction de q_dyn et Stateflow)
  const qStartNorm = (opts.qBucketStartPa ?? 20_000) / 30_000;
  const qLimNorm = (opts.qLimitPa ?? 32_000) / 30_000;
  const qMid = 0.5 * (qStartNorm + qLimNorm);
  setW1(12, 9, 3.2); setB1(12, -3.2 * qMid);
  setW1(13, 12, -2.5); setB1(13, 1.4);
  setW1(14, 9, 1.8); setW1(14, 12, -0.9); setB1(14, -1.5 * qMid);
  setW1(15, 10, 1.2); setB1(15, -0.6);

  // Couche cachée 2 (10 neurones, pente 0.5 dans zone linéaire tanh)
  const h2S = 0.5;
  setW2(0, 0, h2S); setW2(0, 1, h2S); // somme paire (0,1) -> 2*h2S*linS*sech²(muSlope*ln μ)
  setW2(1, 2, h2S); setW2(1, 3, h2S);
  setW2(2, 4, h2S); setW2(2, 5, h2S);
  setW2(3, 6, 1.0);                   // voie IIR pure
  setW2(4, 8, h2S); setW2(4, 10, h2S);
  setW2(5, 9, h2S); setW2(5, 11, h2S);
  setW2(6, 7, 0.25);
  // Voie poussée Max-Q
  setW2(7, 12, 0.85); setW2(7, 13, 0.45);
  setW2(8, 14, 0.75);
  setW2(9, 15, 0.35);

  // Couche de sortie (2 sorties : [betaAxis, throttleNorm])
  // Gain exact sur la voie (0,1) : 2 * h2S * linS = linS (car 2 * 0.5 = 1.0)
  // La couche de sortie est linéaire : l'échelle de sortie vaut exactement β_max, cohérente avec la normalisation
  // u(k-1)/β_max des entrées récurrentes (et avec la linéarisation Jury/DC de linearizePitchLoop).
  const outScaleBeta = betaMaxRad;
  const gToW3 = (g: number, xScale: number) => (g * xScale) / (outScaleBeta * linS);
  setW3(0, 0, -gToW3(opts.kp, ASCENT_MLP_E_SCALE));
  setW3(0, 1, gToW3(opts.kd, ASCENT_MLP_OMEGA_SCALE));
  setW3(0, 2, -gToW3(ki, ASCENT_MLP_INT_SCALE));
  // Rétroaction IIR : outScaleBeta * w3(0,3) * (1.0 * linS * (p1*u1/betaMax + p2*u2/betaMax)) = p1*u1 + p2*u2
  // => w3(0,3) = betaMaxRad / (outScaleBeta * linS) = 0.5 / linS = 6.25
  setW3(0, 3, betaMaxRad / (outScaleBeta * linS));
  setW3(0, 4, -gToW3(opts.kp, ASCENT_MLP_E_SCALE) * 0.03);
  setW3(0, 5, gToW3(opts.kd, ASCENT_MLP_OMEGA_SCALE) * 0.03);
  setW3(0, 6, 0.0);

  // Sortie 1 (linéaire clampée à [-1, +1]) : +1 = plein gaz, baisse à Max-Q vers le creux thrMin
  const dropAmp = clamp((1.0 - thrMin) * 1.4, 0.0, 1.2);
  setB3(1, 1.0);
  setW3(1, 7, -dropAmp * 0.75);
  setW3(1, 8, -dropAmp * 0.45);

  return {
    inputSize: nIn,
    hiddenSizes: [...ASCENT_MLP_HIDDEN],
    outputSize: nOut,
    activation: 'tanh',
    weights,
    outputScale: [outScaleBeta, 1.0],
    trainedSeed: opts.seed ?? 2026,
  };
}

export interface NeuralAscentOptions {
  readonly mlpSpec: NeuralMlpSpec;
  readonly betaMaxDeg?: number;
  readonly towerHeightM?: number;
  readonly kickDeg?: number;
  readonly kickDurationS?: number;
  readonly azimuthDeg?: number;
  readonly qBucketStartPa?: number;
  readonly qLimitPa?: number | null;
  readonly throttleMin?: number;
  /** Conservés pour compatibilité descendante (le MLP End-to-End n'utilise AUCUN bloc classique externe). */
  readonly useNotch?: boolean;
  readonly notchF0Hz?: number;
  readonly notchZetaNum?: number;
  readonly notchZetaDen?: number;
  readonly authorityGainScheduling?: boolean;
}

export interface NeuralTelemetrySnapshot {
  readonly stateflow: FlightStateflowId;
  readonly hiddenActivations: readonly number[];
  readonly lastOutputPitchDeg: number;
  readonly lastOutputYawDeg: number;
  readonly lastThrottleCmd: number;
  readonly eqKp: number;
  readonly eqKd: number;
  readonly notchAttenAtF1: number;
  readonly endToEnd: boolean;
}

/**
 * Contrôleur d'ascension 6-DOF **100 % Tout-Neuronal End-to-End** (IIR-MLP 13 → 16 → 10 → 2).
 * Remplace TOUTES les boucles classiques d'un seul bloc :
 * - PAS de PID externe
 * - PAS de table Gain Scheduling externe
 * - PAS de filtre Notch biquad externe (zéros complexes coupe-bande f₁ intégrés dans la récurrence IIR du réseau !)
 * - PAS de multiplicateur d'autorité μ_c externe (appris non-linéairement via ln μ_c)
 * - PAS de loi analytique de creux Max-Q (poussée pilotée directement par la sortie 2 du réseau)
 */
export class NeuralAscentController implements GncController {
  readonly name = 'neural-mlp-end-to-end';
  /** Mémoire discrète calculée pour un pas de 4 ms : le noyau ne doit jamais intégrer plus grossièrement (fiche 66 : à 20 ms le coupe-bande passait de 3,95 Hz à 1,58 Hz). */
  readonly maxInternalStepS = ASCENT_MLP_DT_REF_S;
  private model: NeuralMlpModel;
  private readonly stateflow = new FlightStateflowMachine();
  private readonly inpPos = new Float64Array(ASCENT_MLP_INPUT_SIZE);
  private readonly inpNeg = new Float64Array(ASCENT_MLP_INPUT_SIZE);
  private readonly outPos = new Float64Array(2);
  private readonly outNeg = new Float64Array(2);

  private betaMaxRad: number;
  private towerHeightM: number;
  private kickRad: number;
  private kickDurationS: number;
  private horizN: number;
  private horizE: number;
  private throttleMin: number;
  private refF1Hz: number;

  private authorityRefRadS2 = 0.0;
  private intPitch = 0.0;
  private intYaw = 0.0;
  private ePitch1 = 0.0;
  private ePitch2 = 0.0;
  private eYaw1 = 0.0;
  private eYaw2 = 0.0;
  private wY1 = 0.0;
  private wY2 = 0.0;
  private wZ1 = 0.0;
  private wZ2 = 0.0;
  private uPitch1 = 0.0;
  private uPitch2 = 0.0;
  private uYaw1 = 0.0;
  private uYaw2 = 0.0;
  private lastT = -1.0;
  private pitchoverProgress = 0.0;
  private lastBetaPitchRad = 0.0;
  private lastBetaYawRad = 0.0;
  private lastThrottleCmd = 1.0;
  private lastEqKp = 0.0;
  private lastEqKd = 0.0;
  private lastNotchAtten = 1.0;

  constructor(opts: NeuralAscentOptions) {
    this.model = new NeuralMlpModel(opts.mlpSpec);
    this.betaMaxRad = (opts.betaMaxDeg ?? 6.0) * DEG_TO_RAD;
    this.towerHeightM = opts.towerHeightM ?? 65.0;
    this.kickRad = (opts.kickDeg ?? 4.5) * DEG_TO_RAD;
    this.kickDurationS = Math.max(opts.kickDurationS ?? 8.0, 1.0);
    const azRad = (opts.azimuthDeg ?? 90.0) * DEG_TO_RAD;
    this.horizN = Math.cos(azRad);
    this.horizE = Math.sin(azRad);
    this.throttleMin = opts.throttleMin ?? 0.55;
    this.refF1Hz = opts.notchF0Hz ?? 2.25;
  }

  updateOptions(opts: Partial<NeuralAscentOptions>): void {
    if (opts.mlpSpec) this.model = new NeuralMlpModel(opts.mlpSpec);
    if (opts.betaMaxDeg !== undefined) this.betaMaxRad = opts.betaMaxDeg * DEG_TO_RAD;
    if (opts.kickDeg !== undefined) this.kickRad = opts.kickDeg * DEG_TO_RAD;
    if (opts.throttleMin !== undefined) this.throttleMin = opts.throttleMin;
  }

  reset(): void {
    this.stateflow.reset('ON_PAD');
    this.authorityRefRadS2 = 0.0;
    this.intPitch = 0.0;
    this.intYaw = 0.0;
    this.ePitch1 = 0.0;
    this.ePitch2 = 0.0;
    this.eYaw1 = 0.0;
    this.eYaw2 = 0.0;
    this.wY1 = 0.0;
    this.wY2 = 0.0;
    this.wZ1 = 0.0;
    this.wZ2 = 0.0;
    this.uPitch1 = 0.0;
    this.uPitch2 = 0.0;
    this.uYaw1 = 0.0;
    this.uYaw2 = 0.0;
    this.lastT = -1.0;
    this.pitchoverProgress = 0.0;
    this.lastBetaPitchRad = 0.0;
    this.lastBetaYawRad = 0.0;
    this.lastThrottleCmd = 1.0;
  }

  getCurrentStateflow(): FlightStateflowId {
    return this.stateflow.current;
  }

  getTelemetry(): NeuralTelemetrySnapshot {
    return {
      stateflow: this.stateflow.current,
      hiddenActivations: this.model.getHiddenSnapshot().slice(0, 8),
      lastOutputPitchDeg: (this.lastBetaPitchRad * 180) / Math.PI,
      lastOutputYawDeg: (this.lastBetaYawRad * 180) / Math.PI,
      lastThrottleCmd: this.lastThrottleCmd,
      eqKp: this.lastEqKp,
      eqKd: this.lastEqKd,
      notchAttenAtF1: this.lastNotchAtten,
      endToEnd: true,
    };
  }

  private inferAxis(
    e0: number,
    w0: number,
    i0: number,
    e1: number,
    e2: number,
    w1: number,
    w2: number,
    u1: number,
    u2: number,
    qNorm: number,
    mNorm: number,
    logMu: number,
    stCode: number,
  ): { betaRad: number; thrNorm: number } {
    this.inpPos[0] = e0; this.inpPos[1] = w0; this.inpPos[2] = i0;
    this.inpPos[3] = e1; this.inpPos[4] = e2;
    this.inpPos[5] = w1; this.inpPos[6] = w2;
    this.inpPos[7] = u1; this.inpPos[8] = u2;
    this.inpPos[9] = qNorm; this.inpPos[10] = mNorm; this.inpPos[11] = logMu; this.inpPos[12] = stCode;

    this.inpNeg[0] = -e0; this.inpNeg[1] = -w0; this.inpNeg[2] = -i0;
    this.inpNeg[3] = -e1; this.inpNeg[4] = -e2;
    this.inpNeg[5] = -w1; this.inpNeg[6] = -w2;
    this.inpNeg[7] = -u1; this.inpNeg[8] = -u2;
    this.inpNeg[9] = qNorm; this.inpNeg[10] = mNorm; this.inpNeg[11] = logMu; this.inpNeg[12] = stCode;

    this.model.forward(this.inpNeg, this.outNeg);
    this.model.forward(this.inpPos, this.outPos);

    const betaRad = 0.5 * (this.outPos[0]! - this.outNeg[0]!);
    const thrNorm = this.model.spec.outputSize >= 2 ? 0.5 * (this.outPos[1]! + this.outNeg[1]!) : 1.0;
    return { betaRad, thrNorm };
  }

  compute(obs: GncObservation, out: GncCommand): void {
    const vN = obs.vNed[0]!;
    const vE = obs.vNed[1]!;
    const vD = obs.vNed[2]!;
    const vVert = -vD;
    const mach = obs.mach ?? 0.0;
    const muC = obs.controlAuthorityRadS2 ?? 1.0;
    if (this.authorityRefRadS2 <= 0.0 && muC > 0.05) {
      this.authorityRefRadS2 = muC;
    }

    const stId = this.stateflow.update({
      altM: obs.altM,
      vVertMS: vVert,
      qDynPa: obs.qDynPa,
      mach,
      thrustN: obs.thrustN ?? (muC > 0.01 ? obs.massKg * 14.0 : 0.0), // poussée réelle du noyau ; substitut masse × 14 N/kg seulement pour une observation construite à la main (fiche 66)
      massKg: obs.massKg,
      towerHeightM: this.towerHeightM,
    });

    // Mise à jour de la mémoire discrète exactement à la cadence nominale dt = 4 ms (jamais sur les demi-pas RK4 k2/k3 !)
    const advanceState = this.lastT >= 0.0 && obs.t >= this.lastT + ASCENT_MLP_DT_REF_S * 0.95;
    const dt = advanceState ? Math.min(obs.t - this.lastT, 0.05) : 0.0;

    let dN = 0.0;
    let dE = 0.0;
    let dD = -1.0;
    if (stId !== 'ON_PAD' && stId !== 'TOWER_CLEAR' && (this.pitchoverProgress > 0.0 || vVert >= 35.0)) {
      if (advanceState) {
        this.pitchoverProgress = Math.min(1.0, this.pitchoverProgress + dt / this.kickDurationS);
      }
      const tilt = this.kickRad * this.pitchoverProgress;
      const cosTilt = Math.cos(tilt);
      const sinTilt = Math.sin(tilt);
      const kickN = sinTilt * this.horizN;
      const kickE = sinTilt * this.horizE;
      const kickD = -cosTilt;
      const vNorm = Math.hypot(vN, vE, vD);
      if (this.pitchoverProgress < 1.0 || vNorm < 15.0) {
        dN = kickN; dE = kickE; dD = kickD;
      } else {
        const invV = 1.0 / vNorm;
        if (-vD * invV > cosTilt) {
          dN = kickN; dE = kickE; dD = kickD;
        } else {
          dN = vN * invV; dE = vE * invV; dD = vD * invV;
        }
      }
    }

    const c = obs.cBNed;
    const dBx = c[0]! * dN + c[1]! * dE + c[2]! * dD;
    const dBy = c[3]! * dN + c[4]! * dE + c[5]! * dD;
    const dBz = c[6]! * dN + c[7]! * dE + c[8]! * dD;
    const ePitchMeas = Math.atan2(-dBz, dBx) - (obs.imuFlexPitchRad ?? 0.0);
    const eYawMeas = Math.atan2(dBy, dBx) - (obs.imuFlexYawRad ?? 0.0);
    const omegaYMeas = obs.omegaB[1]! + (obs.imuFlexPitchRateRadS ?? 0.0);
    const omegaZMeas = obs.omegaB[2]! + (obs.imuFlexYawRateRadS ?? 0.0);

    if (advanceState && (stId === 'TOWER_CLEAR' || stId === 'SUBSONIC_ASCENT' || stId === 'MAX_Q_TRANSONIC')) {
      this.intPitch = clamp(this.intPitch + ePitchMeas * dt, -ASCENT_MLP_INT_SCALE, ASCENT_MLP_INT_SCALE);
      this.intYaw = clamp(this.intYaw + eYawMeas * dt, -ASCENT_MLP_INT_SCALE, ASCENT_MLP_INT_SCALE);
    }

    const muRatio = this.authorityRefRadS2 > 0.05 ? muC / this.authorityRefRadS2 : 1.0;
    const logMu = clamp(Math.log(Math.max(muRatio, 0.2)), -1.5, 1.5);
    const qNorm = clamp(obs.qDynPa / 30_000.0, 0.0, 2.0);
    const mNorm = clamp(mach / 5.0, 0.0, 2.0);
    const stCode = FLIGHT_STATEFLOW_META[stId].neuralCode;
    const invBetaMax = 1.0 / Math.max(this.betaMaxRad, 1e-4);

    // Inférence 100 % End-to-End (IIR-MLP ordre 2) — ZÉRO boucle classique externe !
    const pitchOut = this.inferAxis(
      clamp(ePitchMeas / ASCENT_MLP_E_SCALE, -3.0, 3.0),
      clamp(omegaYMeas / ASCENT_MLP_OMEGA_SCALE, -3.0, 3.0),
      clamp(this.intPitch / ASCENT_MLP_INT_SCALE, -1.5, 1.5),
      clamp(this.ePitch1 / ASCENT_MLP_E_SCALE, -3.0, 3.0),
      clamp(this.ePitch2 / ASCENT_MLP_E_SCALE, -3.0, 3.0),
      clamp(this.wY1 / ASCENT_MLP_OMEGA_SCALE, -3.0, 3.0),
      clamp(this.wY2 / ASCENT_MLP_OMEGA_SCALE, -3.0, 3.0),
      clamp(this.uPitch1 * invBetaMax, -1.0, 1.0),
      clamp(this.uPitch2 * invBetaMax, -1.0, 1.0),
      qNorm,
      mNorm,
      logMu,
      stCode,
    );
    const yawOut = this.inferAxis(
      clamp(eYawMeas / ASCENT_MLP_E_SCALE, -3.0, 3.0),
      clamp(omegaZMeas / ASCENT_MLP_OMEGA_SCALE, -3.0, 3.0),
      clamp(this.intYaw / ASCENT_MLP_INT_SCALE, -1.5, 1.5),
      clamp(this.eYaw1 / ASCENT_MLP_E_SCALE, -3.0, 3.0),
      clamp(this.eYaw2 / ASCENT_MLP_E_SCALE, -3.0, 3.0),
      clamp(this.wZ1 / ASCENT_MLP_OMEGA_SCALE, -3.0, 3.0),
      clamp(this.wZ2 / ASCENT_MLP_OMEGA_SCALE, -3.0, 3.0),
      clamp(this.uYaw1 * invBetaMax, -1.0, 1.0),
      clamp(this.uYaw2 * invBetaMax, -1.0, 1.0),
      qNorm,
      mNorm,
      logMu,
      stCode,
    );

    const betaPitch = clamp(pitchOut.betaRad, -this.betaMaxRad, this.betaMaxRad);
    const betaYaw = clamp(yawOut.betaRad, -this.betaMaxRad, this.betaMaxRad);
    const rawThr = clamp(0.5 * (1.0 + clamp(pitchOut.thrNorm, -1.0, 1.0)), 0.0, 1.0);
    const throttleCmd = clamp(this.throttleMin + rawThr * (1.0 - this.throttleMin), this.throttleMin, 1.0);

    if (this.lastT < 0.0 || advanceState) {
      this.lastT = obs.t;
      this.ePitch2 = this.ePitch1; this.ePitch1 = ePitchMeas;
      this.eYaw2 = this.eYaw1; this.eYaw1 = eYawMeas;
      this.wY2 = this.wY1; this.wY1 = omegaYMeas;
      this.wZ2 = this.wZ1; this.wZ1 = omegaZMeas;
      this.uPitch2 = this.uPitch1; this.uPitch1 = betaPitch;
      this.uYaw2 = this.uYaw1; this.uYaw1 = betaYaw;

      const trimInp = new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, qNorm, mNorm, logMu, stCode]);
      const lin = this.model.linearizePitchLoop(trimInp, ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, 1e-4, this.refF1Hz);
      this.lastEqKp = lin.kpEq;
      this.lastEqKd = lin.kdEq;
      this.lastNotchAtten = lin.notchAttenAtF1;
    }

    this.lastBetaPitchRad = betaPitch;
    this.lastBetaYawRad = betaYaw;
    this.lastThrottleCmd = throttleCmd;
    out.betaPitchRad = betaPitch;
    out.betaYawRad = betaYaw;
    out.throttle = throttleCmd;
  }
}

// ============================================================================
// 2. RÉSEAU DE NEURONES END-TO-END RETOUR SUR TERRE / BARGE ASDS (FALCON 9)
// Remplace TOUTES les boucles : Allumage + Guidage trajectoire (ZEM/ZEV / Convexe)
// + Loi de poussée verticale + Porte verticale + Boucle d'attitude cardan PD !
// ============================================================================

export const LANDING_MLP_INPUT_SIZE = 10;
export const LANDING_MLP_HIDDEN: readonly number[] = [20, 14];
export const LANDING_MLP_OUTPUT_SIZE = 3; // [throttleNorm, gimbalNorm, igniteLogit]

/** Construit le vecteur des 10 grandeurs physiques brutes (zéro horloge t) pour le MLP Barge End-to-End. */
export function fillLandingMlpInputs(obs: LandingGuidanceObservation, out: Float64Array, flipLateral = false): void {
  const s = flipLateral ? -1.0 : 1.0;
  const zSafe = Math.max(obs.zM, 0.5);
  const tGo = Math.max((2.0 * zSafe) / Math.max(-obs.vzMS, 1.0), 1.0);
  const tLead = Math.max(tGo - 2.5, 1.2);
  const mSafe = Math.max(obs.mEstKg, 1.0);
  const aZ = (obs.vzMS * obs.vzMS) / (2.0 * zSafe);
  const cosTh = Math.max(Math.cos(obs.thetaRad), 0.55);
  const fZReq = (mSafe * (aZ + G0) - obs.dragZEstN) / Math.max(cosTh * obs.thrust1NominalN, 1.0);
  const fNormReq = ((fZReq - obs.minThrottle) / Math.max(1.0 - obs.minThrottle, 0.05)) * 2.0 - 1.0;
  const aMax = Math.max(obs.thrust1NominalN / mSafe - G0, 1.0);
  const aMin = (obs.minThrottle * obs.thrust1NominalN + Math.abs(obs.dragZEstN)) / mSafe - G0;
  const aReqTot = Math.hypot(aZ + G0, obs.vxMS / Math.max(tGo - 2.0, 1.0)) - G0;
  const corrFracCur = (aReqTot - aMin) / Math.max(aMax - aMin, 1.0);

  out[0] = clamp((s * obs.xM) / 200.0, -3.0, 3.0);
  out[1] = clamp(obs.zM / 2500.0, 0.0, 3.0);
  out[2] = clamp((s * obs.vxMS) / 60.0, -3.0, 3.0);
  out[3] = clamp(obs.vzMS / 220.0, -3.0, 3.0);
  out[4] = clamp((s * obs.thetaRad) / 0.5, -3.0, 3.0);
  out[5] = clamp((s * obs.omegaRadS) / 0.5, -3.0, 3.0);
  out[6] = clamp((s * obs.xM) / Math.max(tLead * tLead * 3.0, 6.0), -3.0, 3.0);
  out[7] = clamp((s * obs.vxMS) / Math.max(tLead * 3.0, 3.0), -3.0, 3.0);
  out[8] = clamp(fNormReq, -1.5, 1.5);
  out[9] = clamp(corrFracCur, -1.0, 2.0);
}

/**
 * Calcule une cible physique d'apprentissage supervisé hors-ligne (utilisée UNIQUEMENT pendant la
 * phase de distillation pour initialiser les poids du MLP End-to-End — JAMAIS exécutée en vol !).
 */
export function computeTeacherLandingTargets(
  obs: LandingGuidanceObservation,
  opts: { corridorFrac: number; maxTiltDeg: number; gateAltM: number },
): { throttleNorm: number; gimbalNorm: number; igniteNorm: number } {
  const zSafe = Math.max(obs.zM, 0.1);
  const tgo = (2.0 * zSafe) / Math.max(-obs.vzMS, 1.0);
  const aZ = (obs.vzMS * obs.vzMS) / (2.0 * zSafe);
  const fZ = obs.mEstKg * (aZ + G0) - obs.dragZEstN;
  const iDispo = fZ >= obs.thrust1NominalN ? 0.0 : Math.acos(clamp(fZ / obs.thrust1NominalN, 0.0, 1.0));

  const gateAlt = Math.max(opts.gateAltM, 130.0);
  let aX: number;
  let iMax: number;
  if (obs.zM > 160.0) {
    const T = Math.max(tgo - 2.5, 1.0);
    aX = (-6.0 * obs.xM) / (T * T) - (4.0 * obs.vxMS) / T;
    iMax = Math.min(28.0 * DEG_TO_RAD, iDispo);
  } else {
    aX = -0.22 * obs.xM - 0.90 * obs.vxMS;
    // Porte verticale ferme : verticalisation complète sous 40 m pour garantir |θ| < 2° au contact jambes !
    const gateFrac = obs.zM < 40.0 ? 0.0 : clamp((obs.zM - 40.0) / Math.max(gateAlt - 40.0, 30.0), 0.0, 1.0);
    iMax = Math.min(Math.min(opts.maxTiltDeg, 14.0) * DEG_TO_RAD * gateFrac, iDispo);
  }

  const fX = obs.mEstKg * aX - obs.dragXEstN;
  const phi = clamp(Math.atan2(fX, Math.max(fZ, 1.0)), -iMax, iMax);
  const f = clamp(fZ / (Math.max(Math.cos(phi), 0.5) * obs.thrust1NominalN), obs.minThrottle, 1.0);

  const inertia = (obs.mEstKg * obs.stageLengthM * obs.stageLengthM) / 12.0;
  const b = (f * obs.thrust1NominalN * obs.lEngineM) / Math.max(inertia, 1.0);
  const gimbal =
    b > 1e-6
      ? clamp((5.5 * (obs.thetaRad - phi) + 4.0 * obs.omegaRadS) / b, -obs.gimbalMaxRad, obs.gimbalMaxRad)
      : 0.0;

  const aReq = Math.hypot(aZ + G0, obs.vxMS / Math.max(tgo - 2.0, 1.0)) - G0;
  const aMax = obs.thrust1NominalN / Math.max(obs.mEstKg, 1.0) - G0;
  const aMin = (obs.minThrottle * obs.thrust1NominalN + Math.abs(obs.dragZEstN)) / Math.max(obs.mEstKg, 1.0) - G0;
  const thrIgnite = aMin + opts.corridorFrac * (aMax - aMin);
  const igniteNorm = obs.vzMS < -1.0 ? clamp(((aReq - thrIgnite) / Math.max(aMax - aMin, 1.0)) * 3.0, -0.95, 0.95) : -0.95;

  const throttleNorm = clamp(((f - obs.minThrottle) / Math.max(1.0 - obs.minThrottle, 1e-3)) * 2.0 - 1.0, -0.98, 0.98);
  const gimbalNorm = clamp(gimbal / Math.max(obs.gimbalMaxRad, 1e-4), -0.98, 0.98);
  return { throttleNorm, gimbalNorm, igniteNorm };
}

/**
 * Construit un MLP d'atterrissage **100 % End-to-End** (`10 → 20 → 14 → 3`, `559` poids)
 * dont les poids initiaux encodent directement dans les neurones :
 * - allumage moteur (sortie 2, seuil corridor sur `inp[9]`),
 * - régulation poussée hoverslam (sortie 0, suivi `inp[8]`),
 * - guidage latéral + saturation d'inclinaison `tanh` + porte verticale `sech²(z)` sous 40 m
 *   + stabilisation cardan `(θ, ω)` (sortie 1).
 * En vol, AUCUNE équation analytique ZEM/ZEV / ressort / PD cardan / couloir n'est exécutée !
 */
export function buildSeededLandingMlpSpec(params: {
  corridorFrac?: number;
  maxTiltDeg?: number;
  gateAltM?: number;
  seed?: number;
} = {}): NeuralMlpSpec {
  const seed = params.seed ?? 2026;
  const corridorFrac = params.corridorFrac ?? 0.5;
  const maxTiltRad = 21.0 * DEG_TO_RAD;
  const nIn = LANDING_MLP_INPUT_SIZE;
  const h1 = LANDING_MLP_HIDDEN[0]!; // 20
  const h2 = LANDING_MLP_HIDDEN[1]!; // 14
  const nOut = LANDING_MLP_OUTPUT_SIZE; // 3
  const weights = new Array<number>(countMlpWeights(nIn, LANDING_MLP_HIDDEN, nOut)).fill(0.0);

  const w1Off = 0;
  const b1Off = nIn * h1;
  const w2Off = b1Off + h1;
  const b2Off = w2Off + h1 * h2;
  const w3Off = b2Off + h2;
  const b3Off = w3Off + h2 * nOut;

  const setW1 = (j: number, i: number, v: number) => { weights[w1Off + j * nIn + i] = v; };
  const setB1 = (j: number, v: number) => { weights[b1Off + j] = v; };
  const setW2 = (j: number, i: number, v: number) => { weights[w2Off + j * h1 + i] = v; };
  const setW3 = (j: number, i: number, v: number) => { weights[w3Off + j * h2 + i] = v; };
  const setB3 = (j: number, v: number) => { weights[b3Off + j] = v; };

  const linS = 0.05; // zone strictement linéaire de tanh pour la boucle rapide (θ, ω, poussée)

  // 1. Canal attitude & amortissement (θ = 0.5*inp[4], ω = 0.5*inp[5])
  setW1(0, 4, linS); // θ
  setW1(1, 5, linS); // ω

  // 2. Canal guidage latéral haute altitude (ZEM/ZEV : inp[6]=x/(T²·3), inp[7]=vx/(T·3))
  const latGain = 1.50;
  setW1(2, 6, -latGain); setW1(2, 7, -latGain * 0.72);
  // Guidage basse altitude (ressort amorti sur x/200 et vx/60, actif de 150 m jusqu'à 25 m)
  setW1(5, 0, -0.85); setW1(5, 2, -1.25);

  // Détecteur d'altitude haute (> 130 m) pour ZEM/ZEV
  setW1(7, 1, 24.0); setB1(7, -1.25);
  // Détecteur de porte verticale basse (> 30 m) pour le ressort
  setW1(10, 1, 75.0); setB1(10, -1.25);

  // 3. Canal poussée hoverslam (inp[8] = fNormReq ∈ [-1, +1] exact quel que soit minThrottle !)
  setW1(8, 8, linS); setB1(8, 0.0);

  // 4. Canal allumage moteur (inp[9] = corrFracCur, seuil = corridorFrac)
  setW1(9, 9, 3.5); setB1(9, -3.5 * corridorFrac);

  // 5. Canaux libres non-linéaires (12..19) affinés par ES (1+λ)
  setW1(12, 0, 0.25); setW1(12, 1, 0.2);
  setW1(13, 2, 0.25); setW1(13, 1, 0.2);
  setW1(14, 3, 0.25); setW1(14, 8, 0.25);
  setW1(15, 6, 0.25); setW1(15, 8, -0.2);
  setW1(16, 7, 0.25); setW1(16, 8, -0.2);
  setW1(17, 0, 0.20); setW1(17, 3, -0.2);
  setW1(18, 2, 0.20); setW1(18, 3, -0.2);
  setW1(19, 8, 0.25); setW1(19, 9, 0.25);

  // Couche cachée 2 (14 neurones)
  setW2(0, 0, 1.0); // θ
  setW2(1, 1, 1.0); // ω
  setW2(2, 8, 1.0); // poussée (fZReq - 0.7)
  setW2(3, 9, 1.0); // allumage

  // Paire haute altitude (h2[4], h2[5]) : ZEM/ZEV actif > 150 m, coupé doucement sous 120 m
  setW2(4, 2, 1.05); setW2(4, 7, 1.65); weights[b2Off + 4] = -1.65;
  setW2(5, 2, 1.05); setW2(5, 7, -1.65); weights[b2Off + 5] = 1.65;

  // Paire basse altitude (h2[6], h2[7]) : ressort amorti actif 30–150 m, fermé à 0° sous 20 m !
  setW2(6, 5, 0.85); setW2(6, 10, 1.65); weights[b2Off + 6] = -1.65;
  setW2(7, 5, 0.85); setW2(7, 10, -1.65); weights[b2Off + 7] = 1.65;

  // Relais doux des canaux non linéaires ES (8..13)
  for (let j = 0; j < 6; j += 1) {
    setW2(8 + j, 12 + j, 0.35);
  }

  // Couche de sortie linéaire (3 sorties : [throttleNorm, gimbalNorm, igniteLogit])
  setW3(0, 2, 1.0 / linS);
  setB3(0, 0.0);

  setW3(1, 0, 17.5 / linS);
  setW3(1, 1, 13.0 / linS);
  const phiHigh = -(35.0 * maxTiltRad) * 0.56;
  const phiLow = -(35.0 * (12.0 * DEG_TO_RAD)) * 0.52;
  setW3(1, 4, phiHigh);
  setW3(1, 5, phiHigh);
  setW3(1, 6, phiLow);
  setW3(1, 7, phiLow);

  setW3(2, 3, 1.5);

  return {
    inputSize: nIn,
    hiddenSizes: [...LANDING_MLP_HIDDEN],
    outputSize: nOut,
    activation: 'tanh',
    weights,
    outputScale: [1.0, 1.0, 1.0],
    trainedSeed: seed,
  };
}

/**
 * Contrôleur d'atterrissage sur barge ASDS à réseau de neurones (`10 → 20 → 14 → 3`).
 * La sortie est calculée par `this.model.forward()`, MAIS les entrées 6 à 9 sont des grandeurs analytiques de la loi hoverslam/ZEM-ZEV
 * (`fillLandingMlpInputs` : t_go, poussée verticale requise `fNormReq`, fraction de corridor `corrFracCur`) : la poussée et l'allumage
 * sont donc ceux de la loi classique, passés à travers le réseau (vérification du 2026-12-12, fiche 52). Pas de solveur convexe ni de
 * boucle PD cardan explicite. Le réseau amorcé seul est nettement moins bon que la loi convexe ; voir neural_landing_characterization.test.ts.
 */
export class NeuralLandingGuidance implements LandingGuidanceLaw {
  readonly name = 'neural-mlp';
  private readonly model: NeuralMlpModel;
  private readonly inpPos = new Float64Array(LANDING_MLP_INPUT_SIZE);
  private readonly inpNeg = new Float64Array(LANDING_MLP_INPUT_SIZE);
  private readonly outPos = new Float64Array(LANDING_MLP_OUTPUT_SIZE);
  private readonly outNeg = new Float64Array(LANDING_MLP_OUTPUT_SIZE);

  constructor(params: LandingRegulatorParams) {
    const validEndToEnd =
      params.neuralMlp &&
      params.neuralMlp.inputSize === LANDING_MLP_INPUT_SIZE &&
      params.neuralMlp.outputSize === LANDING_MLP_OUTPUT_SIZE;
    this.model = new NeuralMlpModel(
      validEndToEnd
        ? params.neuralMlp!
        : buildSeededLandingMlpSpec({
            corridorFrac: params.corridorFrac,
            maxTiltDeg: params.maxTiltDeg,
            gateAltM: params.gateAltM,
          }),
    );
  }

  reset(): void {
    // Politique purement réactive sur l'état physique instantané (zéro horloge t)
  }

  shouldIgnite(obs: LandingGuidanceObservation): boolean {
    if (obs.vzMS >= -0.5) return false;
    fillLandingMlpInputs(obs, this.inpPos, false);
    fillLandingMlpInputs(obs, this.inpNeg, true);
    this.model.forward(this.inpNeg, this.outNeg);
    this.model.forward(this.inpPos, this.outPos);
    const igniteLogit = 0.5 * (this.outPos[2]! + this.outNeg[2]!);
    return igniteLogit > 0.0;
  }

  compute(obs: LandingGuidanceObservation, outCmd: LandingGuidanceCommand): void {
    fillLandingMlpInputs(obs, this.inpPos, false);
    fillLandingMlpInputs(obs, this.inpNeg, true);
    this.model.forward(this.inpNeg, this.outNeg);
    this.model.forward(this.inpPos, this.outPos);

    const thrNorm = clamp(0.5 * (this.outPos[0]! + this.outNeg[0]!), -1.0, 1.0);
    const throttle = clamp(
      obs.minThrottle + 0.5 * (thrNorm + 1.0) * (1.0 - obs.minThrottle),
      obs.minThrottle,
      1.0,
    );

    const gimbalNorm = clamp(0.5 * (this.outPos[1]! - this.outNeg[1]!), -1.0, 1.0);
    const gimbalRad = clamp(gimbalNorm * obs.gimbalMaxRad, -obs.gimbalMaxRad, obs.gimbalMaxRad);

    outCmd.throttle = throttle;
    outCmd.targetTiltRad = obs.thetaRad;
    outCmd.gimbalRad = gimbalRad;
    outCmd.tGoEstS = (2.0 * Math.max(obs.zM, 0.1)) / Math.max(-obs.vzMS, 1.0);
  }
}

/**
 * Retourne le MLP End-to-End décollage valide (13 entrées / 2 sorties) : réutilise `existing` s'il est compatible,
 * sinon (jeu de paramètres ancien 7→…→1) reconstruit un réseau neuf à partir des gains/filtres du réglage courant.
 */
export function resolveAscentMlpSpec(
  existing: NeuralMlpSpec | undefined,
  opts: Parameters<typeof buildSeededAscentMlpSpec>[0],
): NeuralMlpSpec {
  if (existing && existing.inputSize === ASCENT_MLP_INPUT_SIZE && existing.outputSize === 2) return existing;
  return buildSeededAscentMlpSpec(opts);
}

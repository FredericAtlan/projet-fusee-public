import { tr } from '@projetfusee/specs';
import {
  type ArtifactNode,
  type AscentRegulatorParams,
  type FirstStageReturnSpec,
  type LandingRegulatorParams,
  type NeuralMlpSpec,
  type PhysicsFlags,
  type PropulsionTableSpec,
  type ReturnPhysicsFlags,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  SeededPrng,
  simulateFullReturn,
  simulateLandingBurn,
} from '@projetfusee/kernel';
import {
  ASCENT_MLP_E_SCALE,
  ASCENT_MLP_INPUT_SIZE,
  ASCENT_MLP_OMEGA_SCALE,
  FLIGHT_STATEFLOW_META,
  LANDING_MLP_INPUT_SIZE,
  LANDING_MLP_OUTPUT_SIZE,
  NeuralLandingGuidance,
  NeuralMlpModel,
  buildSeededAscentMlpSpec,
  buildSeededLandingMlpSpec,
} from '@projetfusee/gnc';
import { evaluateExactMargins17 } from './margins.js';
import { makeFlightGate, type FlightGateVerdict, type FlightMetrics } from './neural_flight_gate.js';
import {
  ASCENT_CALIBRATION_SCENARIOS,
  LANDING_CALIBRATION_SCENARIOS,
  buildVehicleFlexParams,
  evaluateSelectedAscentScenarios,
  evaluateSelectedLandingScenarios,
  type AscentEvaluationSummary,
  type LandingScenarioEval,
} from './calibration_scenarios.js';

export interface NeuralTrainingStep {
  readonly gen: number;
  readonly score: number;
  readonly loss: number;
}

export interface AscentPidVsNeuralComparison {
  readonly pid: {
    readonly passCount: number;
    readonly totalCount: number;
    readonly worstRatio: number;
    readonly lfgmDb: number;
    readonly hfgmDb: number;
    readonly pmDeg: number;
    readonly dmMs: number;
    readonly towerClearanceM?: number;
  };
  readonly neural: {
    readonly passCount: number;
    readonly totalCount: number;
    readonly worstRatio: number;
    readonly lfgmDb: number;
    readonly hfgmDb: number;
    readonly pmDeg: number;
    readonly dmMs: number;
    readonly towerClearanceM?: number;
    readonly eqKpMaxQ: number;
    readonly eqKdMaxQ: number;
  };
}

export interface AscentNeuralBatchResult {
  readonly batchNode: ArtifactNode;
  readonly paramNode: ArtifactNode;
  readonly trainedMlp: NeuralMlpSpec;
  readonly history: readonly NeuralTrainingStep[];
  readonly neuralSummary: AscentEvaluationSummary;
  readonly pidSummary: AscentEvaluationSummary;
  readonly comparison: AscentPidVsNeuralComparison;
  /** Garde de vol 6-DOF de l'ES (fiche 57) : vol de référence du PID, verdicts de la graine et du réseau retenu, candidats refusés. */
  readonly flightGate?: { readonly pidReference: FlightMetrics; readonly seed: FlightGateVerdict; readonly trained: FlightGateVerdict; readonly rejected: number };
}

function summarizeAscent(sum: AscentEvaluationSummary) {
  const m = sum.spectrum.margins;
  const tw = sum.results.find((r) => r.towerClearanceM !== undefined)?.towerClearanceM;
  return {
    passCount: sum.passCount,
    totalCount: sum.totalCount,
    worstRatio: sum.worstMinMarginRatio,
    lfgmDb: m.lfgmDb,
    hfgmDb: m.hfgmDb,
    pmDeg: m.phaseMarginDeg,
    dmMs: m.delayMarginMs,
    towerClearanceM: tw,
  };
}

/**
 * Entraîne un régulateur Réseau de Neurones (MLP 13→16→10→2, 100 % headless et déterministe)
 * sur EXACTEMENT les mêmes scénarios Décollage cochés que le batch PID, par stratégie évolutionnaire (1+λ).
 */
export function trainAscentNeuralBatch(
  vehicle: VehicleSpec,
  propTable: PropulsionTableSpec,
  flags: PhysicsFlags,
  currentParams: AscentRegulatorParams,
  selectedScenarioIds: readonly string[],
  parentArtifactId: string,
  vehicleArtifactId: 'veh-falcon9-b5' | 'veh-generique-n2',
  opts: { generations?: number; population?: number; seed?: number; flightGate?: boolean } = {},
): AscentNeuralBatchResult {
  const isF9 = vehicleArtifactId === 'veh-falcon9-b5';
  const generations = opts.generations ?? 16;
  const popSize = opts.population ?? 7;
  const seed = opts.seed ?? 2026;
  const prng = new SeededPrng(seed);

  const activeScenarios = ASCENT_CALIBRATION_SCENARIOS.filter((s) => selectedScenarioIds.includes(s.id));
  const list = activeScenarios.length > 0 ? activeScenarios : [ASCENT_CALIBRATION_SCENARIOS[0]!];

  const validSeed =
    currentParams.neuralMlp &&
    currentParams.neuralMlp.inputSize === ASCENT_MLP_INPUT_SIZE &&
    currentParams.neuralMlp.outputSize === 2;
  const baseSeedSpec = validSeed
    ? currentParams.neuralMlp!
    : buildSeededAscentMlpSpec({
        kp: currentParams.kp,
        kd: currentParams.kd,
        ki: currentParams.ki ?? 0.08,
        betaMaxDeg: currentParams.betaMaxDeg,
        notchF0Hz: isF9 ? Math.max(currentParams.notchF0Hz, 2.45) : currentParams.notchF0Hz,
        notchZetaNum: currentParams.notchZetaNum,
        notchZetaDen: Math.max(currentParams.notchZetaDen, 1.25),
        throttleMin: currentParams.throttleMin,
        qBucketStartPa: currentParams.qBucketStartPa,
        qLimitPa: currentParams.qLimitPa,
        seed,
      });

  // Pré-calcul des plantes 17 états correspondant aux scénarios cochés (rapide et exact)
  const betaLimitDeg = currentParams.betaMaxDeg || 8.0;
  const emaParams = flags.emaActuator5thOrder
    ? { ...DEFAULT_EMA_PARAMS, betaMaxRad: (betaLimitDeg * Math.PI) / 180 }
    : { ...DEFAULT_EMA_PARAMS, betaMaxRad: (betaLimitDeg * Math.PI) / 180, iMax: 999, kS: DEFAULT_EMA_PARAMS.kS * 6 };
  const ema = new EmaActuator5thOrder(emaParams);
  const nomFlex = buildVehicleFlexParams(vehicle, propTable, flags);
  const scenarioRockets = list.map((sc) => {
    const cfg = sc.ascentCfg!;
    const flex = {
      ...nomFlex,
      freqModesHz: [nomFlex.freqModesHz[0] * cfg.f1Scale, nomFlex.freqModesHz[1]] as const,
      psiImu: [nomFlex.psiImu[0] * cfg.psiImuScale, nomFlex.psiImu[1] * cfg.psiImuScale] as const,
      qDynPa: nomFlex.qDynPa * cfg.qDynScale,
    };
    return {
      sc,
      rocket: new CoupledFlexibleRocket(flex, {
        distributedAeroFlex: flags.distributedAeroFlex && flags.flexBending3D,
      }),
    };
  });

  const scaleKp = isF9 ? 5.5 : 1.0;
  const scaleKd = isF9 ? 4.5 : 1.0;
  const delayBaseMs = currentParams.calcDelayMs ?? 15;
  const f1TargetHz = nomFlex.freqModesHz[0];
  // Points d'équilibre End-to-End (13 entrées : [e, ω, ∫e, e1, e2, ω1, ω2, u1, u2, q, M, ln μ_c, Stateflow])
  const trimMaxQ = new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1.0, 0.25, 0.0, FLIGHT_STATEFLOW_META.MAX_Q_TRANSONIC.neuralCode]);
  const trimTower = new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0.01, 0.02, 0.0, FLIGHT_STATEFLOW_META.TOWER_CLEAR.neuralCode]);
  const trimHighMu = new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0.15, 0.85, 0.85, FLIGHT_STATEFLOW_META.SUPERSONIC_ASCENT.neuralCode]);
  const thrProbeOut = new Float64Array(2);

  const evalCandidate = (weights: number[]): { score: number; loss: number; kpMaxQ: number; kdMaxQ: number } => {
    const spec: NeuralMlpSpec = { ...baseSeedSpec, weights };
    const model = new NeuralMlpModel(spec);
    const linMaxQ = model.linearizePitchLoop(trimMaxQ, ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, 1e-4, f1TargetHz);
    const linTower = model.linearizePitchLoop(trimTower, ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, 1e-4, f1TargetHz);
    const linHighMu = model.linearizePitchLoop(trimHighMu, ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, 1e-4, f1TargetHz);

    // Gardes physiques strictes : stabilité de Jury du filtre IIR interne + réjection modale f₁ (|H(jω₁)| < 0,22)
    if (
      !linMaxQ.juryStable ||
      !linTower.juryStable ||
      !linHighMu.juryStable ||
      linMaxQ.notchAttenAtF1 > 0.22 ||
      linTower.notchAttenAtF1 > 0.22 ||
      linHighMu.notchAttenAtF1 > 0.22 ||
      linMaxQ.kpEq <= 0.2 ||
      linMaxQ.kdEq <= 0.15 ||
      linTower.kpEq <= 0.2 ||
      linTower.kdEq <= 0.15 ||
      linHighMu.kpEq <= 0.1 ||
      linHighMu.kdEq <= 0.1
    ) {
      return { score: 0.0, loss: 10.0, kpMaxQ: linMaxQ.kpEq, kdMaxQ: linMaxQ.kdEq };
    }
    if (linMaxQ.kpEq > (isF9 ? 10.0 : 3.2) || linMaxQ.kdEq > (isF9 ? 8.5 : 2.5)) {
      return { score: 0.05, loss: 8.0, kpMaxQ: linMaxQ.kpEq, kdMaxQ: linMaxQ.kdEq };
    }

    const kpLin = linMaxQ.kpEq / scaleKp;
    const kdLin = linMaxQ.kdEq / scaleKd;
    let minRatio = Infinity;
    let meanRatio = 0;

    for (const { sc, rocket } of scenarioRockets) {
      const cfg = sc.ascentCfg!;
      const m = evaluateExactMargins17(
        rocket,
        ema,
        {
          kp: kpLin,
          kd: kdLin,
          notchF0Hz: currentParams.notchF0Hz,
          notchZetaNum: currentParams.notchZetaNum,
          notchZetaDen: currentParams.notchZetaDen,
        },
        currentParams.useNotch,
      );
      if (!m.stable) {
        return { score: 0.02, loss: 9.0, kpMaxQ: linMaxQ.kpEq, kdMaxQ: linMaxQ.kdEq };
      }
      const dmEff = Math.max(0, m.delayMarginMs - (delayBaseMs + cfg.extraDelayMs));
      const r = Math.min(m.lfgmDb / 6.0, m.hfgmDb / 6.0, m.phaseMarginDeg / 30.0, dmEff / 100.0);
      minRatio = Math.min(minRatio, r);
      meanRatio += r;
    }
    meanRatio /= Math.max(scenarioRockets.length, 1);

    // Bonus physiques End-to-End :
    // 1. Gain plus ferme au pas de tir qu'à Max-Q
    // 2. Autorité μ_c haute en supersonique → gain réduit automatiquement par le réseau (linHighMu < linMaxQ)
    // 3. Creux de poussée Max-Q appris sur la sortie 2 (thrMaxQ < thrTower)
    const towerBonus = linTower.kpEq >= linMaxQ.kpEq * 0.92 ? 0.04 : -0.04;
    const muAdaptBonus = linHighMu.kpEq < linMaxQ.kpEq * 0.92 ? 0.05 : -0.05;
    model.forward(trimTower, thrProbeOut);
    const thrPad = thrProbeOut[1]!;
    model.forward(trimMaxQ, thrProbeOut);
    const thrMaxQ = thrProbeOut[1]!;
    const bucketBonus = thrPad > 0.6 && thrMaxQ < thrPad - 0.15 ? 0.04 : -0.04;
    let l2 = 0;
    for (const w of weights) l2 += w * w;
    const regPen = 1e-4 * (l2 / weights.length);

    const score = Math.max(0, minRatio + 0.12 * meanRatio + towerBonus + muAdaptBonus + bucketBonus - regPen);
    const loss = Math.max(0, 3.0 - score);
    return { score, loss, kpMaxQ: linMaxQ.kpEq, kdMaxQ: linMaxQ.kdEq };
  };

  // Garde de vol (désactivable : opts.flightGate = false) : un candidat n'est accepté que s'il vole en 6-DOF complet (voir neural_flight_gate.ts)
  const gate = opts.flightGate === false ? null : makeFlightGate(vehicle, propTable, flags, currentParams);
  const seedVerdict = gate ? gate.evaluate(baseSeedSpec) : null;
  let rejectedByGate = 0;
  let bestW = [...baseSeedSpec.weights];
  let bestEval = evalCandidate(bestW);
  const history: NeuralTrainingStep[] = [{ gen: 0, score: Number(bestEval.score.toFixed(3)), loss: Number(bestEval.loss.toFixed(3)) }];

  let sigma = 0.014;
  // Indices de la couche de sortie : w3(0,3) encode la rétroaction IIR exacte — on ne la bruite pas hors-bande
  const outLayerStart = baseSeedSpec.weights.length - (10 * 2 + 2);
  const iirOutIdx = outLayerStart + 3;
  // Poids GELÉS (vérification du 2026-12-12, fiche 53) : ceux qui portent le coupe-bande et la récurrence IIR (neurones cachés 0..7 de la couche 1, neurones 0..3 et 6 de la
  // couche 2, sortie (0,6)). Le gain DC du réseau vaut (somme du numérateur ≈ 0,0035)/(1 − p1 − p2 ≈ 0,0035) : une perturbation de 7·10⁻⁴ d'un seul de ces poids
  // casse les gardes (Jury, gain, atténuation) ; avec eux libres, AUCUN candidat n'était jamais accepté (0 poids modifié sur 416, quelle que soit la graine).
  const frozen = new Uint8Array(baseSeedSpec.weights.length);
  const nInA = ASCENT_MLP_INPUT_SIZE;
  for (let i = 0; i < 8 * nInA; i += 1) frozen[i] = 1; // W1, neurones 0..7
  for (let j = 0; j < 8; j += 1) frozen[nInA * 16 + j] = 1; // b1, neurones 0..7
  const w2Off = nInA * 16 + 16;
  for (const j of [0, 1, 2, 3, 6]) for (let i = 0; i < 16; i += 1) frozen[w2Off + j * 16 + i] = 1; // W2, neurones 0..3 et 6
  frozen[outLayerStart + 6] = 1;
  // Neurones 8..11 : copies du numérateur du coupe-bande (colonnes e, ω et leurs retards 0, 1, 3, 4, 5, 6) multipliées par 0,03 en sortie. Les muter retire le zéro à f₁ de ces
  // voies : en vol souple (6-DOF, flexion 3D) le réseau entraîné divergeait (α jusqu'à 150°, 7 cas dispersés sur 8) alors que toutes les marges linéaires étaient « bonnes ».
  for (let j = 8; j < 12; j += 1) for (const c of [0, 1, 3, 4, 5, 6]) frozen[j * nInA + c] = 1;
  for (let g = 1; g <= generations; g += 1) {
    let improved = false;
    for (let k = 0; k < popSize; k += 1) {
      const cand = bestW.map((w, idx) => {
        if (idx === iirOutIdx || frozen[idx]) return w;
        const scale = idx >= outLayerStart ? 1.0 : 0.05;
        return w + prng.nextGaussian() * sigma * scale;
      });
      const ev = evalCandidate(cand);
      if (ev.score > bestEval.score) {
        if (gate && !gate.evaluate({ ...baseSeedSpec, weights: cand }).pass) {
          rejectedByGate += 1;
          continue;
        }
        bestW = cand;
        bestEval = ev;
        improved = true;
      }
    }
    // Adaptation règle 1/5e de Rechenberg
    sigma = improved ? Math.min(0.06, sigma * 1.15) : Math.max(0.004, sigma * 0.84);
    history.push({
      gen: g,
      score: Number(bestEval.score.toFixed(3)),
      loss: Number(bestEval.loss.toFixed(3)),
    });
  }

  const trainedMlp: NeuralMlpSpec = {
    ...baseSeedSpec,
    weights: bestW.map((w) => Number(w.toFixed(6))),
    trainingHistory: history,
    trainedSeed: seed,
    trainedScenarios: list.map((s) => s.id),
  };

  const neuralParams: AscentRegulatorParams = {
    ...currentParams,
    controlArchitecture: 'neural_mlp',
    stateflowEnabled: true,
    authorityGainScheduling: currentParams.authorityGainScheduling !== false,
    neuralMlp: trainedMlp,
    distributedAeroFlex: flags.distributedAeroFlex,
  };
  const pidParams: AscentRegulatorParams = {
    ...currentParams,
    controlArchitecture: currentParams.gainScheduleEnabled ? 'pid_scheduled_notch' : 'pd_notch',
  };

  const neuralSummary = evaluateSelectedAscentScenarios(vehicle, propTable, flags, neuralParams, selectedScenarioIds);
  const pidSummary = evaluateSelectedAscentScenarios(vehicle, propTable, flags, pidParams, selectedScenarioIds);

  const comparison: AscentPidVsNeuralComparison = {
    pid: summarizeAscent(pidSummary),
    neural: {
      ...summarizeAscent(neuralSummary),
      eqKpMaxQ: Number(bestEval.kpMaxQ.toFixed(2)),
      eqKdMaxQ: Number(bestEval.kdMaxQ.toFixed(2)),
    },
  };

  const nowTag = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
  const batchId = `batch-nn-asc-${nowTag}`;
  const paramId = `param-nn-asc-${nowTag}`;
  const createdAtIso = new Date().toISOString();
  const status =
    neuralSummary.passCount === neuralSummary.totalCount
      ? 'pass'
      : neuralSummary.spectrum.margins.stable
        ? 'warn'
        : 'fail';

  const batchNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: batchId,
    kind: 'batch_campaign',
    label: tr(`Batch MLP Décollage (${list.length} scénarios · ${generations} gén.)`, `MLP liftoff batch (${list.length} scenarios · ${generations} gen.)`),
    status,
    parentIds: [parentArtifactId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Entraînement ES (1+${popSize}) × ${generations} gén. sur ${list.map((s) => s.id).join(', ')} (MLP ${baseSeedSpec.inputSize}→${baseSeedSpec.hiddenSizes.join('→')}→${baseSeedSpec.outputSize}, graine ${seed})`, `ES training (1+${popSize}) × ${generations} gen. on ${list.map((s) => s.id).join(', ')} (MLP ${baseSeedSpec.inputSize}→${baseSeedSpec.hiddenSizes.join('→')}→${baseSeedSpec.outputSize}, seed ${seed})`),
    },
    metrics: {
      architecture: 'neural_mlp',
      scenarios: list.length,
      generations,
      weights: trainedMlp.weights.length,
      passCount: `${neuralSummary.passCount}/${neuralSummary.totalCount}`,
      eqKpMaxQ: Number(bestEval.kpMaxQ.toFixed(2)),
      eqKdMaxQ: Number(bestEval.kdMaxQ.toFixed(2)),
      worstRatio: Number(neuralSummary.worstMinMarginRatio.toFixed(2)),
    },
  };

  const paramNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: paramId,
    kind: 'param_set',
    label: tr(`Réseau Neurones MLP (${isF9 ? 'Falcon 9' : 'Micro-N2'} · ${neuralSummary.passCount}/${neuralSummary.totalCount} · r=${neuralSummary.worstMinMarginRatio.toFixed(2)})`, `Neural network MLP (${isF9 ? 'Falcon 9' : 'Micro-N2'} · ${neuralSummary.passCount}/${neuralSummary.totalCount} · r=${neuralSummary.worstMinMarginRatio.toFixed(2)})`),
    status,
    parentIds: [batchId],
    vehicleId: vehicleArtifactId,
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Politique MLP Stateflow calibrée sur ${list.length} scénario(s) depuis ${batchId}`, `Stateflow MLP policy calibrated on ${list.length} scenario(s) from ${batchId}`),
    },
    metrics: {
      architecture: 'neural_mlp',
      weights: trainedMlp.weights.length,
      eqKpMaxQ: Number(bestEval.kpMaxQ.toFixed(2)),
      eqKdMaxQ: Number(bestEval.kdMaxQ.toFixed(2)),
      notchF0Hz: currentParams.notchF0Hz,
    },
    params: neuralParams,
  };

  const flightGate =
    gate && seedVerdict
      ? { pidReference: gate.reference, seed: seedVerdict, trained: gate.evaluate(trainedMlp), rejected: rejectedByGate }
      : undefined;
  return { batchNode, paramNode, trainedMlp, history, neuralSummary, pidSummary, comparison, flightGate };
}

export interface LandingNeuralBatchResult {
  readonly batchNode: ArtifactNode;
  readonly paramNode: ArtifactNode;
  readonly trainedMlp: NeuralMlpSpec;
  readonly history: readonly NeuralTrainingStep[];
  readonly neuralResults: readonly LandingScenarioEval[];
  readonly convexResults: readonly LandingScenarioEval[];
  /** Garde de validation (fiche 58) : score de la graine et du réseau retenu sur 16 dispersions tenues à l'écart de l'entraînement, candidats refusés. */
  readonly validationGuard?: { readonly seedScore: number; readonly trainedScore: number; readonly rejected: number };
}

/**
 * Entraîne le Réseau de Neurones MLP (10→20→14→3) d'atterrissage barge ASDS sur EXACTEMENT les mêmes
 * scénarios Retour cochés que les lois classiques (1D, Ressort, Convexe).
 */
/** Réglage par défaut de l'ES d'atterrissage (fiche 58). */
export const LANDING_ES_DEFAULTS = { generations: 30, population: 8 } as const;

export function trainLandingNeuralBatch(
  retSpec: FirstStageReturnSpec,
  returnFlags: ReturnPhysicsFlags,
  currentParams: LandingRegulatorParams,
  selectedScenarioIds: readonly string[],
  parentArtifactId: string,
  opts: { generations?: number; population?: number; seed?: number; validationGuard?: boolean } = {},
): LandingNeuralBatchResult {
  // Réglage par défaut 30×8 (fiche 58 : moyenne 36,3/40 hors entraînement avec la garde de validation, contre 31,8 à 6×4 ; 13–17 s)
  const generations = opts.generations ?? LANDING_ES_DEFAULTS.generations;
  const popSize = opts.population ?? LANDING_ES_DEFAULTS.population;
  const seed = opts.seed ?? 2026;
  const prng = new SeededPrng(seed);

  const chosen = LANDING_CALIBRATION_SCENARIOS.filter((s) => selectedScenarioIds.includes(s.id));
  const list = chosen.length > 0 ? chosen : [LANDING_CALIBRATION_SCENARIOS[0]!];
  const validLandSeed =
    currentParams.neuralMlp &&
    currentParams.neuralMlp.inputSize === LANDING_MLP_INPUT_SIZE &&
    currentParams.neuralMlp.outputSize === LANDING_MLP_OUTPUT_SIZE;
  const baseSeedSpec = validLandSeed
    ? currentParams.neuralMlp!
    : buildSeededLandingMlpSpec({
        corridorFrac: currentParams.corridorFrac,
        maxTiltDeg: currentParams.maxTiltDeg,
        gateAltM: Math.max(currentParams.gateAltM, 130),
        seed,
      });

  // Optimisation ES (1+λ) directement en boucle fermée sur le MLP End-to-End 10→20→14→3 (559 poids) :
  // exécute le MLP 100 % autonome dans simulateLandingBurn / simulateFullReturn !
  const evalLandingWeights = (weights: number[]): { score: number; loss: number; passCount: number } => {
    const spec: NeuralMlpSpec = { ...baseSeedSpec, weights };
    const law = new NeuralLandingGuidance({ ...currentParams, guidanceLaw: 'neural-mlp', neuralMlp: spec });
    let passCount = 0;
    let totalErr = 0;

    for (const sc of list) {
      const cfg = sc.landingCfg!;
      const res = cfg.fullReturn
        ? simulateFullReturn(retSpec, law, {
            windHorizontalMS: cfg.windHorizontalMS,
            massErrorFrac: cfg.massErrorFrac,
            thrustErrorFrac: cfg.thrustErrorFrac,
            dtS: 0.05,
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
      if (res.outcome === 'pose') passCount += 1;
      totalErr +=
        Math.min(Math.abs(res.xContactM) / 25.0, 5.0) +
        Math.min(Math.abs(res.vContactMS) / 3.0, 4.0) * 0.6 +
        Math.min(Math.abs(res.tiltContactDeg) / 5.0, 4.0) * 0.5 +
        (res.outcome === 'pose' ? 0.0 : 3.5);
    }

    const meanErr = totalErr / Math.max(list.length, 1);
    const score = passCount / Math.max(list.length, 1) + 1.0 / (1.0 + meanErr);
    return { score, loss: meanErr, passCount };
  };

  // Garde de validation (fiche 58) : 16 dispersions FIXES (x₀ ±250 m, vent ±12 m/s, masse ±8 %, poussée ±3 % ; générateur congruentiel de graine 777, distinct de celui des 40 cas
  // d'évaluation de la fiche 52) qui ne servent PAS à l'entraînement. Un candidat n'est accepté que si son score d'entraînement monte ET que son score de validation (même formule)
  // ne baisse pas : arrêt anticipé contre le surapprentissage (30×8 : 4/4 à l'entraînement, 33/40 hors entraînement).
  const useGuard = opts.validationGuard !== false;
  const guardCases = (() => {
    let x = 777;
    const r = () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296;
    return Array.from({ length: 16 }, () => ({ x0M: -250 + 500 * r(), windHorizontalMS: -12 + 24 * r(), massErrorFrac: -0.08 + 0.16 * r(), thrustErrorFrac: -0.03 + 0.06 * r() }));
  })();
  const evalGuard = (weights: number[]): number => {
    const law = new NeuralLandingGuidance({ ...currentParams, guidanceLaw: 'neural-mlp', neuralMlp: { ...baseSeedSpec, weights } });
    let pass = 0;
    let err = 0;
    for (const c of guardCases) {
      const res = simulateLandingBurn(retSpec, law, { ...c, enableMassEstimator: returnFlags.enableMassEstimator });
      if (res.outcome === 'pose') pass += 1;
      err += Math.min(Math.abs(res.xContactM) / 25.0, 5.0) + Math.min(Math.abs(res.vContactMS) / 3.0, 4.0) * 0.6 + Math.min(Math.abs(res.tiltContactDeg) / 5.0, 4.0) * 0.5 + (res.outcome === 'pose' ? 0.0 : 3.5);
    }
    return pass / guardCases.length + 1.0 / (1.0 + err / guardCases.length);
  };
  let bestGuard = useGuard ? evalGuard([...baseSeedSpec.weights]) : 0;
  const seedGuard = bestGuard;
  let rejectedByGuard = 0;

  let bestW = [...baseSeedSpec.weights];
  let bestEv = evalLandingWeights(bestW);
  const history: NeuralTrainingStep[] = [{ gen: 0, score: Number(bestEv.score.toFixed(3)), loss: Number(bestEv.loss.toFixed(3)) }];

  // Mutation sélective : affine les canaux non linéaires & la couche de sortie sans casser la zone linéaire rapide
  const outStart = baseSeedSpec.weights.length - (14 * 3 + 3);
  let sigma = 0.015;
  for (let g = 1; g <= generations; g += 1) {
    let improved = false;
    for (let k = 0; k < popSize; k += 1) {
      const cand = bestW.map((w, idx) => {
        const sc = idx >= outStart ? 1.0 : 0.08;
        return w + prng.nextGaussian() * sigma * sc;
      });
      const ev = evalLandingWeights(cand);
      if (ev.score > bestEv.score) {
        if (useGuard) {
          const gs = evalGuard(cand);
          if (gs < bestGuard) {
            rejectedByGuard += 1;
            continue;
          }
          bestGuard = gs;
        }
        bestW = cand;
        bestEv = ev;
        improved = true;
      }
    }
    sigma = improved ? Math.min(0.05, sigma * 1.12) : Math.max(0.004, sigma * 0.85);
    history.push({ gen: g, score: Number(bestEv.score.toFixed(3)), loss: Number(bestEv.loss.toFixed(3)) });
  }

  const trainedMlp: NeuralMlpSpec = {
    ...baseSeedSpec,
    weights: bestW.map((w) => Number(w.toFixed(6))),
    trainingHistory: history,
    trainedSeed: seed,
    trainedScenarios: list.map((s) => s.id),
  };
  const neuralParams: LandingRegulatorParams = {
    ...currentParams,
    guidanceLaw: 'neural-mlp',
    neuralMlp: trainedMlp,
  };

  const neuralResults = evaluateSelectedLandingScenarios(retSpec, returnFlags, neuralParams, selectedScenarioIds);
  const convexResults = evaluateSelectedLandingScenarios(
    retSpec,
    returnFlags,
    { ...currentParams, guidanceLaw: 'convex-free-tf' },
    selectedScenarioIds,
  );
  const passCount = neuralResults.filter((r) => r.status === 'pass').length;
  const worstX = Math.max(0, ...neuralResults.map((r) => Math.abs(r.xContactM)));

  const nowTag = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
  const batchId = `batch-nn-ret-${nowTag}`;
  const paramId = `param-nn-ret-${nowTag}`;
  const createdAtIso = new Date().toISOString();
  const status = passCount === neuralResults.length ? 'pass' : passCount > 0 ? 'warn' : 'fail';

  const batchNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: batchId,
    kind: 'batch_campaign',
    label: tr(`Batch MLP Retour F9 (${list.length} scénarios · ${passCount}/${list.length} posés)`, `MLP F9 return batch (${list.length} scenarios · ${passCount}/${list.length} landed)`),
    status,
    parentIds: [parentArtifactId],
    vehicleId: 'veh-falcon9-b5',
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Entraînement MLP ${baseSeedSpec.inputSize}→${baseSeedSpec.hiddenSizes.join('→')}→${baseSeedSpec.outputSize} (${generations} gén.) sur ${list.map((s) => s.id).join(', ')}`, `MLP training ${baseSeedSpec.inputSize}→${baseSeedSpec.hiddenSizes.join('→')}→${baseSeedSpec.outputSize} (${generations} gen.) on ${list.map((s) => s.id).join(', ')}`),
    },
    metrics: {
      guidanceLaw: 'neural-mlp',
      scenarios: list.length,
      generations,
      passRate: `${passCount}/${list.length}`,
      worstXErrM: Number(worstX.toFixed(2)),
    },
  };

  const paramNode: ArtifactNode = {
    schemaVersion: '1.0',
    id: paramId,
    kind: 'param_set',
    label: tr(`Retour Réseau Neurones MLP (${passCount}/${list.length} posés · pire |x|=${worstX.toFixed(1)}m)`, `Neural network MLP return (${passCount}/${list.length} landed · worst |x|=${worstX.toFixed(1)}m)`),
    status,
    parentIds: [batchId],
    vehicleId: 'veh-falcon9-b5',
    provenance: {
      createdAtIso,
      createdBy: 'ui_batch',
      originNote: tr(`Politique MLP barge entraînée depuis ${batchId}`, `Barge MLP policy trained from ${batchId}`),
    },
    metrics: {
      guidanceLaw: 'neural-mlp',
      passRate: `${passCount}/${list.length}`,
      worstXErrM: Number(worstX.toFixed(2)),
    },
    params: neuralParams,
  };

  return { batchNode, paramNode, trainedMlp, history, neuralResults, convexResults, validationGuard: useGuard ? { seedScore: seedGuard, trainedScore: bestGuard, rejected: rejectedByGuard } : undefined };
}

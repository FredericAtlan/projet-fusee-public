/**
 * Contrats typés de traçabilité des artefacts (véhicules, campagnes batch de précalcul,
 * jeux de paramètres régulateur, runs de simulation) et validation du graphe DAG.
 * 100 % headless, utilisable identiquement sous Node (CLI) et dans le navigateur.
 */

import { tr } from './i18n.js';
import type { PhysicsFlags } from './types.js';

export type ArtifactKind = 'vehicle' | 'study_case' | 'batch_campaign' | 'param_set' | 'sim_run';

export type ArtifactStatus = 'verified' | 'pass' | 'warn' | 'fail' | 'draft';

export interface ReturnPhysicsFlags {
  readonly enableRetroScreening: boolean;
  readonly enableGridFinTransonicLoss: boolean;
  readonly enableMassEstimator: boolean;
}

export interface StudyCasePayload {
  readonly vehicleId: 'veh-falcon9-b5' | 'veh-generique-n2';
  readonly description: string;
  readonly physicsFlags: PhysicsFlags;
  readonly returnPhysicsFlags: ReturnPhysicsFlags;
  readonly defaultAscentParamId?: string;
  readonly defaultLandingParamId?: string;
}

export type FlightStateflowId =
  | 'ON_PAD'
  | 'TOWER_CLEAR'
  | 'SUBSONIC_ASCENT'
  | 'MAX_Q_TRANSONIC'
  | 'SUPERSONIC_ASCENT'
  | 'EXOATM_COAST'
  | 'ENTRY_DESCENT'
  | 'TERMINAL_LANDING'
  | 'TOUCHDOWN';

export interface NeuralMlpSpec {
  readonly inputSize: number;
  readonly hiddenSizes: readonly number[];
  readonly outputSize: number;
  readonly activation: 'tanh';
  /** Poids plats couche par couche [W0, b0, W1, b1, ...]. */
  readonly weights: readonly number[];
  /** Échelle physique appliquée à la sortie bornée tanh [-1, +1]. */
  readonly outputScale: readonly number[];
  /** Courbe d'apprentissage (score et coût par génération) affichée en 2c. */
  readonly trainingHistory?: readonly { readonly gen: number; readonly score: number; readonly loss: number }[];
  readonly trainedSeed?: number;
  readonly trainedScenarios?: readonly string[];
}

export interface GainSchedulePoint {
  readonly phase: string;
  /** État Stateflow physique associé à ce point de cartographie (indépendant du temps t). */
  readonly stateflowState?: FlightStateflowId;
  readonly tS: number;
  readonly qDynKpa: number;
  readonly mach: number;
  readonly kp: number;
  readonly kd: number;
  readonly ki: number;
  readonly notchF0Hz: number;
}

export type AscentControlArchitecture = 'pd_notch' | 'pid_scheduled_notch' | 'pad_drift_blend' | 'neural_mlp';

export interface AscentRegulatorParams {
  readonly domain: 'ascent';
  readonly kp: number;
  readonly kd: number;
  readonly ki?: number;
  readonly integralLimitRad?: number;
  readonly calcDelayMs?: number;
  readonly betaMaxDeg: number;
  readonly gimbalRateMaxDegS?: number;
  readonly tKickS: number;
  readonly kickDeg: number;
  readonly kickDurationS: number;
  readonly qBucketStartPa: number;
  readonly qLimitPa: number;
  readonly throttleMin: number;
  readonly tBucketEndS: number;
  readonly notchF0Hz: number;
  readonly notchZetaNum: number;
  readonly notchZetaDen: number;
  readonly useNotch: boolean;
  readonly distributedAeroFlex: boolean;
  readonly controlArchitecture?: AscentControlArchitecture;
  readonly gainScheduleEnabled?: boolean;
  readonly gainSchedule?: readonly GainSchedulePoint[];
  /** Pilotage piloté par l'automate physique Stateflow (sans dépendance temporelle t). */
  readonly stateflowEnabled?: boolean;
  /** Adaptation physique continue des gains par autorité TVC μ_c(t) = T·l_g(m)/I_yy(m). */
  readonly authorityGainScheduling?: boolean;
  /** Guide sur la vitesse par rapport à l'air (vitesse sol − vent) : réduit l'incidence par vent fort (fiche 86). */
  readonly airRelativeGuidance?: boolean;
  /** Politique Réseau de Neurones (MLP) calibrée par batch (utilisée si controlArchitecture === 'neural_mlp'). */
  readonly neuralMlp?: NeuralMlpSpec;
}

export interface LandingRegulatorParams {
  readonly domain: 'landing';
  readonly guidanceLaw: 'hoverslam-1d-vertical' | 'closed-form-spring' | 'convex-free-tf' | 'neural-mlp';
  readonly corridorFrac: number;
  readonly wLat: number;
  readonly zetaLat: number;
  readonly maxTiltDeg: number;
  readonly gateAltM: number;
  readonly lateralLeadS: number;
  readonly replanPeriodS: number;
  /** Politique Réseau de Neurones (MLP) calibrée par batch pour l'atterrissage barge ASDS. */
  readonly neuralMlp?: NeuralMlpSpec;
}

export type RegulatorParamPayload = AscentRegulatorParams | LandingRegulatorParams;

export interface ArtifactProvenance {
  readonly createdAtIso: string;
  readonly createdBy: 'cli' | 'ui_batch' | 'ui_live_edit' | 'ui_run' | 'seed';
  readonly originNote: string;
  readonly command?: string;
}

export interface ArtifactNode {
  readonly schemaVersion: '1.0';
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly label: string;
  readonly status: ArtifactStatus;
  /** IDs des artefacts parents (ex. véhicule -> batch -> param_set -> sim_run, ou param_set v1 -> v2). */
  readonly parentIds: readonly string[];
  readonly vehicleId?: string;
  readonly provenance: ArtifactProvenance;
  /** Résumé clé/valeur affiché dans le graphe et les cartes. */
  readonly metrics: Readonly<Record<string, number | string | boolean>>;
  /** Charge utile spécifique : cas d'étude, jeu de paramètres régulateur ou configuration run. */
  readonly study?: StudyCasePayload;
  readonly params?: RegulatorParamPayload;
  readonly scenario?: Readonly<Record<string, number | string | boolean>>;
}

export interface ArtifactGraphValidation {
  readonly ok: boolean;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly issues: readonly string[];
  /** Profondeur topologique par nœud (0 = racine, 1 = dérivé de racine, etc.) pour la mise en page DAG. */
  readonly depths: Readonly<Record<string, number>>;
}

/**
 * Vérifie l'intégrité du graphe de traçabilité : IDs uniques, parents existants, absence de cycle,
 * et calcule la profondeur topologique de chaque artefact.
 */
export function validateArtifactGraph(nodes: readonly ArtifactNode[]): ArtifactGraphValidation {
  const issues: string[] = [];
  const byId = new Map<string, ArtifactNode>();
  for (const n of nodes) {
    if (!n.id || !/^[a-zA-Z0-9._-]+$/.test(n.id)) {
      issues.push(tr(`ID d'artefact invalide : "${n.id}"`, `Invalid artifact ID: "${n.id}"`));
    }
    if (byId.has(n.id)) {
      issues.push(tr(`ID d'artefact en double : "${n.id}"`, `Duplicate artifact ID: "${n.id}"`));
    }
    byId.set(n.id, n);
  }

  let edgeCount = 0;
  for (const n of nodes) {
    for (const pid of n.parentIds) {
      edgeCount += 1;
      if (!byId.has(pid)) {
        issues.push(tr(`Artefact "${n.id}" référence un parent introuvable : "${pid}"`, `Artifact "${n.id}" references a missing parent: "${pid}"`));
      }
    }
  }

  // Détection de cycle + calcul de profondeur topologique
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const depths: Record<string, number> = {};

  const visit = (id: string): number => {
    const st = state.get(id) ?? 0;
    if (st === 1) {
      issues.push(tr(`Cycle détecté dans le graphe de traçabilité autour de "${id}"`, `Cycle detected in the traceability graph around "${id}"`));
      return 0;
    }
    if (st === 2) return depths[id] ?? 0;
    state.set(id, 1);
    const node = byId.get(id);
    let maxParent = -1;
    if (node) {
      for (const pid of node.parentIds) {
        if (byId.has(pid)) {
          maxParent = Math.max(maxParent, visit(pid));
        }
      }
    }
    const d = maxParent + 1;
    depths[id] = d;
    state.set(id, 2);
    return d;
  };

  for (const n of nodes) {
    visit(n.id);
  }

  return {
    ok: issues.length === 0,
    nodeCount: nodes.length,
    edgeCount,
    issues,
    depths,
  };
}

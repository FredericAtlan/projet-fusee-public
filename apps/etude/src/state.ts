import {
  parsePropulsionTableSpec,
  parseVehicleSpec,
  tr,
  type ArtifactNode,
  type AscentRegulatorParams,
  type LandingRegulatorParams,
  type PhysicsFlags,
  type ReturnPhysicsFlags,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  buildFalcon9AscentPropulsionTable,
  computeNominalReturnReference,
  deriveFlexParamsFromVehicle,
  type FlexibleVehicleParams,
} from '@projetfusee/kernel';
import {
  DEFAULT_FALCON9_ASCENT_PARAMS,
  DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  DEFAULT_GENERIQUE_ASCENT_PARAMS,
  DEFAULT_RETURN_PHYSICS_FLAGS,
  PRESET_PHYSICS_N3,
  createStudyCaseArtifact,
} from '@projetfusee/analysis';
import { loadArtifacts, saveArtifacts } from '../../shared/artifacts_client.js';

import f9Raw from '@data/vehicles/falcon9.json';
import genRaw from '@data/vehicles/generique.json';
import propGenRaw from '@data/tables/propulsion_0d_generique.json';
import gainsGenRaw from '@data/gnc/tvc_gains_generique.json';

/** Libellé affiché d'une issue de simulation (valeurs internes françaises conservées dans le code). */
export function outcomeLabel(outcome: string): string {
  const up = outcome.toUpperCase();
  if (outcome === 'pose') return tr('POSE', 'LANDED');
  if (outcome === 'bascule') return tr('BASCULE', 'TIPPED OVER');
  return up;
}

export type VehicleArtifactId = 'veh-falcon9-b5' | 'veh-generique-n2';
export type WizardStepId = '2a' | '2b' | '2c' | '2d';

export interface VehicleCatalogEntry {
  readonly id: VehicleArtifactId;
  readonly spec: VehicleSpec;
  readonly shortName: string;
  readonly tagline: string;
  readonly provenanceSummary: string;
  readonly supportsReturn: boolean;
  readonly defaultAscentParams: AscentRegulatorParams;
}

const falcon9Spec = parseVehicleSpec(f9Raw);
const generiqueSpec = parseVehicleSpec(genRaw);
export const propGenSpec = parsePropulsionTableSpec(propGenRaw);
export const propF9Spec = buildFalcon9AscentPropulsionTable(falcon9Spec);
export const nominalF9ReturnRef = computeNominalReturnReference(falcon9Spec.firstStageReturn!);

const fn2 = gainsGenRaw.phases.vol_n2;
const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq')!;
export const baseFlexMaxQ: FlexibleVehicleParams = deriveFlexParamsFromVehicle(generiqueSpec, propGenSpec, {
  massKg: ptMaxQ.masse_kg,
  pAmbPa: ptMaxQ.p_amb_pa,
  qDynPa: ptMaxQ.q_pa,
  vAirMS: ptMaxQ.v_m_s,
  throttle: ptMaxQ.poussee_frac,
});

export const VEHICLE_CATALOG: Record<VehicleArtifactId, VehicleCatalogEntry> = {
  'veh-falcon9-b5': {
    id: 'veh-falcon9-b5',
    spec: falcon9Spec,
    shortName: 'Falcon 9 Block 5',
    tagline: tr('70 m · Ø 3,7 m · 549 t · 9× Merlin 1D (7 605 kN) · Retour 1er étage sur barge', '70 m · Ø 3.7 m · 549 t · 9× Merlin 1D (7,605 kN) · First-stage return to drone ship'),
    provenanceSummary: tr('Officiel spacex.com (masses/dimensions/poussée) + estimations publiques / hypothèses internes tracées', 'Official spacex.com (masses/dimensions/thrust) + public estimates / traced internal assumptions'),
    supportsReturn: true,
    defaultAscentParams: { ...DEFAULT_FALCON9_ASCENT_PARAMS },
  },
  'veh-generique-n2': {
    id: 'veh-generique-n2',
    spec: generiqueSpec,
    shortName: tr('Micro-lanceur générique N2', 'Generic micro-launcher N2'),
    tagline: tr('19 m · Ø 1,6 m · 18,5 t · Moteur 0D LOX/CH₄ (245,8 kN) · Référence V&V N1–N3', '19 m · Ø 1.6 m · 18.5 t · 0D LOX/CH₄ engine (245.8 kN) · V&V reference N1–N3'),
    provenanceSummary: tr('Véhicule d’étude V&V aligné sur l’oracle Python S1–S5 et les marges 17 états D1/C4', 'V&V study vehicle aligned with the Python oracle S1–S5 and the 17-state D1/C4 margins'),
    supportsReturn: false,
    defaultAscentParams: { ...DEFAULT_GENERIQUE_ASCENT_PARAMS },
  },
};

export interface StudyWorkbenchState {
  currentStep: WizardStepId;
  studyId: string | null;
  parentStudyId: string | null;
  isReplay: boolean;
  label: string;
  description: string;
  vehicleId: VehicleArtifactId;
  physicsFlags: PhysicsFlags;
  returnPhysicsFlags: ReturnPhysicsFlags;
  ascentParams: AscentRegulatorParams;
  landingParams: LandingRegulatorParams;
  activeAscentParamId: string | null;
  activeLandingParamId: string | null;
  ascentDirty: boolean;
  landingDirty: boolean;
  transposedNotice: string | null;
  storage: 'disk' | 'localStorage';
  artifacts: ArtifactNode[];
}

export function createInitialStudyState(): StudyWorkbenchState {
  return {
    currentStep: '2a',
    studyId: null,
    parentStudyId: null,
    isReplay: false,
    label: tr('Nouveau cas d’étude — Falcon 9 Block 5', 'New case study — Falcon 9 Block 5'),
    description: tr('Étude paramétrée via le parcours guidé 2a → 2b → 2c → 2d.', 'Study configured through the guided workflow 2a → 2b → 2c → 2d.'),
    vehicleId: 'veh-falcon9-b5',
    physicsFlags: { ...PRESET_PHYSICS_N3 },
    returnPhysicsFlags: { ...DEFAULT_RETURN_PHYSICS_FLAGS },
    ascentParams: { ...DEFAULT_FALCON9_ASCENT_PARAMS },
    landingParams: { ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS },
    activeAscentParamId: 'param-ascent-f9-ref',
    activeLandingParamId: 'param-landing-convex-ref',
    ascentDirty: false,
    landingDirty: false,
    transposedNotice: null,
    storage: 'disk',
    artifacts: [],
  };
}

export async function reloadArtifactsIntoState(st: StudyWorkbenchState): Promise<void> {
  const loaded = await loadArtifacts();
  st.storage = loaded.storage;
  st.artifacts = loaded.artifacts;
}

export function getVehicleEntry(st: StudyWorkbenchState): VehicleCatalogEntry {
  return VEHICLE_CATALOG[st.vehicleId];
}

export function getParamSetsForStudy(st: StudyWorkbenchState, domain: 'ascent' | 'landing'): ArtifactNode[] {
  return st.artifacts.filter(
    (n) => n.kind === 'param_set' && n.params?.domain === domain && n.vehicleId === st.vehicleId,
  );
}

export function applyStudyNodeToState(st: StudyWorkbenchState, studyNode: ArtifactNode): void {
  if (!studyNode.study) return;
  st.studyId = studyNode.id;
  st.parentStudyId = studyNode.parentIds.find((pid) => pid.startsWith('study')) ?? null;
  st.isReplay = true;
  st.label = studyNode.label;
  st.description = studyNode.study.description;
  st.vehicleId = studyNode.study.vehicleId;
  st.physicsFlags = { ...studyNode.study.physicsFlags };
  st.returnPhysicsFlags = { ...studyNode.study.returnPhysicsFlags };

  const ascNode =
    st.artifacts.find((n) => n.id === studyNode.study?.defaultAscentParamId && n.params?.domain === 'ascent') ??
    getParamSetsForStudy(st, 'ascent')[0];
  if (ascNode?.params?.domain === 'ascent') {
    st.activeAscentParamId = ascNode.id;
    st.ascentParams = { ...ascNode.params, distributedAeroFlex: st.physicsFlags.distributedAeroFlex };
  } else {
    st.activeAscentParamId = null;
    st.ascentParams = { ...VEHICLE_CATALOG[st.vehicleId].defaultAscentParams };
  }

  const landNode =
    st.artifacts.find((n) => n.id === studyNode.study?.defaultLandingParamId && n.params?.domain === 'landing') ??
    getParamSetsForStudy(st, 'landing')[0];
  if (landNode?.params?.domain === 'landing') {
    st.activeLandingParamId = landNode.id;
    st.landingParams = { ...landNode.params };
  } else {
    st.activeLandingParamId = null;
    st.landingParams = { ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS };
  }
  st.ascentDirty = false;
  st.landingDirty = false;
  st.transposedNotice = null;
}

/**
 * Transpose proprement un cas d'étude existant vers un autre lanceur sous forme de fork tracé :
 * - ne mute jamais le cas d'origine (conserve son lignage DAG intact) ;
 * - conserve les physiques compatibles (coupe le retour si le véhicule cible ne le supporte pas) ;
 * - réinitialise les régulateurs 2c sur les paramètres de référence du nouveau véhicule.
 */
export function transposeStudyToVehicle(st: StudyWorkbenchState, targetVehicleId: VehicleArtifactId): void {
  const originStudyId = st.studyId;
  const originLabel = st.label;
  const target = VEHICLE_CATALOG[targetVehicleId];

  st.parentStudyId = originStudyId ?? st.parentStudyId;
  st.studyId = null;
  st.isReplay = false;
  st.vehicleId = targetVehicleId;
  st.label = tr(`${originLabel} — transposé ${target.shortName}`, `${originLabel} — transposed to ${target.shortName}`);

  if (!target.supportsReturn) {
    st.returnPhysicsFlags = {
      enableRetroScreening: false,
      enableGridFinTransonicLoss: false,
      enableMassEstimator: false,
    };
  } else {
    st.returnPhysicsFlags = { ...DEFAULT_RETURN_PHYSICS_FLAGS };
  }

  const ascSets = getParamSetsForStudy(st, 'ascent');
  if (ascSets[0]?.params?.domain === 'ascent') {
    st.activeAscentParamId = ascSets[0].id;
    st.ascentParams = { ...ascSets[0].params, distributedAeroFlex: st.physicsFlags.distributedAeroFlex };
  } else {
    st.activeAscentParamId = null;
    st.ascentParams = { ...target.defaultAscentParams, distributedAeroFlex: st.physicsFlags.distributedAeroFlex };
  }

  const landSets = target.supportsReturn ? getParamSetsForStudy(st, 'landing') : [];
  if (landSets[0]?.params?.domain === 'landing') {
    st.activeLandingParamId = landSets[0].id;
    st.landingParams = { ...landSets[0].params };
  } else {
    st.activeLandingParamId = null;
    st.landingParams = { ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS };
  }

  st.ascentDirty = false;
  st.landingDirty = false;
  st.transposedNotice = tr(
    `Cas transposé depuis ${originStudyId ?? 'brouillon'} vers ${target.shortName} : les physiques compatibles ont été conservées et les régulateurs réinitialisés sur la référence de ce lanceur (vérifiez ou précalculez en 2c avant de sauvegarder).`,
    `Case transposed from ${originStudyId ?? 'draft'} to ${target.shortName}: compatible physics were kept and the regulators reset to this launcher's reference (check or precompute in 2c before saving).`,
  );
}

export async function persistStudyCase(
  st: StudyWorkbenchState,
  asNewRevision = false,
): Promise<ArtifactNode> {
  const studyNode = createStudyCaseArtifact({
    id: !asNewRevision && st.studyId ? st.studyId : undefined,
    label: st.label.trim() || tr(`Cas d’étude ${VEHICLE_CATALOG[st.vehicleId].shortName}`, `Case study ${VEHICLE_CATALOG[st.vehicleId].shortName}`),
    parentStudyId: asNewRevision && st.studyId ? st.studyId : st.parentStudyId ?? undefined,
    createdBy: 'ui_live_edit',
    status: 'verified',
    study: {
      vehicleId: st.vehicleId,
      description: st.description.trim(),
      physicsFlags: { ...st.physicsFlags },
      returnPhysicsFlags: { ...st.returnPhysicsFlags },
      defaultAscentParamId: st.activeAscentParamId ?? undefined,
      defaultLandingParamId: VEHICLE_CATALOG[st.vehicleId].supportsReturn
        ? st.activeLandingParamId ?? undefined
        : undefined,
    },
  });
  await saveArtifacts([studyNode]);
  await reloadArtifactsIntoState(st);
  st.studyId = studyNode.id;
  st.isReplay = true;
  return studyNode;
}

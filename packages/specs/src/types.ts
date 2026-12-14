/**
 * Contrats typés du simulateur headless (@projetfusee/specs).
 * Zéro dépendance DOM ou Node.js : utilisable identiquement sous Node et navigateur.
 */

export type FlightPhase =
  | 'ON_PAD'
  | 'TOWER_CLEAR'
  | 'ASCENT'
  | 'MECO_SEP'
  | 'FLIP'
  | 'BOOSTBACK'
  | 'ENTRY_BURN'
  | 'AERO_DESCENT'
  | 'LANDING_BURN'
  | 'TOUCHDOWN';

export type AeroModelKind = 'jorgensen' | 'linear' | 'constant_cd';

export type PropulsionMode = 'none' | 'steady_only' | 'startup_and_steady';

export interface PhysicsFlags {
  earthJ2: boolean;
  earthRotation: boolean;
  atmosphere: boolean;
  jetDamping: boolean;
  aeroModel: AeroModelKind;
  transonicDragBump: boolean;
  distributedAeroFlex: boolean;
  windAndDryden: boolean;
  padHoldDown: boolean;
  slosh3D: boolean;
  flexBending3D: boolean;
  tailWagsDog: boolean;
  emaActuator5thOrder: boolean;
  imuModalSlope: boolean;
  /** Migration continue x_CG(m) + saut transsonique x_CP(M) + Jet-Stream stratosphérique 3D. */
  cgCpMigration?: boolean;
}

export const DEFAULT_N1_FLAGS: Readonly<PhysicsFlags> = {
  earthJ2: true,
  earthRotation: true,
  atmosphere: true,
  jetDamping: true,
  aeroModel: 'jorgensen',
  transonicDragBump: true,
  distributedAeroFlex: false,
  windAndDryden: false,
  padHoldDown: false,
  slosh3D: false,
  flexBending3D: false,
  tailWagsDog: false,
  emaActuator5thOrder: false,
  imuModalSlope: false,
};

export interface FirstStageReturnSpec {
  readonly status: string;
  /** Conditions nominales de la séparation et de l'entrée (défauts de simulateFullReturn si absent : Falcon 9) — fiche 83. */
  readonly nominalScenario?: {
    readonly hMecoM?: number;
    readonly vMecoMS?: number;
    readonly gammaMecoDeg?: number;
    readonly tFlipStartS?: number;
    readonly hEntryBurnM?: number;
    readonly vEntryBurnEndMS?: number;
    readonly entryEngines?: number;
  };
  readonly dryMassKg: number;
  readonly sepPropellantKg: number;
  readonly stageLengthM: number;
  readonly diameterM: number;
  readonly lEngineFromCgM: number;
  readonly thrustSlOneEngineN: number;
  readonly thrustVacOneEngineN: number;
  readonly ispSlS: number;
  readonly ispVacS: number;
  readonly minThrottle: number;
  readonly gimbalMaxDeg: number;
  readonly rcsForceN: number;
  readonly rcsArmM: number;
  readonly gridFins: {
    readonly cLift: number;
    readonly cTorqueNmPerPa: number;
    readonly transonicLossFactor: number;
    readonly transonicMachCenter: number;
    readonly transonicMachWidth: number;
  };
  readonly retropropulsion: {
    /** Facteur multiplicatif sur la traînée pendant le rallumage supersonique (0..1, hypothèse). */
    readonly supersonicDragScreeningFactor: number;
  };
  readonly landingLimits: {
    readonly bargeHalfWidthM: number;
    readonly vContactMaxMS: number;
    readonly vLatMaxMS: number;
    readonly tiltContactMaxDeg: number;
  };
}

export interface VehicleSpec {
  readonly schemaVersion: string;
  readonly name: string;
  readonly status: string;
  readonly mass: {
    readonly m0Kg: number;
    readonly mDryKg: number;
  };
  readonly inertia: {
    readonly fullBodyKgM2: readonly [number, number, number];
    readonly dryBodyKgM2: readonly [number, number, number];
  };
  readonly geometry: {
    readonly lengthM: number;
    readonly diameterM: number;
    readonly sRefM2: number;
    readonly volumeM3: number;
    readonly planformM2: number;
    readonly xCgFromNoseM: number;
    readonly xPlanformCentroidFromNoseM: number;
  };
  readonly aero: {
    readonly cd0: number;
    readonly cdTransonicPeak: number;
    readonly cNaLinear: number;
    readonly cmQ: number;
    readonly cDnCrossflow: number;
    readonly etaFiniteCyl: number;
    readonly xCgToCpFixedM: number;
    readonly model: AeroModelKind;
  };
  readonly propulsion: {
    readonly source: string;
    readonly tRegimeS: number;
    readonly lExitFromCgM: number;
    readonly releaseThrustFraction: number;
    readonly generatedTablePath?: string;
    /** Ensemble orientable (tuyères/moteurs qui pivotent avec le braquage) : sert à la réaction inertielle Tail-Wags-Dog. Absent : valeurs de l'actionneur. */
    readonly gimbal?: {
      readonly massKg: number;
      /** Distance du pivot au centre de gravité de l'ensemble orientable, vers l'arrière [m]. */
      readonly cgFromPivotM: number;
      /** Inertie de l'ensemble orientable autour du PIVOT [kg·m²]. */
      readonly inertiaPivotKgM2: number;
      readonly source: string;
    };
  };
  readonly pad: {
    readonly towerHeightM: number;
    readonly towerGapM: number;
  };
  readonly firstStageReturn?: FirstStageReturnSpec;
}

export interface PropulsionTableSpec {
  readonly schemaVersion: string;
  readonly origin: string;
  readonly steadyState: {
    readonly tRegimeS: number;
    readonly pcSsPa: number;
    readonly thrustSlSsN: number;
    readonly thrustVacSsN: number;
    readonly mdotSsKgS: number;
    readonly areaExitM2: number;
    readonly rExitM: number;
    readonly pSlPa: number;
    readonly tRelease90PctS: number;
  };
  readonly startupTable: {
    readonly dtS: number;
    readonly tS: readonly number[];
    readonly pcPa: readonly number[];
    readonly thrustSlN: readonly number[];
    readonly mdotKgS: readonly number[];
    readonly xSepM: readonly number[];
    readonly sideLoadN: readonly number[];
  };
}

export interface InitialConditionSpec {
  readonly latDeg: number;
  readonly lonDeg: number;
  readonly altM: number;
  readonly azimuthDeg: number;
  readonly pitchDeg: number;
  readonly vNed0?: readonly [number, number, number];
  readonly omegaB0?: readonly [number, number, number];
}

export interface ScenarioSpec {
  readonly id: string;
  readonly title: string;
  readonly initial: InitialConditionSpec;
  readonly flags: PhysicsFlags;
  readonly propulsionMode: PropulsionMode;
  readonly dtInternalS: number;
  readonly prngSeed: number;
}

export interface GncObservation {
  readonly t: number;
  readonly phase: FlightPhase;
  readonly altM: number;
  readonly qDynPa: number;
  readonly massKg: number;
  /** Matrice C_{B/NED} à plat (row-major 9 éléments, lecture seule). */
  readonly cBNed: Float64Array;
  /** Vitesse angulaire corps [p, q, r] [rad/s]. */
  readonly omegaB: Float64Array;
  /** Vitesse relative NED [vN, vE, vD] [m/s]. */
  readonly vNed: Float64Array;
  /** Vitesse par rapport à l'AIR en NED (vitesse sol − vent) [m/s] ; facultative (fiche 86). */
  readonly vAirNed?: Float64Array;
  /** Nombre de Mach courant [-] (utilisé notamment par le mixeur Grid Fins). */
  readonly mach?: number;
  /** Autorité de contrôle TVC instantanée μ_c = T·l_g / I_yy [rad/s²/rad] (pour gain scheduling physique). */
  readonly controlAuthorityRadS2?: number;
  /**
   * Poussée estimée du pas courant [N] : poussée nominale de la table de propulsion à la pression ambiante multipliée par l'accélérateur du pas précédent (la quantité dont dérive
   * l'autorité de commande). Facultative : les observations construites à la main peuvent l'omettre (les régulateurs retombent alors sur l'ancien substitut masse × 14 N/kg).
   */
  readonly thrustN?: number;
  /** Contamination modale IMU en tangage et lacet (ψ_1·η_1 + ψ_2·η_2) [rad] et dérivées [rad/s]. */
  readonly imuFlexPitchRad?: number;
  readonly imuFlexYawRad?: number;
  readonly imuFlexPitchRateRadS?: number;
  readonly imuFlexYawRateRadS?: number;
}

export interface GncCommand {
  betaPitchRad: number;
  betaYawRad: number;
  throttle: number;
  /** Couples additionnels repère corps [roulis, tangage, lacet] issus des groupes RCS / Grid Fins / roulis diff. [N·m]. */
  mExtRollNm?: number;
  mExtPitchNm?: number;
  mExtYawNm?: number;
}

export interface GncController {
  readonly name: string;
  reset(): void;
  /** Remplit `out` en place (zéro allocation en boucle interne). */
  compute(obs: GncObservation, out: GncCommand): void;
  /**
   * Pas interne maximal exigé par le régulateur [s] (facultatif). Le noyau n'intègre jamais avec un pas plus grand : un régulateur dont la mémoire discrète est calculée pour un pas fixe
   * (réseau d'ascension : 4 ms) n'est valide qu'à ce pas (fiche 66).
   */
  readonly maxInternalStepS?: number;
}

export interface LandingGuidanceObservation {
  readonly t: number;
  /** Décalage horizontal par rapport au centre de la barge [m]. */
  readonly xM: number;
  /** Altitude au-dessus de la barge [m]. */
  readonly zM: number;
  /** Vitesse horizontale [m/s]. */
  readonly vxMS: number;
  /** Vitesse verticale [m/s] (négative en descente). */
  readonly vzMS: number;
  /** Inclinaison locale par rapport à la verticale [rad]. */
  readonly thetaRad: number;
  /** Vitesse angulaire locale dtheta/dt [rad/s]. */
  readonly omegaRadS: number;
  /** Masse estimée par le calculateur (avec correction accéléromètre) [kg]. */
  readonly mEstKg: number;
  /** Poussée nominale d'un moteur à l'altitude courante [N]. */
  readonly thrust1NominalN: number;
  /** Ralenti minimal [0..1]. */
  readonly minThrottle: number;
  /** Traînée estimée horizontale et verticale [N]. */
  readonly dragXEstN: number;
  readonly dragZEstN: number;
  /** Mach courant. */
  readonly mach: number;
  /** Longueur étage [m], bras de levier cardan [m], butée cardan [rad]. */
  readonly stageLengthM: number;
  readonly lEngineM: number;
  readonly gimbalMaxRad: number;
}

export interface LandingGuidanceCommand {
  /** Fraction de poussée [minThrottle..1] (0 si coupé). */
  throttle: number;
  /** Inclinaison cible de poussée phi [rad]. */
  targetTiltRad: number;
  /** Braquage cardan commandé delta [rad]. */
  gimbalRad: number;
  /** Temps final estimé par la loi (utile pour le diagnostic convexe) [s]. */
  tGoEstS: number;
}

export interface LandingGuidanceLaw {
  readonly name: string;
  reset(): void;
  /** Décide s'il faut déclencher l'allumage final (hoverslam). */
  shouldIgnite(obs: LandingGuidanceObservation): boolean;
  /** Calcule la commande pendant le freinage final. */
  compute(obs: LandingGuidanceObservation, out: LandingGuidanceCommand): void;
}

export interface KernelEvent {
  readonly t: number;
  readonly kind: string;
  readonly detail: string;
}

export interface KernelStateView {
  readonly t: number;
  readonly phase: FlightPhase;
  readonly state: Float64Array;
  readonly rEci0: Float64Array;
  readonly diag: Float64Array;
  readonly events: readonly KernelEvent[];
  readonly maxQuatNormErr: number;
  /** Matrice de rotation courante C_{B/NED} (9 éléments row-major, lecture seule, zéro allocation). */
  readonly cBNed?: Float64Array;
}

export interface InterfacePort {
  readonly signal: string;
  readonly unit: string;
  readonly frame: string;
  readonly required?: boolean;
}

export interface SubsystemManifest {
  readonly id: string;
  readonly description: string;
  readonly inputs: readonly InterfacePort[];
  readonly outputs: readonly InterfacePort[];
}

export interface InterfaceIssue {
  readonly severity: 'error' | 'warning';
  readonly code:
    | 'DUPLICATE_PRODUCER'
    | 'MISSING_PRODUCER'
    | 'ORPHAN_OUTPUT'
    | 'UNIT_MISMATCH'
    | 'FRAME_MISMATCH';
  readonly signal: string;
  readonly message: string;
}

export interface InterfaceAuditReport {
  readonly ok: boolean;
  readonly subsystemsCount: number;
  readonly signalsCount: number;
  readonly issues: readonly InterfaceIssue[];
}

export interface LaunchKernel {
  reset(
    vehicle: VehicleSpec,
    scenario: ScenarioSpec,
    controller: GncController,
    propulsionTable?: PropulsionTableSpec,
  ): KernelStateView;
  step_frame(dtFrame: number): KernelStateView;
  getInterfaceManifest(): readonly SubsystemManifest[];
}

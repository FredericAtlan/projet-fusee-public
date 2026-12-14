import { G0, type FlightStateflowId } from '@projetfusee/specs';

/**
 * Automate fini physique Stateflow du lanceur (100 % indépendant du temps t).
 * Pilote le choix des gains, du mixeur et du réseau de neurones aussi bien en Vol Auto qu'en Vol Libre.
 */

export interface FlightStateflowInput {
  readonly altM: number;
  readonly vVertMS: number;
  readonly qDynPa: number;
  readonly mach: number;
  readonly thrustN: number;
  readonly massKg: number;
  readonly towerHeightM?: number;
}

export interface FlightStateflowMeta {
  readonly id: FlightStateflowId;
  readonly shortLabel: string;
  readonly title: string;
  readonly color: string;
  readonly guardSummary: string;
  readonly activeActuators: string;
  readonly regulatorRole: string;
  /** Encodage normalisé [-1, +1] fourni en entrée au réseau de neurones MLP. */
  readonly neuralCode: number;
}

export const FLIGHT_STATEFLOW_META: Readonly<Record<FlightStateflowId, FlightStateflowMeta>> = {
  ON_PAD: {
    id: 'ON_PAD',
    shortLabel: 'ON_PAD',
    title: 'Sur pas de tir',
    color: '#94a3b8',
    guardSummary: 'alt < 0,8 m & T/W < 1,05',
    activeActuators: 'Pinces + allumage',
    regulatorRole: 'Maintien vertical, intégrale bloquée',
    neuralCode: -1.0,
  },
  TOWER_CLEAR: {
    id: 'TOWER_CLEAR',
    shortLabel: 'TOWER_CLEAR',
    title: 'Dégagement tour',
    color: '#34d399',
    guardSummary: 'alt ≤ h_tour + 15 m et v_z ≥ −1 m/s (aucune borne basse d\'altitude)',
    activeActuators: 'TVC (+ RCS roulis)',
    regulatorRole: 'Anti-dérive fort (K_i actif), montée verticale stricte',
    neuralCode: -0.75,
  },
  SUBSONIC_ASCENT: {
    id: 'SUBSONIC_ASCENT',
    shortLabel: 'SUBSONIC',
    title: 'Ascension subsonique',
    color: '#38bdf8',
    guardSummary: 'alt > h_tour + 15 m, q < 15 kPa, M < 0,85',
    activeActuators: 'TVC (+ RCS roulis)',
    regulatorRole: 'Bascule pitchover + transition douce vers virage gravitaire',
    neuralCode: -0.25,
  },
  MAX_Q_TRANSONIC: {
    id: 'MAX_Q_TRANSONIC',
    shortLabel: 'MAX_Q_TRANS',
    title: 'Max-Q / Transsonique',
    color: '#fbbf24',
    guardSummary: 'entrée : (q ≥ 15 kPa et M ≤ 2,2) ou 0,85 ≤ M ≤ 1,35 ; maintien : (q ≥ 12,5 kPa et M ≤ 2,4) ou 0,80 ≤ M ≤ 1,42',
    activeActuators: 'TVC + creux poussée + Notch',
    regulatorRole: 'Tenue d’incidence serrée (q·α), rejet flexion f₁ et saut CP',
    neuralCode: 0.35,
  },
  SUPERSONIC_ASCENT: {
    id: 'SUPERSONIC_ASCENT',
    shortLabel: 'SUPERSONIC',
    title: 'Ascension supersonique',
    color: '#a78bfa',
    guardSummary: 'M > 1,35 hors Max-Q (q < 15 kPa, ou M > 2,2 à 2,4 même à q élevé)',
    activeActuators: 'TVC (autorité μ_c ×4)',
    regulatorRole: 'Suivi vitesse + normalisation μ_c(t) + Notch montant',
    neuralCode: 0.85,
  },
  EXOATM_COAST: {
    id: 'EXOATM_COAST',
    shortLabel: 'COAST_RCS',
    title: 'Balistique / Vide',
    color: '#60a5fa',
    guardSummary: 'T ≈ 0 & q < 500 Pa (ou coupure vol libre)',
    activeActuators: 'RCS gaz froids N₂ seuls',
    regulatorRole: 'Pilotage d’attitude pure par RCS (TVC/aéro inactifs)',
    neuralCode: 0.0,
  },
  ENTRY_DESCENT: {
    id: 'ENTRY_DESCENT',
    shortLabel: 'ENTRY_AERO',
    title: 'Rentrée atmosphérique',
    color: '#fb923c',
    guardSummary: 'alt > 3,5 km et v_z < −1 m/s avec moteur allumé (toute pression), ou v_z < −10 m/s avec q ≥ 400 Pa',
    activeActuators: 'Grid Fins + Entry Burn (3×)',
    regulatorRole: 'Guidage aérodynamique culot en avant + perte transsonique',
    neuralCode: -0.5,
  },
  TERMINAL_LANDING: {
    id: 'TERMINAL_LANDING',
    shortLabel: 'LANDING',
    title: 'Atterrissage / Hoverslam',
    color: '#f472b6',
    guardSummary: 'alt ≤ 3,5 km & v_z < -1 m/s',
    activeActuators: 'TVC 1× + Grid Fins + Jambes',
    regulatorRole: 'Hoverslam temps libre t_f* / MLP + porte verticale',
    neuralCode: 1.0,
  },
  TOUCHDOWN: {
    id: 'TOUCHDOWN',
    shortLabel: 'TOUCHDOWN',
    title: 'Posé / Coupure',
    color: '#22c55e',
    guardSummary: 'alt ≤ 0,6 m après vol & |v_z| < 4,5 m/s',
    activeActuators: 'Moteur coupé, jambes au sol',
    regulatorRole: 'Arrêt commande TVC',
    neuralCode: 0.0,
  },
};

export const ASCENT_STATEFLOW_ORDER: readonly FlightStateflowId[] = [
  'TOWER_CLEAR',
  'SUBSONIC_ASCENT',
  'MAX_Q_TRANSONIC',
  'SUPERSONIC_ASCENT',
];

/**
 * Classification physique pure avec hystérésis (zéro référence au temps t).
 */
export function evaluateFlightStateflow(
  prev: FlightStateflowId,
  inp: FlightStateflowInput,
  wasAirborne: boolean,
): FlightStateflowId {
  const towerClearAlt = (inp.towerHeightM ?? 65.0) + 15.0;
  const twr = inp.thrustN / Math.max(inp.massKg * G0, 1.0);
  const engineOn = inp.thrustN > 500.0;

  // 1. Contact sol / fin de vol
  if (wasAirborne && inp.altM <= 0.6 && inp.vVertMS <= 0.5 && Math.abs(inp.vVertMS) < 4.5) {
    return 'TOUCHDOWN';
  }
  if (prev === 'TOUCHDOWN' && inp.altM <= 1.0 && !engineOn) {
    return 'TOUCHDOWN';
  }

  // 2. Pas de tir avant décollage effectif
  if (!wasAirborne && inp.altM < 0.8 && inp.vVertMS < 0.8 && twr < 1.05) {
    return 'ON_PAD';
  }

  // 3. Descente / Retour (aussi bien en retour auto qu'en vol libre si le pilote redescend !)
  if (inp.vVertMS < -1.0) {
    if (inp.altM <= 3_500.0) {
      return 'TERMINAL_LANDING';
    }
    if (inp.qDynPa >= 400.0 && inp.vVertMS < -10.0) {
      return 'ENTRY_DESCENT';
    }
    if (!engineOn) {
      return 'EXOATM_COAST';
    }
    // moteur allumé en descente au-dessus de 3,5 km, à toute pression dynamique (retournement, boostback, freinage d'entrée hors atmosphère) : phase de retour, pas d'ascension (fiche 66, 13/12)
    return 'ENTRY_DESCENT';
  }

  // 4. Balistique / coupure moteur en altitude (MECO ou coupure vol libre)
  if (!engineOn && inp.altM > 120.0 && inp.qDynPa < 500.0) {
    return 'EXOATM_COAST';
  }

  // 5. Phase ascension propulsée (dégagement tour → subsonique → Max-Q/Transsonique → supersonique)
  if (inp.altM <= towerClearAlt && inp.vVertMS >= -1.0) {
    return 'TOWER_CLEAR';
  }

  // Hystérésis propre sur Max-Q / Transsonique (charge max & saut CP transsonique, M ≤ 2,2)
  const inMaxQEnter = (inp.qDynPa >= 15_000.0 && inp.mach <= 2.2) || (inp.mach >= 0.85 && inp.mach <= 1.35);
  const inMaxQStay = (inp.qDynPa >= 12_500.0 && inp.mach <= 2.4) || (inp.mach >= 0.80 && inp.mach <= 1.42);
  if (prev === 'MAX_Q_TRANSONIC' ? inMaxQStay : inMaxQEnter) {
    return 'MAX_Q_TRANSONIC';
  }

  if (inp.mach > 1.35 || (prev === 'SUPERSONIC_ASCENT' && inp.mach > 1.25 && engineOn)) {
    return 'SUPERSONIC_ASCENT';
  }

  return 'SUBSONIC_ASCENT';
}

/**
 * Machine à états Stateflow persistante par instance de contrôleur ou de simulateur.
 */
export class FlightStateflowMachine {
  private state: FlightStateflowId = 'ON_PAD';
  private maxAltM = 0.0;
  private transitions = 0;

  reset(initialState: FlightStateflowId = 'ON_PAD'): void {
    this.state = initialState;
    this.maxAltM = 0.0;
    this.transitions = 0;
  }

  update(inp: FlightStateflowInput): FlightStateflowId {
    if (inp.altM > this.maxAltM) this.maxAltM = inp.altM;
    const next = evaluateFlightStateflow(this.state, inp, this.maxAltM > 15.0);
    if (next !== this.state) {
      this.state = next;
      this.transitions += 1;
    }
    return this.state;
  }

  get current(): FlightStateflowId {
    return this.state;
  }

  get transitionCount(): number {
    return this.transitions;
  }
}

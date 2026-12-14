import { tr } from './i18n.js';
import type { AeroModelKind, FirstStageReturnSpec, PropulsionTableSpec, VehicleSpec } from './types.js';

function assertFinitePositive(name: string, val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    throw new Error(tr(`VehicleSpec/Table invalide : '${name}' doit être un nombre fini > 0 (reçu: ${String(val)})`, `Invalid VehicleSpec/Table: '${name}' must be a finite number > 0 (got: ${String(val)})`));
  }
  return val;
}

function parseGimbal(raw: unknown): { massKg: number; cgFromPivotM: number; inertiaPivotKgM2: number; source: string } | undefined {
  if (raw === undefined || raw === null) return undefined;
  const g = raw as Record<string, unknown>;
  const massKg = assertFinitePositive('propulsion.cardan.masse_orientable_kg', g['masse_orientable_kg']);
  const cgFromPivotM = assertFinitePositive('propulsion.cardan.cg_depuis_pivot_m', g['cg_depuis_pivot_m']);
  const inertiaPivotKgM2 = assertFinitePositive('propulsion.cardan.inertie_pivot_kg_m2', g['inertie_pivot_kg_m2']);
  if (inertiaPivotKgM2 < massKg * cgFromPivotM * cgFromPivotM) {
    throw new Error(tr("propulsion.cardan : l'inertie autour du pivot doit valoir au moins m·l² (Huygens-Steiner)", 'propulsion.cardan: the inertia about the pivot must be at least m·l² (Huygens-Steiner)'));
  }
  return { massKg, cgFromPivotM, inertiaPivotKgM2, source: String(g['source'] ?? 'non spécifiée') };
}

function assertFiniteNumber(name: string, val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(tr(`VehicleSpec/Table invalide : '${name}' doit être un nombre fini (reçu: ${String(val)})`, `Invalid VehicleSpec/Table: '${name}' must be a finite number (got: ${String(val)})`));
  }
  return val;
}

function assertVec3Positive(name: string, val: unknown): readonly [number, number, number] {
  if (!Array.isArray(val) || val.length !== 3) {
    throw new Error(tr(`VehicleSpec invalide : '${name}' doit être un triplet de nombres`, `Invalid VehicleSpec: '${name}' must be a triplet of numbers`));
  }
  return [
    assertFinitePositive(`${name}[0]`, val[0]),
    assertFinitePositive(`${name}[1]`, val[1]),
    assertFinitePositive(`${name}[2]`, val[2]),
  ];
}

/**
 * Parse et valide le format JSON véhicule unifié (`data/vehicles/generique.json`).
 */
/** Lit la description d'un étage récupérable (clé `retour_premier_etage`) ; utilisée aussi pour un fichier séparé (fiche 83). */
export function parseFirstStageReturnSpec(retRaw: Record<string, unknown>): FirstStageReturnSpec {
  const gf = (retRaw['grid_fins'] as Record<string, unknown> | undefined) ?? {};
  const rp = (retRaw['retropropulsion'] as Record<string, unknown> | undefined) ?? {};
  const jb = (retRaw['jambes_et_barge'] as Record<string, unknown> | undefined) ?? {};
  const sn = (retRaw['scenario_nominal'] as Record<string, unknown> | undefined) ?? undefined;
  const num = (k: string): number | undefined => (sn && typeof sn[k] === 'number' ? (sn[k] as number) : undefined);
  return {
    status: String(retRaw['statut'] ?? 'hypothese'),
    ...(sn ? { nominalScenario: { hMecoM: num('h_meco_m'), vMecoMS: num('v_meco_m_s'), gammaMecoDeg: num('gamma_meco_deg'), tFlipStartS: num('t_retournement_s'), hEntryBurnM: num('h_entry_burn_m'), vEntryBurnEndMS: num('v_fin_entry_burn_m_s'), entryEngines: num('moteurs_entry_burn') } } : {}),
    dryMassKg: assertFinitePositive('retour.masse_seche_kg', retRaw['masse_seche_kg']),
    sepPropellantKg: assertFinitePositive('retour.ergols_separation_kg', retRaw['ergols_separation_kg']),
    stageLengthM: assertFinitePositive('retour.longueur_etage_m', retRaw['longueur_etage_m']),
    diameterM: assertFinitePositive('retour.diametre_m', retRaw['diametre_m']),
    lEngineFromCgM: assertFinitePositive('retour.l_moteur_depuis_cg_m', retRaw['l_moteur_depuis_cg_m']),
    thrustSlOneEngineN: assertFinitePositive('retour.t_sl_un_moteur_n', retRaw['t_sl_un_moteur_n']),
    thrustVacOneEngineN: assertFinitePositive('retour.t_vac_un_moteur_n', retRaw['t_vac_un_moteur_n']),
    ispSlS: assertFinitePositive('retour.isp_sol_s', retRaw['isp_sol_s']),
    ispVacS: assertFinitePositive('retour.isp_vac_s', retRaw['isp_vac_s']),
    minThrottle: assertFinitePositive('retour.ralenti_min', retRaw['ralenti_min']),
    gimbalMaxDeg: assertFinitePositive('retour.cardan_max_deg', retRaw['cardan_max_deg']),
    rcsForceN: assertFinitePositive('retour.rcs_force_n', retRaw['rcs_force_n']),
    rcsArmM: assertFinitePositive('retour.rcs_bras_m', retRaw['rcs_bras_m']),
    gridFins: {
      cLift: assertFiniteNumber('retour.grid_fins.c_portance', gf['c_portance'] ?? 0.045),
      cTorqueNmPerPa: assertFiniteNumber('retour.grid_fins.c_couple_nm_par_pa', gf['c_couple_nm_par_pa'] ?? 10.0),
      transonicLossFactor: assertFiniteNumber(
        'retour.grid_fins.perte_transsonique_facteur',
        gf['perte_transsonique_facteur'] ?? 0.45,
      ),
      transonicMachCenter: assertFiniteNumber(
        'retour.grid_fins.mach_transsonique_centre',
        gf['mach_transsonique_centre'] ?? 1.0,
      ),
      transonicMachWidth: assertFinitePositive(
        'retour.grid_fins.mach_transsonique_largeur',
        gf['mach_transsonique_largeur'] ?? 0.2,
      ),
    },
    retropropulsion: {
      supersonicDragScreeningFactor: assertFiniteNumber(
        'retour.retropropulsion.facteur_ecran_trainee_supersonique',
        rp['facteur_ecran_trainee_supersonique'] ?? 0.35,
      ),
    },
    landingLimits: {
      bargeHalfWidthM: assertFinitePositive('retour.jambes_et_barge.demi_largeur_barge_m', jb['demi_largeur_barge_m'] ?? 25.0),
      vContactMaxMS: assertFinitePositive('retour.jambes_et_barge.v_contact_max_m_s', jb['v_contact_max_m_s'] ?? 3.0),
      vLatMaxMS: assertFinitePositive('retour.jambes_et_barge.v_lat_max_m_s', jb['v_lat_max_m_s'] ?? 1.5),
      tiltContactMaxDeg: assertFinitePositive('retour.jambes_et_barge.inclinaison_contact_max_deg', jb['inclinaison_contact_max_deg'] ?? 5.0),
    },
  };
}

export function parseVehicleSpec(raw: unknown): VehicleSpec {
  if (!raw || typeof raw !== 'object') {
    throw new Error(tr('VehicleSpec invalide : objet JSON attendu', 'Invalid VehicleSpec: JSON object expected'));
  }
  const obj = raw as Record<string, unknown>;
  const masse = obj['masse'] as Record<string, unknown>;
  const inertie = obj['inertie'] as Record<string, unknown>;
  const geom = obj['geometrie'] as Record<string, unknown>;
  const aero = obj['aero'] as Record<string, unknown>;
  const prop = obj['propulsion'] as Record<string, unknown>;
  const pad = obj['pas_de_tir'] as Record<string, unknown>;

  if (!masse || !inertie || !geom || !aero || !prop || !pad) {
    throw new Error(tr('VehicleSpec invalide : sections masse/inertie/geometrie/aero/propulsion/pas_de_tir requises', 'Invalid VehicleSpec: sections masse/inertie/geometrie/aero/propulsion/pas_de_tir are required'));
  }

  const m0Kg = assertFinitePositive('masse.m0_kg', masse['m0_kg']);
  const mDryKg = assertFinitePositive('masse.m_seche_kg', masse['m_seche_kg']);
  if (mDryKg > m0Kg) {
    throw new Error(tr(`VehicleSpec invalide : masse sèche (${mDryKg}) > masse initiale (${m0Kg})`, `Invalid VehicleSpec: dry mass (${mDryKg}) > initial mass (${m0Kg})`));
  }

  const diameterM = assertFinitePositive('geometrie.diametre_m', geom['diametre_m']);
  const sRefM2 =
    typeof geom['s_ref_m2'] === 'number'
      ? assertFinitePositive('geometrie.s_ref_m2', geom['s_ref_m2'])
      : Math.PI * (0.5 * diameterM) ** 2;

  const modelRaw = String(aero['modele'] ?? 'jorgensen');
  const model: AeroModelKind =
    modelRaw === 'jorgensen' || modelRaw === 'linear' || modelRaw === 'constant_cd'
      ? modelRaw
      : (() => {
          throw new Error(tr(`Modèle aérodynamique inconnu : '${modelRaw}'`, `Unknown aerodynamic model: '${modelRaw}'`));
        })();

  const lacher = (prop['lacher_pinces'] as Record<string, unknown> | undefined) ?? {};
  const retRaw = obj['retour_premier_etage'] as Record<string, unknown> | undefined;
  const firstStageReturn: FirstStageReturnSpec | undefined = retRaw ? parseFirstStageReturnSpec(retRaw) : undefined;

  return {
    schemaVersion: String(obj['schema_version'] ?? '1.0'),
    name: String(obj['nom'] ?? 'sans-nom'),
    status: String(obj['statut'] ?? 'non spécifié'),
    mass: { m0Kg, mDryKg },
    inertia: {
      fullBodyKgM2: assertVec3Positive('inertie.pleine_kg_m2', inertie['pleine_kg_m2']),
      dryBodyKgM2: assertVec3Positive('inertie.seche_kg_m2', inertie['seche_kg_m2']),
    },
    geometry: {
      lengthM: assertFinitePositive('geometrie.longueur_m', geom['longueur_m']),
      diameterM,
      sRefM2,
      volumeM3: assertFinitePositive('geometrie.volume_m3', geom['volume_m3']),
      planformM2: assertFinitePositive('geometrie.surface_en_plan_m2', geom['surface_en_plan_m2']),
      xCgFromNoseM: assertFiniteNumber('geometrie.x_cg_depuis_nez_m', geom['x_cg_depuis_nez_m']),
      xPlanformCentroidFromNoseM: assertFiniteNumber(
        'geometrie.x_centroide_en_plan_depuis_nez_m',
        geom['x_centroide_en_plan_depuis_nez_m'],
      ),
    },
    aero: {
      cd0: assertFiniteNumber('aero.cd_0', aero['cd_0']),
      cdTransonicPeak: assertFiniteNumber('aero.cd_transsonique_pic', aero['cd_transsonique_pic'] ?? 0),
      cNaLinear: assertFiniteNumber('aero.c_na', aero['c_na'] ?? 2.0),
      cmQ: assertFiniteNumber('aero.cm_q', aero['cm_q'] ?? 0),
      cDnCrossflow: assertFiniteNumber('aero.c_dn_travers', aero['c_dn_travers'] ?? 1.15),
      etaFiniteCyl: assertFiniteNumber('aero.eta_cylindre_fini', aero['eta_cylindre_fini'] ?? 0.72),
      xCgToCpFixedM: assertFiniteNumber('aero.x_cg_to_cp_m', aero['x_cg_to_cp_m'] ?? 0),
      model,
    },
    propulsion: {
      source: String(prop['source'] ?? 'non spécifiée'),
      tRegimeS: assertFinitePositive('propulsion.t_regime_s', prop['t_regime_s'] ?? 8.0),
      lExitFromCgM: assertFiniteNumber('propulsion.l_sortie_tuyere_depuis_cg_m', prop['l_sortie_tuyere_depuis_cg_m'] ?? 0),
      releaseThrustFraction: assertFiniteNumber('propulsion.lacher_pinces.fraction', lacher['fraction'] ?? 0.9),
      generatedTablePath: typeof prop['table_generee'] === 'string' ? prop['table_generee'] : undefined,
      gimbal: parseGimbal(prop['cardan']),
    },
    pad: {
      towerHeightM: assertFinitePositive('pas_de_tir.hauteur_tour_m', pad['hauteur_tour_m'] ?? 22.0),
      towerGapM: assertFinitePositive('pas_de_tir.ecart_tour_m', pad['ecart_tour_m'] ?? 3.5),
    },
    firstStageReturn,
  };
}

function assertNumberArray(name: string, val: unknown): readonly number[] {
  if (!Array.isArray(val) || val.length < 2) {
    throw new Error(tr(`PropulsionTableSpec invalide : '${name}' doit être un tableau de >= 2 nombres`, `Invalid PropulsionTableSpec: '${name}' must be an array of >= 2 numbers`));
  }
  return val.map((v, i) => assertFiniteNumber(`${name}[${i}]`, v));
}

/**
 * Parse et valide la table de propulsion 0D générée (`data/tables/propulsion_0d_*.json`).
 */
export function parsePropulsionTableSpec(raw: unknown): PropulsionTableSpec {
  if (!raw || typeof raw !== 'object') {
    throw new Error(tr('PropulsionTableSpec invalide : objet JSON attendu', 'Invalid PropulsionTableSpec: JSON object expected'));
  }
  const obj = raw as Record<string, unknown>;
  const ss = obj['steady_state'] as Record<string, unknown>;
  const st = obj['startup_table'] as Record<string, unknown>;
  if (!ss || !st) {
    throw new Error(tr('PropulsionTableSpec invalide : sections steady_state et startup_table requises', 'Invalid PropulsionTableSpec: sections steady_state and startup_table are required'));
  }

  const tS = assertNumberArray('startup_table.t_s', st['t_s']);
  const pcPa = assertNumberArray('startup_table.pc_pa', st['pc_pa']);
  const thrustSlN = assertNumberArray('startup_table.thrust_sl_n', st['thrust_sl_n']);
  const mdotKgS = assertNumberArray('startup_table.mdot_kg_s', st['mdot_kg_s']);
  const xSepM = assertNumberArray('startup_table.x_sep_m', st['x_sep_m']);
  const sideLoadN = assertNumberArray('startup_table.side_load_n', st['side_load_n']);

  const n = tS.length;
  if (
    pcPa.length !== n ||
    thrustSlN.length !== n ||
    mdotKgS.length !== n ||
    xSepM.length !== n ||
    sideLoadN.length !== n
  ) {
    throw new Error(tr('PropulsionTableSpec invalide : longueurs de colonnes incohérentes', 'Invalid PropulsionTableSpec: inconsistent column lengths'));
  }
  for (let i = 1; i < n; i += 1) {
    if (tS[i]! <= tS[i - 1]!) {
      throw new Error(tr(`PropulsionTableSpec invalide : t_s doit être strictement croissant à l'indice ${i}`, `Invalid PropulsionTableSpec: t_s must be strictly increasing at index ${i}`));
    }
  }

  return {
    schemaVersion: String(obj['schema_version'] ?? '1.0'),
    origin: String(obj['origin'] ?? 'non spécifiée'),
    steadyState: {
      tRegimeS: assertFinitePositive('steady_state.t_regime_s', ss['t_regime_s']),
      pcSsPa: assertFinitePositive('steady_state.pc_ss_pa', ss['pc_ss_pa']),
      thrustSlSsN: assertFinitePositive('steady_state.thrust_sl_ss_n', ss['thrust_sl_ss_n']),
      thrustVacSsN: assertFinitePositive('steady_state.thrust_vac_ss_n', ss['thrust_vac_ss_n']),
      mdotSsKgS: assertFinitePositive('steady_state.mdot_ss_kg_s', ss['mdot_ss_kg_s']),
      areaExitM2: assertFinitePositive('steady_state.area_exit_m2', ss['area_exit_m2']),
      rExitM: assertFinitePositive('steady_state.r_exit_m', ss['r_exit_m']),
      pSlPa: assertFinitePositive('steady_state.p_sl_pa', ss['p_sl_pa']),
      tRelease90PctS: assertFinitePositive('steady_state.t_release_90pct_s', ss['t_release_90pct_s']),
    },
    startupTable: {
      dtS: assertFinitePositive('startup_table.dt_s', st['dt_s']),
      tS,
      pcPa,
      thrustSlN,
      mdotKgS,
      xSepM,
      sideLoadN,
    },
  };
}

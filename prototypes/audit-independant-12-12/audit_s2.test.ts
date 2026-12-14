import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_N1_FLAGS,
  DEG_TO_RAD,
  DIAG_INDEX,
  STATE_INDEX,
  auditInterfaceGraph,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  type GncCommand,
  type GncController,
  type GncObservation,
  type ScenarioSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  KERNEL_N1_EXTERNAL_INPUTS,
  KERNEL_N1_EXTERNAL_OUTPUTS,
  PropulsionTableModel,
  RocketKernel,
  ecefToGeodetic,
  geodeticToEcef,
  gravityJ2Eci,
  jetDampingTorqueBody,
  jorgensenNormalAndMoment,
} from '@projetfusee/kernel';
import {
  AttitudeHoldController,
  NullController,
  createProgrammeN2Controller,
} from '@projetfusee/gnc';
import {
  checkSeriesAgainstNasaEnvelope,
  computeSeriesError,
  parseNumericCsv,
  type NasaEnvelopeFile,
} from '@projetfusee/analysis';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function loadGenerique() {
  const veh = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
  );
  const prop = parsePropulsionTableSpec(
    JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8'),
    ),
  );
  return { veh, prop };
}

function makeSphereVehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: 'Sphère NASA Atmos 06',
    status: 'NASA/TM-2015-218675 Atmos Case 06',
    mass: { m0Kg: 14.5939, mDryKg: 14.5939 },
    inertia: {
      // Inertie du site NESC Academy (3,6 slug·ft² = 4,881 kg·m²) ; l'ancienne valeur 0,0488 était 100 fois trop faible (sans effet sur la trajectoire).
      fullBodyKgM2: [4.881, 4.881, 4.881],
      dryBodyKgM2: [4.881, 4.881, 4.881],
    },
    geometry: {
      lengthM: 0.1524,
      diameterM: 0.1524,
      sRefM2: 0.01824,
      volumeM3: 0.00185,
      planformM2: 0.01824,
      xCgFromNoseM: 0.0762,
      xPlanformCentroidFromNoseM: 0.0762,
    },
    aero: {
      cd0: 0.1,
      cdTransonicPeak: 0.22,
      cNaLinear: 0.0,
      cmQ: 0.0,
      cDnCrossflow: 0.0,
      etaFiniteCyl: 0.0,
      xCgToCpFixedM: 0.0,
      model: 'constant_cd',
    },
    propulsion: {
      source: 'aucune',
      tRegimeS: 1.0,
      lExitFromCgM: 0.0,
      releaseThrustFraction: 0.0,
    },
    pad: { towerHeightM: 22.0, towerGapM: 3.5 },
  };
}


it('AUDIT S2 : erreurs réelles TS vs CSV', () => {
  const { veh, prop } = loadGenerique();
  const csv = parseNumericCsv(fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s2_ascent_n2.csv'), 'utf-8'));
  const kernel = new RocketKernel();
  const sc: ScenarioSpec = { id: 'S2', title: 'x', initial: { latDeg: 28.5, lonDeg: -80.6, altM: 0.0, azimuthDeg: 90.0, pitchDeg: 90.0 }, flags: { ...DEFAULT_N1_FLAGS, aeroModel: 'jorgensen', transonicDragBump: true }, propulsionMode: 'steady_only', dtInternalS: 0.01, prngSeed: 2026 };
  let view = kernel.reset(veh, sc, createProgrammeN2Controller(0.92, 0.67), prop);
  let maxD = 0, maxRel = 0, maxM = 0, maxQ = 0, maxQref = 0;
  for (let i = 1; i < csv.rows.length; i += 1) {
    view = kernel.step_frame(csv.rows[i]!['t_s']! - csv.rows[i - 1]!['t_s']!);
    const a = view.diag[DIAG_INDEX.ALT_M]!, ra = csv.rows[i]!['alt_m']!;
    maxD = Math.max(maxD, Math.abs(a - ra)); if (ra > 100) maxRel = Math.max(maxRel, Math.abs(a - ra) / ra);
    maxM = Math.max(maxM, Math.abs(view.state[STATE_INDEX.MASS]! - csv.rows[i]!['mass_kg']!));
    maxQ = Math.max(maxQ, view.diag[DIAG_INDEX.Q_DYN_PA]!); maxQref = Math.max(maxQref, csv.rows[i]!['q_dyn_pa']!);
  }
  console.log(`S2 TS vs Python : écart altitude max ${maxD.toFixed(4)} m (relatif ${maxRel.toExponential(2)}) ; masse ${maxM.toExponential(2)} kg ; q max TS ${maxQ.toFixed(1)} vs ${maxQref.toFixed(1)} Pa`);
});

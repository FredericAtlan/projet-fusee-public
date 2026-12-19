import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_N1_FLAGS,
  DIAG_INDEX,
  STATE_INDEX,
  auditInterfaceGraph,
  parseFirstStageReturnSpec,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  tr,
  validateArtifactGraph,
  type ArtifactNode,
  type ScenarioSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  KERNEL_N1_EXTERNAL_INPUTS,
  KERNEL_N1_EXTERNAL_OUTPUTS,
  KERNEL_N2_EXTERNAL_INPUTS,
  KERNEL_N2_EXTERNAL_OUTPUTS,
  KERNEL_N2_SUBSYSTEM_MANIFESTS,
  PropulsionTableModel,
  RocketKernel,
  buildFalcon9AscentPropulsionTable,
  deriveFlexParamsFromVehicle,
  derivePadParamsFromVehicle,
  simulateClosedLoopGust,
  simulatePadLiftoffTwang,
  type ClosedLoopGustGains,
} from '@projetfusee/kernel';
import {
  ConvexFreeTfGuidance,
  NullController,
  SpringClosedFormGuidance,
  VerticalHoverslamGuidance,
  createProgrammeN2Controller,
} from '@projetfusee/gnc';
import {
  DEFAULT_FALCON9_ASCENT_PARAMS,
  DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  DEFAULT_FALCON9_LANDING_SPRING_PARAMS,
  DEFAULT_GENERIQUE_ASCENT_PARAMS,
  DEFAULT_RETURN_PHYSICS_FLAGS,
  PRESET_PHYSICS_N3,
  batchReportToCsv,
  buildBenchData,
  defaultGains,
  runAscentBench,
  checkSeriesAgainstNasaEnvelope,
  computeSeriesError,
  createSimRunArtifact,
  createStudyCaseArtifact,
  evaluateExactMargins17,
  evaluatePadLinearStability,
  parseNumericCsv,
  runConcordanceC4,
  runFullLoopVerificationBatch,
  runFalcon9AscentToMeco,
  runFalcon9LandingGridBatch,
  runFullReturnChampionship,
  runGainSweepBatch,
  runLandingChampionship,
  runLhsFlexBatch,
  runMonteCarloFlexMargins,
  runPrecomputeAscentBatchArtifacts,
  runPrecomputeLandingBatchArtifacts,
  type BatchCampaignConfig,
  type BatchCampaignReport,
  type NasaEnvelopeFile,
} from '@projetfusee/analysis';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function makeSphereVehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: 'Sphère NASA Atmos 06 (1 slug, diam. 6 in)',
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

function cmdAudit(): number {
  const kernel = new RocketKernel();
  const report = auditInterfaceGraph(
    kernel.getInterfaceManifest(),
    KERNEL_N1_EXTERNAL_INPUTS,
    KERNEL_N1_EXTERNAL_OUTPUTS,
  );
  console.log(
    tr(
      `Audit graphe d'interfaces N1 : ${report.ok ? 'OK' : 'ECHEC'} (${report.subsystemsCount} sous-systèmes, ${report.signalsCount} signaux)`,
      `N1 interface graph audit: ${report.ok ? 'OK' : 'FAILED'} (${report.subsystemsCount} subsystems, ${report.signalsCount} signals)`,
    ),
  );
  for (const issue of report.issues) {
    console.error(`  [${issue.severity}] ${issue.code} (${issue.signal}): ${issue.message}`);
  }
  return report.ok ? 0 : 1;
}

/** S2 : ascension N2 du noyau contre la référence (data/reference/s2_ascent_n2.csv). */
function runS2Ascent(propSpec: ReturnType<typeof parsePropulsionTableSpec>, verbose: boolean) {
  const kernel = new RocketKernel();
  // 4. S2 Ascension N2 (virage gravitaire + creux de poussée + Jorgensen)
  const veh = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
  );
  const s2Csv = parseNumericCsv(
    fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s2_ascent_n2.csv'), 'utf-8'),
  );
  const s2Scenario: ScenarioSpec = {
    id: 'S2',
    title: 'Ascension N2',
    initial: { latDeg: 28.5, lonDeg: -80.6, altM: 0.0, azimuthDeg: 90.0, pitchDeg: 90.0 },
    flags: { ...DEFAULT_N1_FLAGS, aeroModel: 'jorgensen', transonicDragBump: true },
    propulsionMode: 'steady_only',
    dtInternalS: 0.01,
    prngSeed: 2026,
  };
  let view = kernel.reset(veh, s2Scenario, createProgrammeN2Controller(0.92, 0.67), propSpec);
  const s2Times: number[] = [0.0];
  const s2Alt: number[] = [view.diag[DIAG_INDEX.ALT_M]!];
  const s2Mass: number[] = [view.state[STATE_INDEX.MASS]!];
  let maxQSim = view.diag[DIAG_INDEX.Q_DYN_PA]!;
  for (let i = 1; i < s2Csv.rows.length; i += 1) {
    const dt = s2Csv.rows[i]!['t_s']! - s2Csv.rows[i - 1]!['t_s']!;
    view = kernel.step_frame(dt);
    s2Times.push(view.t);
    s2Alt.push(view.diag[DIAG_INDEX.ALT_M]!);
    s2Mass.push(view.state[STATE_INDEX.MASS]!);
    if (view.diag[DIAG_INDEX.Q_DYN_PA]! > maxQSim) {
      maxQSim = view.diag[DIAG_INDEX.Q_DYN_PA]!;
    }
    if (verbose && [20, 30, 35, 46, 65, 74.75, 75, 75.25, 80, 120].includes(s2Csv.rows[i]!['t_s']!)) {
      console.log(
        `  S2 t=${s2Csv.rows[i]!['t_s']}s | dm=${(view.state[STATE_INDEX.MASS]! - s2Csv.rows[i]!['mass_kg']!).toFixed(5)} kg | dAlt=${(view.diag[DIAG_INDEX.ALT_M]! - s2Csv.rows[i]!['alt_m']!).toFixed(4)} m | dQ=${(view.diag[DIAG_INDEX.Q_DYN_PA]! - s2Csv.rows[i]!['q_dyn_pa']!).toFixed(3)} Pa`,
      );
    }
  }
  const s2AltErr = computeSeriesError(s2Times, s2Alt, s2Csv.rows.map((r) => r['alt_m']!), 100.0);
  const s2MassErr = computeSeriesError(s2Times, s2Mass, s2Csv.rows.map((r) => r['mass_kg']!));
  const maxQRef = Math.max(...s2Csv.rows.map((r) => r['q_dyn_pa']!));
  const maxQDiff = Math.abs(maxQSim - maxQRef);
  return { s2AltErr, s2MassErr, maxQDiff };
}

function cmdVerify(): number {
  let failed = 0;
  const kernel = new RocketKernel();

  // 0. Audit graphe d'interfaces
  const audit = auditInterfaceGraph(
    kernel.getInterfaceManifest(),
    KERNEL_N1_EXTERNAL_INPUTS,
    KERNEL_N1_EXTERNAL_OUTPUTS,
  );
  console.log(tr(`[Couplage] Graphe d'interfaces : ${audit.ok ? 'PASS' : 'FAIL'} (${audit.subsystemsCount} modules, ${audit.signalsCount} signaux)`, `[Coupling] Interface graph: ${audit.ok ? 'PASS' : 'FAIL'} (${audit.subsystemsCount} modules, ${audit.signalsCount} signals)`));
  if (!audit.ok) failed += 1;

  // 1. NASA Atmos 06 officiel (Cd constant 0.10, sans bosse transsonique)
  const nasa06: NasaEnvelopeFile = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/reference/nasa/atmos_06_envelope.json'), 'utf-8'),
  );
  const sphere = makeSphereVehicle();
  const nasaScenario: ScenarioSpec = {
    id: 'NASA_Atmos_06',
    title: nasa06.title,
    initial: { latDeg: 0.0, lonDeg: 0.0, altM: 9144.0, azimuthDeg: 90.0, pitchDeg: 90.0 },
    flags: {
      ...DEFAULT_N1_FLAGS,
      jetDamping: false,
      aeroModel: 'constant_cd',
      transonicDragBump: false,
    },
    propulsionMode: 'none',
    dtInternalS: 0.02,
    prngSeed: 2026,
  };
  let view = kernel.reset(sphere, nasaScenario, new NullController());
  const altSimNasa: number[] = [view.diag[DIAG_INDEX.ALT_M]!];
  const vdSimNasa: number[] = [view.diag[DIAG_INDEX.V_NED_D]!];
  const veSimNasa: number[] = [view.diag[DIAG_INDEX.V_NED_E]!];
  for (let i = 1; i < nasa06.envelope_series.length; i += 1) {
    const dt = nasa06.envelope_series[i]!.t_s - nasa06.envelope_series[i - 1]!.t_s;
    view = kernel.step_frame(dt);
    altSimNasa.push(view.diag[DIAG_INDEX.ALT_M]!);
    vdSimNasa.push(view.diag[DIAG_INDEX.V_NED_D]!);
    veSimNasa.push(view.diag[DIAG_INDEX.V_NED_E]!);
  }
  const nasaAltChk = checkSeriesAgainstNasaEnvelope(altSimNasa, nasa06.envelope_series, 'alt_m');
  const nasaVdChk = checkSeriesAgainstNasaEnvelope(vdSimNasa, nasa06.envelope_series, 'v_ned_d_m_s');
  const nasaVeChk = checkSeriesAgainstNasaEnvelope(veSimNasa, nasa06.envelope_series, 'v_ned_e_m_s');
  const nasaOk = nasaAltChk.maxAbsVsMean < 0.5 && nasaVdChk.maxAbsVsMean < 0.1 && nasaVeChk.maxAbsVsMean < 0.005;
  console.log(
    `[NASA Atmos 06] ${nasaOk ? 'PASS' : 'FAIL'} | ${tr('alt vs moy', 'alt vs mean')}: ${nasaAltChk.maxAbsVsMean.toFixed(4)} m (${tr('hors env', 'outside env')}: ${nasaAltChk.maxExcessOutsideEnvelope.toFixed(4)} m) | vD: ${nasaVdChk.maxAbsVsMean.toFixed(4)} m/s | vE Coriolis: ${nasaVeChk.maxAbsVsMean.toFixed(6)} m/s`,
  );
  if (!nasaOk) failed += 1;

  // 2. S1 oracle Python (avec bosse transsonique activée pour reproduire exactement launchsim-vv-n2)
  const s1Csv = parseNumericCsv(
    fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s1_coriolis_sphere.csv'), 'utf-8'),
  );
  const s1Scenario: ScenarioSpec = {
    ...nasaScenario,
    id: 'S1',
    flags: { ...nasaScenario.flags, transonicDragBump: true },
  };
  view = kernel.reset(sphere, s1Scenario, new NullController());
  const s1Times: number[] = [0.0];
  const s1Alt: number[] = [view.diag[DIAG_INDEX.ALT_M]!];
  const s1Vd: number[] = [view.diag[DIAG_INDEX.V_NED_D]!];
  for (let i = 1; i < s1Csv.rows.length; i += 1) {
    const dt = s1Csv.rows[i]!['t_s']! - s1Csv.rows[i - 1]!['t_s']!;
    view = kernel.step_frame(dt);
    s1Times.push(view.t);
    s1Alt.push(view.diag[DIAG_INDEX.ALT_M]!);
    s1Vd.push(view.diag[DIAG_INDEX.V_NED_D]!);
  }
  const s1AltErr = computeSeriesError(s1Times, s1Alt, s1Csv.rows.map((r) => r['alt_m']!));
  const s1VdErr = computeSeriesError(s1Times, s1Vd, s1Csv.rows.map((r) => r['v_ned_d']!));
  const s1Ok = s1AltErr.maxAbsError < 1e-3 && s1VdErr.maxAbsError < 1e-4 && view.maxQuatNormErr < 1e-12;
  console.log(
    `[S1 Oracle]     ${s1Ok ? 'PASS' : 'FAIL'} | alt err: ${s1AltErr.maxAbsError.toExponential(3)} m | vD err: ${s1VdErr.maxAbsError.toExponential(3)} m/s | ||q||-1: ${view.maxQuatNormErr.toExponential(2)}`,
  );
  if (!s1Ok) failed += 1;

  // 3. S3 Table propulsion 0D
  const propSpec = parsePropulsionTableSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
  );
  const s3Meta = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s3_engine_0d_startup.json'), 'utf-8'),
  );
  const propModel = new PropulsionTableModel(propSpec);
  const invS3 = propModel.integrateStartupInvariants(8.0, 0.005);
  const impRel = Math.abs(invS3.totalImpulseSlNs - s3Meta.invariants.total_impulse_sl_n_s) / s3Meta.invariants.total_impulse_sl_n_s;
  const massRel = Math.abs(invS3.burnedMassKg - s3Meta.invariants.burned_mass_kg) / s3Meta.invariants.burned_mass_kg;
  const s3Ok = impRel < 1e-3 && massRel < 1e-3;
  console.log(
    `[S3 Moteur 0D]  ${s3Ok ? 'PASS' : 'FAIL'} | imp rel: ${(impRel * 100).toFixed(5)} % | ${tr('masse', 'mass')} rel: ${(massRel * 100).toFixed(5)} %`,
  );
  if (!s3Ok) failed += 1;

  // 4. S2 Ascension N2 (virage gravitaire + creux de poussée + Jorgensen)
  const veh = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
  );
  const { s2AltErr, s2MassErr, maxQDiff } = runS2Ascent(propSpec, process.argv.includes('--verbose'));
  const s2Ok = s2AltErr.maxRelError < 1e-4 && s2MassErr.maxAbsError < 1e-2 && maxQDiff < 50.0;
  console.log(
    `[S2 Ascent N2]  ${s2Ok ? 'PASS' : 'FAIL'} | alt rel: ${(s2AltErr.maxRelError * 100).toFixed(5)} % (max ${s2AltErr.maxAbsError.toFixed(3)} m @ t=${s2AltErr.worstTimeS}s) | ${tr('masse', 'mass')}: ${s2MassErr.maxAbsError.toExponential(3)} kg @ t=${s2MassErr.worstTimeS}s | Max-Q diff: ${maxQDiff.toFixed(2)} Pa`,
  );
  if (!s2Ok) failed += 1;

  // 5. Audit graphe d'interfaces N2/N3 complet
  const auditN2 = auditInterfaceGraph(
    KERNEL_N2_SUBSYSTEM_MANIFESTS,
    KERNEL_N2_EXTERNAL_INPUTS,
    KERNEL_N2_EXTERNAL_OUTPUTS,
  );
  console.log(
    `[Couplage N2]   ${auditN2.ok ? 'PASS' : 'FAIL'} (${auditN2.subsystemsCount} modules, ${auditN2.signalsCount} signaux)`,
  );
  if (!auditN2.ok) failed += 1;

  // 6. S4 Pas de tir + twang asynchrone
  const s4Csv = parseNumericCsv(
    fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s4_pad_twang.csv'), 'utf-8'),
  );
  const padParams = derivePadParamsFromVehicle(veh, { releaseTimesS: [2.0, 2.01, 2.02, 2.03] });
  const simS4 = simulatePadLiftoffTwang(padParams, {
    thrustMaxN: 245_000.0,
    tThrustRampS: 1.6,
    tEndS: 3.2,
    dtOutS: 0.005,
    dtInternalS: 0.0005,
  });
  const s4ZErr = computeSeriesError(simS4.t, simS4.zUpM, s4Csv.rows.map((r) => r['z_up_m']!));
  const s4ThErr = computeSeriesError(simS4.t, simS4.thetaDeg, s4Csv.rows.map((r) => r['theta_deg']!));
  const s4Ok = s4ZErr.maxAbsError < 1e-2 && s4ThErr.maxAbsError < 0.05;
  console.log(
    `[S4 Pad Twang]  ${s4Ok ? 'PASS' : 'FAIL'} | z err: ${s4ZErr.maxAbsError.toExponential(3)} m | theta err: ${s4ThErr.maxAbsError.toExponential(3)} deg`,
  );
  if (!s4Ok) failed += 1;

  // 7. S5 Rafale 15 m/s à Max-Q N2 (17 états couplés, Strang exponentiel)
  const gainsJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/gnc/tvc_gains_generique.json'), 'utf-8'),
  );
  const fn2 = gainsJson.phases.vol_n2;
  const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq');
  const gainsN2: ClosedLoopGustGains = {
    kp: fn2.kp,
    kd: fn2.kd,
    notchF0Hz: fn2.notch.f0_hz,
    notchZetaNum: fn2.notch.zeta_num,
    notchZetaDen: fn2.notch.zeta_den,
  };
  const flexMaxQ = deriveFlexParamsFromVehicle(veh, propSpec, {
    massKg: ptMaxQ.masse_kg,
    pAmbPa: ptMaxQ.p_amb_pa,
    qDynPa: ptMaxQ.q_pa,
    vAirMS: ptMaxQ.v_m_s,
    throttle: ptMaxQ.poussee_frac,
  });
  const s5Csv = parseNumericCsv(
    fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s5_maxq_gust_17states.csv'), 'utf-8'),
  );
  const rocketBase = new CoupledFlexibleRocket(flexMaxQ, { distributedAeroFlex: false });
  const simS5 = simulateClosedLoopGust(rocketBase, gainsN2, {
    useNotch: true,
    windGustMS: 15.0,
    tEndS: 6.0,
    dtOutS: 0.005,
    dtInternalS: 0.0005,
  });
  const s5ThErr = computeSeriesError(simS5.t, simS5.thetaDeg, s5Csv.rows.map((r) => r['theta_deg']!));
  const s5BetaErr = computeSeriesError(simS5.t, simS5.betaDeg, s5Csv.rows.map((r) => r['beta_deg']!));
  const s5Ok = s5ThErr.maxAbsError < 0.05 && s5BetaErr.maxAbsError < 0.05;
  console.log(
    `[S5 Gust 17-st] ${s5Ok ? 'PASS' : 'FAIL'} | theta err: ${s5ThErr.maxAbsError.toExponential(3)} deg | beta err: ${s5BetaErr.maxAbsError.toExponential(3)} deg`,
  );
  if (!s5Ok) failed += 1;

  // 8. Marges exactes 17 états (avant/après D1), Pas de tir 9 états & Concordance C4
  const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
  const mBase = evaluateExactMargins17(rocketBase, ema, gainsN2, true);
  const rocketD1 = new CoupledFlexibleRocket(flexMaxQ, { distributedAeroFlex: true });
  const mD1 = evaluateExactMargins17(rocketD1, ema, gainsN2, true);
  console.log(
    `[Marges Max-Q]  Base: LFGM ${mBase.lfgmDb.toFixed(2)} dB | HFGM ${mBase.hfgmDb.toFixed(2)} dB | PM ${mBase.phaseMarginDeg.toFixed(1)}° | DM ${mBase.delayMarginMs.toFixed(1)} ms`,
  );
  console.log(
    `[Marges D1]     6 st: LFGM ${mD1.lfgmDb.toFixed(2)} dB | HFGM ${mD1.hfgmDb.toFixed(2)} dB | PM ${mD1.phaseMarginDeg.toFixed(1)}° | DM ${mD1.delayMarginMs.toFixed(1)} ms`,
  );

  const mPad = evaluatePadLinearStability(padParams, ema, {
    thrustN: propSpec.steadyState.thrustSlSsN,
    lGimbalM: veh.propulsion.lExitFromCgM,
    psiImuTwang: 0.002,
    kp: 2.8,
    kd: 1.8,
    notch: { f0Hz: 2.8, zetaNum: 0.02, zetaDen: 1.2 },
  });
  console.log(
    `[Pad 9-états]   ${!mPad.stable ? 'FAIL' : mPad.hfgmDb >= 6 && mPad.phaseMarginDeg >= 30 && mPad.delayMarginMs >= 100 ? 'PASS' : tr('STABLE (marges sous critères)', 'STABLE (margins below criteria)')} (FRF directe + notch 2.8 Hz) | HFGM ${mPad.hfgmDb.toFixed(2)} dB | PM ${mPad.phaseMarginDeg.toFixed(1)}° | DM ${mPad.delayMarginMs.toFixed(1)} ms`,
  );
  if (!mPad.stable) failed += 1;

  const c4 = runConcordanceC4(rocketBase, gainsN2, DEFAULT_EMA_PARAMS);
  console.log(
    `[C4 Marges<->T] ${c4.allAgreed ? 'PASS' : 'FAIL'} (${c4.cases.filter((c) => c.agreed).length}/${c4.cases.length} ${tr('accords binaires', 'binary agreements')})`,
  );
  if (!c4.allAgreed || process.argv.includes('--verbose')) {
    for (const c of c4.cases) {
      console.log(
        `  C4 ${c.agreed ? 'OK ' : 'NOK'} | ${c.label.padEnd(32)} | early=${c.peakEarlyDeg.toExponential(3)} late=${c.peakLateDeg.toExponential(3)} maxRe=${c.maxEigRe !== undefined ? c.maxEigRe.toFixed(4) : 'delay'}`,
      );
    }
  }
  if (!c4.allAgreed) failed += 1;

  const mc = runMonteCarloFlexMargins(flexMaxQ, gainsN2, { nSamples: 16, seed: 2026 });
  console.log(
    `[LHS 16 tir.]   ${mc.complianceRate === 1 ? 'PASS' : 'WARN'} (${mc.nCompliant}/${mc.nSamples}) | min LFGM ${mc.minLfgmDb.toFixed(2)} dB | min HFGM ${mc.minHfgmDb.toFixed(2)} dB | min DM ${mc.minDelayMarginMs.toFixed(1)} ms`,
  );

  // 9. Falcon 9 Block 5 : Ascension MECO + Championnat guidage retour 1er étage
  const f9Code = cmdFalcon9(false);
  if (f9Code !== 0) failed += 1;

  return failed === 0 ? 0 : 1;
}

function cmdFalcon9(verbose = true): number {
  const f9Raw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8'));
  const f9 = parseVehicleSpec(f9Raw);
  const retSpec = f9.firstStageReturn;
  if (!retSpec) {
    console.error(tr('[Falcon 9]     FAIL | section retour_premier_etage absente', '[Falcon 9]     FAIL | section retour_premier_etage missing'));
    return 1;
  }

  const ascent = runFalcon9AscentToMeco(f9);
  const ascentOk =
    ascent.liftoffTwr > 1.3 &&
    ascent.altitudeM > 50_000.0 &&
    ascent.altitudeM < 110_000.0 &&
    ascent.speedAirMS > 1_800.0 &&
    ascent.quatNormError < 1e-12;
  console.log(
    `[F9 Ascension]  ${ascentOk ? 'PASS' : 'FAIL'} | TWR0=${ascent.liftoffTwr.toFixed(2)} | MECO t=${ascent.tMecoS.toFixed(0)}s h=${(ascent.altitudeM / 1e3).toFixed(1)} km v=${ascent.speedAirMS.toFixed(0)} m/s M=${ascent.mach.toFixed(2)} | Max-Q=${(ascent.maxQPa / 1e3).toFixed(1)} kPa (t=${ascent.tMaxQS.toFixed(1)}s) | m=${(ascent.massAtMecoKg / 1e3).toFixed(1)} t`,
  );

  const laws = [
    new VerticalHoverslamGuidance(),
    new SpringClosedFormGuidance(),
    new ConvexFreeTfGuidance(),
  ];

  const landChamp = runLandingChampionship(retSpec, laws);
  const fullChamp = runFullReturnChampionship(retSpec, laws);

  if (verbose) {
    console.log(tr('\n--- Championnat Hoverslam terminal (10 cas dispersés) ---', '\n--- Terminal hoverslam championship (10 dispersed cases) ---'));
    console.log(tr('Loi                      | Succès | Ergols moy | max|x|  | max|vz| | max|tilt| | CPU', 'Law                      | Success| Avg propel | max|x|  | max|vz| | max|tilt| | CPU'));
    for (const e of landChamp) {
      console.log(
        `${e.guidanceName.padEnd(24)} | ${String(e.successCount).padStart(2)}/${e.totalCases}  | ${Number.isFinite(e.meanPropellantKg) ? `${e.meanPropellantKg.toFixed(0)} kg`.padStart(10) : '       N/A'} | ${e.maxAbsXContactM.toFixed(1).padStart(6)}m | ${e.maxAbsVContactMS.toFixed(2).padStart(6)} | ${e.maxAbsTiltDeg.toFixed(2).padStart(8)}° | ${e.cpuTimeMs.toFixed(1)} ms`,
      );
      for (const c of e.cases) {
        if (c.result.outcome !== 'pose' || process.argv.includes('--verbose')) {
          console.log(
            `    ${c.id.padEnd(13)} -> ${c.result.outcome.padEnd(11)} x=${c.result.xContactM.toFixed(1)}m vz=${c.result.vContactMS.toFixed(2)}m/s vx=${c.result.vxContactMS.toFixed(2)}m/s tilt=${c.result.tiltContactDeg.toFixed(2)}° prop=${c.result.propellantUsedKg.toFixed(0)}kg`,
          );
        }
      }
    }

    console.log(tr(`\n--- Championnat Retour complet MECO -> Barge (barge à ${(fullChamp.sBargeM / 1e3).toFixed(1)} km, 5 cas) ---`, `\n--- Full return championship MECO -> Barge (barge at ${(fullChamp.sBargeM / 1e3).toFixed(1)} km, 5 cases) ---`));
    console.log(tr('Loi                      | Succès | Ergols moy | max|x|  | max|vz| | max|tilt| | CPU', 'Law                      | Success| Avg propel | max|x|  | max|vz| | max|tilt| | CPU'));
    for (const e of fullChamp.entries) {
      console.log(
        `${e.guidanceName.padEnd(24)} | ${String(e.successCount).padStart(2)}/${e.totalCases}   | ${Number.isFinite(e.meanPropellantKg) ? `${e.meanPropellantKg.toFixed(0)} kg`.padStart(10) : '       N/A'} | ${e.maxAbsXContactM.toFixed(1).padStart(6)}m | ${e.maxAbsVContactMS.toFixed(2).padStart(6)} | ${e.maxAbsTiltDeg.toFixed(2).padStart(8)}° | ${e.cpuTimeMs.toFixed(1)} ms`,
      );
      for (const c of e.cases) {
        if (c.result.outcome !== 'pose' || process.argv.includes('--verbose')) {
          console.log(
            `    ${c.id.padEnd(13)} -> ${c.result.outcome.padEnd(11)} x=${c.result.xContactM.toFixed(1)}m vz=${c.result.vContactMS.toFixed(2)}m/s tilt=${c.result.tiltContactDeg.toFixed(2)}° apog=${(c.result.apogeeM / 1e3).toFixed(1)}km qmax=${(c.result.maxQPa / 1e3).toFixed(1)}kPa propRem=${c.result.propellantRemainingKg.toFixed(0)}kg`,
          );
        }
      }
    }
  }

  const springLand = landChamp.find((e) => e.guidanceName === 'closed-form-spring')!;
  const convexLand = landChamp.find((e) => e.guidanceName === 'convex-free-tf')!;
  const springFull = fullChamp.entries.find((e) => e.guidanceName === 'closed-form-spring')!;
  const convexFull = fullChamp.entries.find((e) => e.guidanceName === 'convex-free-tf')!;

  const guidOk =
    springLand.successCount >= 9 &&
    convexLand.successCount >= 9 &&
    springFull.successCount === springFull.totalCases &&
    convexFull.successCount === convexFull.totalCases;
  console.log(
    `[F9 Retour]     ${guidOk ? 'PASS' : 'FAIL'} | Barge ${(fullChamp.sBargeM / 1e3).toFixed(1)} km | Hoverslam: spring ${springLand.successCount}/${springLand.totalCases}, ${tr('convexe', 'convex')} ${convexLand.successCount}/${convexLand.totalCases} | ${tr('Retour complet', 'Full return')}: spring ${springFull.successCount}/${springFull.totalCases}, ${tr('convexe', 'convex')} ${convexFull.successCount}/${convexFull.totalCases}`,
  );

  return ascentOk && guidOk ? 0 : 1;
}

function cmdBatch(campaignArg?: string): number {
  const relPath = campaignArg ?? 'data/campaigns/maxq_gain_sweep.json';
  const fullPath = path.isAbsolute(relPath) ? relPath : path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    console.error(tr(`[Batch] Campagne introuvable : ${fullPath}`, `[Batch] Campaign not found: ${fullPath}`));
    return 1;
  }
  const config: BatchCampaignConfig = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
  let report: BatchCampaignReport;

  if (config.kind === 'gain_sweep' || config.kind === 'lhs_flex_margins') {
    const veh = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
    );
    const propSpec = parsePropulsionTableSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
    );
    const gainsJson = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/gnc/tvc_gains_generique.json'), 'utf-8'),
    );
    const fn2 = gainsJson.phases.vol_n2;
    const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq');
    const flexMaxQ = deriveFlexParamsFromVehicle(veh, propSpec, {
      massKg: ptMaxQ.masse_kg,
      pAmbPa: ptMaxQ.p_amb_pa,
      qDynPa: ptMaxQ.q_pa,
      vAirMS: ptMaxQ.v_m_s,
      throttle: ptMaxQ.poussee_frac,
    });
    if (config.kind === 'gain_sweep') {
      report = runGainSweepBatch(flexMaxQ, config);
      console.log(
        `[Batch gain_sweep] ${report.name} | ${report.stableCount}/${report.totalPoints} ${tr('stables', 'stable')} | ${report.compliantCount}/${report.totalPoints} ${tr('conformes', 'compliant')}`,
      );
      if (report.bestPoint) {
        console.log(
          `  ${tr('Meilleur point', 'Best point')} : kp=${report.bestPoint.kp} kd=${report.bestPoint.kd} | LFGM ${report.bestPoint.lfgmDb.toFixed(2)} dB | HFGM ${report.bestPoint.hfgmDb.toFixed(2)} dB | PM ${report.bestPoint.phaseMarginDeg.toFixed(1)}° | DM ${report.bestPoint.delayMarginMs.toFixed(1)} ms`,
        );
      }
    } else {
      const gainsN2: ClosedLoopGustGains = {
        kp: fn2.kp,
        kd: fn2.kd,
        notchF0Hz: fn2.notch.f0_hz,
        notchZetaNum: fn2.notch.zeta_num,
        notchZetaDen: fn2.notch.zeta_den,
      };
      report = runLhsFlexBatch(flexMaxQ, gainsN2, config);
      console.log(
        `[Batch lhs_flex_margins] ${report.name} | ${report.summary.nCompliant}/${report.summary.nSamples} ${tr('conformes', 'compliant')} | min LFGM ${report.summary.minLfgmDb.toFixed(2)} dB | min HFGM ${report.summary.minHfgmDb.toFixed(2)} dB`,
      );
    }
  } else {
    const f9 = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
    );
    if (!f9.firstStageReturn) {
      console.error(tr('[Batch] Section retour_premier_etage absente dans data/vehicles/falcon9.json', '[Batch] Section retour_premier_etage missing in data/vehicles/falcon9.json'));
      return 1;
    }
    report = runFalcon9LandingGridBatch(f9.firstStageReturn, config);
    console.log(`[Batch falcon9_landing_grid] ${report.name}`);
    for (const s of report.summaryByLaw) {
      console.log(
        `  ${s.guidanceName.padEnd(24)} : ${s.successCount}/${s.totalCases} (${(s.successRate * 100).toFixed(0)} %) | ${tr('ergols moy', 'avg propellant')} ${Number.isFinite(s.meanPropellantKg) ? `${s.meanPropellantKg.toFixed(0)} kg` : 'N/A'}`,
      );
    }
  }

  const outIdx = process.argv.indexOf('--out');
  if (outIdx !== -1 && process.argv[outIdx + 1]) {
    const outDir = path.resolve(process.argv[outIdx + 1]!);
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.basename(fullPath, '.json');
    const jsonPath = path.join(outDir, `${base}.result.json`);
    const csvPath = path.join(outDir, `${base}.result.csv`);
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf-8');
    fs.writeFileSync(csvPath, batchReportToCsv(report), 'utf-8');
    console.log(tr(`  Exporté : ${jsonPath}\n  Exporté : ${csvPath}`, `  Exported: ${jsonPath}\n  Exported: ${csvPath}`));
  }
  return 0;
}

/** Pires marges des points de vol retenus par le banc, pour les gains par défaut de l'appareil (ceux qui sont enregistrés). */
function benchAscentMetrics(data: ReturnType<typeof buildBenchData>) {
  const r = runAscentBench(data, defaultGains(data.id));
  const points = (r.margins ?? []).filter((m) => data.id === 'falcon9' || ['post_liftoff', 'pre_maxq', 'maxq', 'après Max-Q'].includes(m.point.name));
  if (points.length === 0) throw new Error(`aucune marge calculée pour ${data.id}`);
  const worst = (f: (m: (typeof points)[number]['margins']) => number, digits: number) => Number(Math.min(...points.map((p) => f(p.margins))).toFixed(digits));
  return {
    ok: r.ok,
    metrics: {
      lfgmDb: worst((m) => m.lfgmDb, 2),
      hfgmDb: worst((m) => m.hfgmDb, 2),
      pmDeg: worst((m) => m.phaseMarginDeg, 1),
      dmMs: worst((m) => m.delayMarginMs, 1),
      flightPoints: points.length,
      compliant: r.ok,
    },
  };
}

function cmdSeedArtifacts(): number {
  const outDir = path.join(REPO_ROOT, 'data/artifacts');
  fs.mkdirSync(outDir, { recursive: true });

  const vehGen = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
  );
  const propGen = parsePropulsionTableSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
  );
  const gainsJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/gnc/tvc_gains_generique.json'), 'utf-8'),
  );
  const fn2 = gainsJson.phases.vol_n2;
  const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq');
  const flexMaxQ = deriveFlexParamsFromVehicle(vehGen, propGen, {
    massKg: ptMaxQ.masse_kg,
    pAmbPa: ptMaxQ.p_amb_pa,
    qDynPa: ptMaxQ.q_pa,
    vAirMS: ptMaxQ.v_m_s,
    throttle: ptMaxQ.poussee_frac,
  });

  const f9 = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
  );
  const maxqCfg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/campaigns/maxq_gain_sweep.json'), 'utf-8'),
  );
  const f9GridCfg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/campaigns/falcon9_enveloppe_atterrissage.json'), 'utf-8'),
  );

  const s2 = runS2Ascent(propGen, false);
  const microAsc = benchAscentMetrics(buildBenchData('micro', vehGen, propGen, f9.firstStageReturn!));
  const f9Asc = benchAscentMetrics(buildBenchData('falcon9', f9, propGen, f9.firstStageReturn!));
  const landGrid = runFalcon9LandingGridBatch(f9.firstStageReturn!, f9GridCfg);
  const fullChamp = runFullReturnChampionship(f9.firstStageReturn!, [new ConvexFreeTfGuidance()]);
  const fullCases = fullChamp.entries[0]!.cases;
  const fullPass = fullCases.filter((c) => c.result.outcome === 'pose').length;
  const convexCells = landGrid.cells.filter((c) => c.guidanceName === 'convex-free-tf');
  // Décalage maximal posé sans vent, et score sur toute la grille (vents compris) : les deux, pour ne pas lire l'un pour l'autre.
  const maxOffsetM = Math.max(0, ...convexCells.filter((c) => c.windMS === 0 && c.outcome === 'pose').map((c) => Math.abs(c.x0M)));
  const gridPass = `${convexCells.filter((c) => c.outcome === 'pose').length}/${convexCells.length}`;
  const springLaw = landGrid.summaryByLaw.find((l) => l.guidanceName === 'closed-form-spring')!;

  const now = new Date().toISOString();
  const nodes: ArtifactNode[] = [
    {
      schemaVersion: '1.0',
      id: 'veh-generique-n2',
      kind: 'vehicle',
      label: 'Lanceur générique N2 (18,5 t)',
      status: 'verified',
      parentIds: [],
      vehicleId: 'veh-generique-n2',
      provenance: {
        createdAtIso: now,
        createdBy: 'cli',
        originNote: 'data/vehicles/generique.json + table 0D Python',
        command: 'npm run cli -- seed-artifacts',
      },
      metrics: { m0Kg: vehGen.mass.m0Kg, lengthM: vehGen.geometry.lengthM, s2AltErrMm: Number((s2.s2AltErr.maxAbsError * 1000).toFixed(2)) },
    },
    {
      schemaVersion: '1.0',
      id: 'veh-falcon9-b5',
      kind: 'vehicle',
      label: 'Falcon 9 Block 5 (549 t)',
      status: 'verified',
      parentIds: [],
      vehicleId: 'veh-falcon9-b5',
      provenance: {
        createdAtIso: now,
        createdBy: 'cli',
        originNote: 'data/vehicles/falcon9.json (officiel spacex.com + hypothèses internes)',
        command: 'npm run cli -- seed-artifacts',
      },
      metrics: { m0Kg: f9.mass.m0Kg, lengthM: f9.geometry.lengthM, diameterM: f9.geometry.diameterM },
    },
  ];

  // 0. Cas d'études de référence (Bibliothèque 1/)
  const studyF9 = createStudyCaseArtifact({
    id: 'study-f9-mission-complete',
    label: 'Falcon 9 Block 5 — Mission complète (Ascension + Retour barge)',
    createdBy: 'cli',
    status: 'verified',
    originNote: 'Cas d’étude de référence (Ascension 6-DOF LC-39A -> MECO + Retour 180° + Hoverslam)',
    study: {
      vehicleId: 'veh-falcon9-b5',
      description:
        'Étude complète du Falcon 9 Block 5 : lancement 6-DOF jusqu’à MECO (83 km) puis retour du 1er étage sur barge (582 km) avec écrantage rétropropulsif, perte transsonique des grid fins et comparaison des 3 lois d’atterrissage.',
      physicsFlags: { ...PRESET_PHYSICS_N3 },
      returnPhysicsFlags: { ...DEFAULT_RETURN_PHYSICS_FLAGS },
      defaultAscentParamId: 'param-ascent-f9-ref',
      defaultLandingParamId: 'param-landing-convex-ref',
    },
  });

  const studyGen = createStudyCaseArtifact({
    id: 'study-generique-maxq-d1',
    label: 'Micro-lanceur générique N2 — Étude Max-Q aéroservoélastique (D1 + Notch)',
    createdBy: 'cli',
    status: 'verified',
    originNote: 'Cas d’étude de référence N2/N3 (charges aéro réparties 6 tronçons D1, EMA ordre 5, notch 3,6 Hz)',
    study: {
      vehicleId: 'veh-generique-n2',
      description:
        'Étude aéroservoélastique du micro-lanceur générique 18,5 t à Max-Q : synthèse PD + notch biquad sur 17 états couplés avec charges aéro réparties D1 et validation C4 marges <-> temporel.',
      physicsFlags: { ...PRESET_PHYSICS_N3 },
      returnPhysicsFlags: { ...DEFAULT_RETURN_PHYSICS_FLAGS },
      defaultAscentParamId: 'param-ascent-gen-ref',
    },
  });
  nodes.push(studyF9, studyGen);

  // 1. Précalcul batch Max-Q 17 états -> jeux de paramètres calibrés (générique & Falcon 9)
  const ascentPre = runPrecomputeAscentBatchArtifacts(flexMaxQ, studyGen.id, maxqCfg, 'cli', {
    batchId: 'batch-maxq-d1-ref',
    paramId: 'param-ascent-gen-ref',
  });
  const genAscentParam: ArtifactNode = {
    ...ascentPre.paramNode,
    label: `Générique N2 — Ascension calibrée Max-Q D1 (kp=${DEFAULT_GENERIQUE_ASCENT_PARAMS.kp}, kd=${DEFAULT_GENERIQUE_ASCENT_PARAMS.kd})`,
    vehicleId: 'veh-generique-n2',
    status: microAsc.ok ? 'verified' : 'warn',
    provenance: { createdAtIso: now, createdBy: 'cli', originNote: 'Gains par défaut du banc (micro-lanceur) ; marges calculées par le banc, pire point de vol', command: 'npm run cli -- seed-artifacts' },
    metrics: microAsc.metrics,
    params: { ...DEFAULT_GENERIQUE_ASCENT_PARAMS },
  };
  const f9AscentParam: ArtifactNode = {
    schemaVersion: '1.0',
    id: 'param-ascent-f9-ref',
    kind: 'param_set',
    label: `Falcon 9 Ascension — Nominale calibrée (kp=${DEFAULT_FALCON9_ASCENT_PARAMS.kp}, kd=${DEFAULT_FALCON9_ASCENT_PARAMS.kd})`,
    status: f9Asc.ok ? 'verified' : 'warn',
    parentIds: [studyF9.id, 'batch-maxq-d1-ref'],
    vehicleId: 'veh-falcon9-b5',
    provenance: {
      createdAtIso: now,
      createdBy: 'cli',
      originNote: 'Gains par défaut du banc (Falcon 9) ; marges calculées par le banc, pire des points de la trajectoire simulée. Le balayage batch-maxq-d1-ref (micro-lanceur) n’est pas la source de ces valeurs',
      command: 'npm run cli -- seed-artifacts',
    },
    metrics: f9Asc.metrics,
    params: { ...DEFAULT_FALCON9_ASCENT_PARAMS },
  };
  nodes.push(
    { ...ascentPre.batchNode, vehicleId: 'veh-generique-n2' },
    genAscentParam,
    f9AscentParam,
  );

  // 2. Précalcul batch enveloppe atterrissage Falcon 9 -> jeux de paramètres Spring & Convexe t_f*
  const landPre = runPrecomputeLandingBatchArtifacts(f9.firstStageReturn!, studyF9.id, f9GridCfg, 'cli', {
    batchId: 'batch-f9-enveloppe-ref',
    paramId: 'param-landing-spring-ref',
  });
  const springParam: ArtifactNode = {
    ...landPre.paramNode,
    label: 'Falcon 9 Atterrissage — Forme fermée (ZEM/ZEV + ressort)',
    vehicleId: 'veh-falcon9-b5',
    status: springLaw.successRate >= 0.7 ? 'verified' : 'warn',
    provenance: { createdAtIso: now, createdBy: 'cli', originNote: 'Loi à forme fermée évaluée dans batch-f9-enveloppe-ref', command: 'npm run cli -- seed-artifacts' },
    metrics: { guidanceLaw: 'closed-form-spring', successPct: Math.round(springLaw.successRate * 100), meanPropKg: Math.round(springLaw.meanPropellantKg) },
    params: { ...DEFAULT_FALCON9_LANDING_SPRING_PARAMS },
  };
  const convexParam: ArtifactNode = {
    schemaVersion: '1.0',
    id: 'param-landing-convex-ref',
    kind: 'param_set',
    label: 'Falcon 9 Atterrissage — Convexe temps final libre t_f*',
    status: 'verified',
    parentIds: ['batch-f9-enveloppe-ref'],
    vehicleId: 'veh-falcon9-b5',
    provenance: {
      createdAtIso: now,
      createdBy: 'cli',
      originNote: `Loi convexe évaluée dans batch-f9-enveloppe-ref (pose jusqu’à ${maxOffsetM} m d’écart sans vent ; ${gridPass} cas de la grille avec vents ; ${fullPass}/${fullCases.length} retours complets)`,
      command: 'npm run cli -- seed-artifacts',
    },
    metrics: { guidanceLaw: 'convex-free-tf', fullReturnPass: `${fullPass}/${fullCases.length}`, extremeOffsetM: maxOffsetM, gridPass },
    params: { ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS },
  };
  nodes.push(
    { ...landPre.batchNode, vehicleId: 'veh-falcon9-b5' },
    springParam,
    convexParam,
  );

  // 3. Runs de référence vérifiés
  const ascRes = runFalcon9AscentToMeco(f9);
  nodes.push({
    ...createSimRunArtifact(
      f9AscentParam.id,
      'veh-falcon9-b5',
      'Run référence — Ascension 6-DOF LC-39A → MECO',
      { mode: 'ascent', tEndS: 162 },
      {
        altMecoKm: Number((ascRes.altitudeM / 1000).toFixed(1)),
        vMecoMS: Math.round(ascRes.speedAirMS),
        maxQkPa: Number((ascRes.maxQPa / 1000).toFixed(1)),
        twr0: Number(ascRes.liftoffTwr.toFixed(2)),
      },
      'pass',
      studyF9.id,
    ),
    id: 'run-f9-ascent-ref',
  });

  const nomFull = fullChamp.entries[0]!.cases[0]!.result;
  nodes.push({
    ...createSimRunArtifact(
      convexParam.id,
      'veh-falcon9-b5',
      'Run référence — Retour complet 582 km (Flip 180° + Barge)',
      { mode: 'full_return', windMS: 0, guidanceLaw: 'convex-free-tf' },
      {
        outcome: nomFull.outcome,
        xContactM: Number(nomFull.xContactM.toFixed(2)),
        vContactMS: Number(nomFull.vContactMS.toFixed(2)),
        apogeeKm: Number((nomFull.apogeeM / 1000).toFixed(1)),
        propRemKg: Math.round(nomFull.propellantRemainingKg),
      },
      nomFull.outcome === 'pose' ? 'pass' : 'fail',
      studyF9.id,
    ),
    id: 'run-f9-fullreturn-ref',
  });

  const check = validateArtifactGraph(nodes);
  if (!check.ok) {
    console.error(tr('[Artifacts] Graphe invalide :', '[Artifacts] Invalid graph:'), check.issues.join(' ; '));
    return 1;
  }

  for (const n of nodes) {
    fs.writeFileSync(path.join(outDir, `${n.id}.json`), JSON.stringify(n, null, 2) + '\n', 'utf-8');
  }
  console.log(
    tr(
      `[Artifacts] ${nodes.length} artefacts générés dans data/artifacts/ (${check.edgeCount} liens, graphe DAG valide)`,
      `[Artifacts] ${nodes.length} artifacts generated in data/artifacts/ (${check.edgeCount} links, valid DAG)`,
    ),
  );
  return 0;
}

function cmdE2eBatch(): number {
  const falcon9 = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
  );
  const propF9 = buildFalcon9AscentPropulsionTable(falcon9);
  const generique = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
  );
  const propGen = parsePropulsionTableSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
  );
  const artDir = path.join(REPO_ROOT, 'data/artifacts');
  const seedArtifacts: ArtifactNode[] = fs
    .readdirSync(artDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(artDir, f), 'utf-8')));

  const report = runFullLoopVerificationBatch({
    falcon9,
    propF9,
    generique,
    propGen,
    seedArtifacts,
    genericReturn: parseFirstStageReturnSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique_retour.json'), 'utf-8'))['retour_premier_etage'],
    ),
  });

  console.log(tr(`\n=== BATCH COMPLET BOUT-EN-BOUT (1. Bibliothèque → 2a → 2b → 2c → 2d → DAG) ===`, `\n=== FULL END-TO-END BATCH (1. Library → 2a → 2b → 2c → 2d → DAG) ===`));
  for (const c of report.checks) {
    console.log(`[${c.passed ? 'PASS' : 'FAIL'}] ${c.id.padEnd(24)} | ${c.title}`);
    console.log(`       ${c.summary}`);
  }
  console.log(
    tr(`=== RÉSULTAT : ${report.passedCount}/${report.totalCount} PASS (${report.elapsedMs} ms) ===\n`, `=== RESULT: ${report.passedCount}/${report.totalCount} PASS (${report.elapsedMs} ms) ===\n`),
  );
  return report.passed ? 0 : 1;
}

const cmd = process.argv[2] ?? 'verify';
const exitCode =
  cmd === 'audit'
    ? cmdAudit()
    : cmd === 'falcon9'
      ? cmdFalcon9(true)
      : cmd === 'batch'
        ? cmdBatch(process.argv[3])
        : cmd === 'seed-artifacts'
          ? cmdSeedArtifacts()
          : cmd === 'e2e-batch'
            ? cmdE2eBatch()
            : cmdVerify();
process.exit(exitCode);

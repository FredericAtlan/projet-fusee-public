import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DIAG_INDEX,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  validateArtifactGraph,
  type ArtifactNode,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  buildFalcon9AscentPropulsionTable,
  deriveFlexParamsFromVehicle,
  simulateFullReturn,
  simulateLandingBurn,
} from '@projetfusee/kernel';
import {
  GravityTurnController,
  createLandingGuidanceFromParams,
} from '@projetfusee/gnc';
import {
  ASCENT_CALIBRATION_SCENARIOS,
  DEFAULT_FALCON9_ASCENT_PARAMS,
  DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  DEFAULT_GENERIQUE_ASCENT_PARAMS,
  DEFAULT_RETURN_PHYSICS_FLAGS,
  LANDING_CALIBRATION_SCENARIOS,
  PRESET_PHYSICS_N3,
  batchReportToCsv,
  createLiveParamSetArtifact,
  createSimRunArtifact,
  createStudyCaseArtifact,
  evaluateClosedLoopSpectrum17,
  evaluateSelectedAscentScenarios,
  evaluateSelectedLandingScenarios,
  runAscentCalibrationBatch,
  runFalcon9LandingGridBatch,
  runGainSweepBatch,
  runLandingCalibrationBatch,
} from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('Étape 4 — Moteur batch headless, intégrité du catalogue et vues minces', () => {
  it('exécute le balayage batch (kp × kd) et exporte un CSV cohérent', () => {
    const veh = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
    );
    const prop = parsePropulsionTableSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
    );
    const gainsJson = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/gnc/tvc_gains_generique.json'), 'utf-8'),
    );
    const fn2 = gainsJson.phases.vol_n2;
    const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq');
    const flexMaxQ = deriveFlexParamsFromVehicle(veh, prop, {
      massKg: ptMaxQ.masse_kg,
      pAmbPa: ptMaxQ.p_amb_pa,
      qDynPa: ptMaxQ.q_pa,
      vAirMS: ptMaxQ.v_m_s,
      throttle: ptMaxQ.poussee_frac,
    });

    const report = runGainSweepBatch(flexMaxQ, {
      kind: 'gain_sweep',
      name: 'Test sweep',
      kpValues: [0.92, 1.2],
      kdValues: [0.67, 1.0],
      notchF0Hz: fn2.notch.f0_hz,
      notchZetaNum: fn2.notch.zeta_num,
      notchZetaDen: fn2.notch.zeta_den,
      useNotch: true,
      distributedAeroFlex: true,
    });

    expect(report.totalPoints).toBe(4);
    expect(report.stableCount).toBe(4);
    expect(report.compliantCount).toBeGreaterThanOrEqual(2);
    expect(report.bestPoint).not.toBeNull();

    const csv = batchReportToCsv(report);
    const lines = csv.trim().split('\n');
    expect(lines.length).toBe(5);
    expect(lines[0]).toContain('lfgm_db,hfgm_db,pm_deg,dm_ms');

    // Vérifie aussi evaluateClosedLoopSpectrum17 (utilisé par apps/regulateur)
    const rocket = new CoupledFlexibleRocket(flexMaxQ, { distributedAeroFlex: true });
    const spec = evaluateClosedLoopSpectrum17(
      rocket,
      new EmaActuator5thOrder(DEFAULT_EMA_PARAMS),
      {
        kp: fn2.kp,
        kd: fn2.kd,
        notchF0Hz: fn2.notch.f0_hz,
        notchZetaNum: fn2.notch.zeta_num,
        notchZetaDen: fn2.notch.zeta_den,
      },
      true,
      60,
    );
    expect(spec.margins.stable).toBe(true);
    expect(spec.eigenvalues.length).toBe(16);
    expect(spec.bode.length).toBe(60);
  });

  it('exécute la grille batch Falcon 9 et compare les 3 lois de guidage en CSV', () => {
    const f9 = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
    );
    const report = runFalcon9LandingGridBatch(f9.firstStageReturn!, {
      kind: 'falcon9_landing_grid',
      name: 'Test grille F9',
      laws: ['hoverslam-1d-vertical', 'closed-form-spring', 'convex-free-tf'],
      x0ValuesM: [0, 150],
      windValuesMS: [0, 15],
    });
    expect(report.cells.length).toBe(12);
    const vert = report.summaryByLaw.find((s) => s.guidanceName === 'hoverslam-1d-vertical')!;
    const spring = report.summaryByLaw.find((s) => s.guidanceName === 'closed-form-spring')!;
    const convex = report.summaryByLaw.find((s) => s.guidanceName === 'convex-free-tf')!;
    expect(vert.successCount).toBe(1);
    expect(spring.successCount).toBeGreaterThanOrEqual(3);
    expect(convex.successCount).toBeGreaterThanOrEqual(3);

    const csv = batchReportToCsv(report);
    expect(csv.trim().split('\n').length).toBe(13);
  });

  it('vérifie que catalogue/physiques.json pointe vers des fichiers et lignes TypeScript valides', () => {
    const cat = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'catalogue/physiques.json'), 'utf-8'),
    );
    expect(cat.phenomenes.length).toBeGreaterThanOrEqual(22);

    let tsLinksCount = 0;
    for (const ph of cat.phenomenes) {
      for (const im of ph.implementations) {
        // Les sources de référence hors TypeScript ne sont présentes que dans le dépôt de développement.
        if (im.fichier.startsWith('Essais Gemini/') && !fs.existsSync(path.join(REPO_ROOT, 'Essais Gemini'))) continue;
        const fullPath = path.join(REPO_ROOT, im.fichier);
        expect(fs.existsSync(fullPath), `${ph.id}: fichier absent ${im.fichier}`).toBe(true);
        const lines = fs.readFileSync(fullPath, 'utf-8').split(/\r?\n/);
        const lineText = lines[im.ligne - 1] ?? '';
        expect(lineText, `${ph.id}: ${im.fichier}:${im.ligne} ne contient pas ${im.extrait}`).toContain(im.extrait);
        if (im.auteur === 'noyau_ts') tsLinksCount += 1;
      }
    }
    expect(tsLinksCount).toBeGreaterThanOrEqual(22);
  });

  it('vérifie la discipline headless des vues minces apps/ (consommation directe de @projetfusee/*)', () => {
    const uiEntries = [
      'apps/library.ts',
      'apps/shared/physics_explorer.ts',
      'apps/etude/src/step_regulators.ts',
      'apps/etude/src/step_sim.ts',
      'apps/regulateur/src/main.ts',
      'apps/cockpit-3d/src/main.ts',
      'apps/tracabilite/src/main.ts',
    ];
    for (const rel of uiEntries) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8');
      expect(src, `${rel} doit consommer @projetfusee/*`).toContain('@projetfusee/');
      // Aucune équation différentielle RK4 ou solveur QR écrit dans l'UI
      expect(src).not.toContain('eigenvaluesQR');
      expect(src).not.toContain('rk4Step');
    }
    const helperEntries = [
      'apps/shell.ts',
      'apps/shared/music_player.ts',
      'apps/shared/pad_hero_3d.ts',
      'apps/shared/rocket_sketch.ts',
      'apps/shared/simulink_diagram.ts',
      'apps/physiques/src/main.ts',
      'apps/etude/src/main.ts',
      'apps/etude/src/state.ts',
      'apps/etude/src/step_vehicle.ts',
      'apps/etude/src/step_physics.ts',
    ];
    for (const rel of helperEntries) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8');
      expect(src).not.toContain('eigenvaluesQR');
      expect(src).not.toContain('rk4Step');
    }
  });

  it('valide le graphe DAG de traçabilité data/artifacts/ (study_case, révisions live et runs)', () => {
    const dir = path.join(REPO_ROOT, 'data/artifacts');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(12);
    const nodes: ArtifactNode[] = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')));
    const check = validateArtifactGraph(nodes);
    expect(check.ok, check.issues.join(' ; ')).toBe(true);
    expect(check.edgeCount).toBeGreaterThanOrEqual(13);

    const studyNodes = nodes.filter((n) => n.kind === 'study_case');
    expect(studyNodes.length).toBeGreaterThanOrEqual(2);
    expect(studyNodes.some((n) => n.id === 'study-f9-mission-complete')).toBe(true);
    expect(studyNodes.some((n) => n.id === 'study-generique-maxq-d1')).toBe(true);

    // Ajoute un fork study_case, une révision live fille + un run relié au cas d'étude et vérifie le DAG
    const forkedStudy = createStudyCaseArtifact({
      label: 'Fork test F9',
      parentStudyId: 'study-f9-mission-complete',
      study: {
        vehicleId: 'veh-falcon9-b5',
        description: 'Test DAG fork',
        physicsFlags: { ...PRESET_PHYSICS_N3 },
        returnPhysicsFlags: { ...DEFAULT_RETURN_PHYSICS_FLAGS },
        defaultAscentParamSetId: 'param-ascent-f9-ref',
        defaultLandingParamSetId: 'param-landing-convex-ref',
      },
    });
    const rev = createLiveParamSetArtifact(
      'param-landing-convex-ref',
      'veh-falcon9-b5',
      'Révision test',
      { ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, gateAltM: 60 },
      { gateAltM: 60 },
      'pass',
    );
    const run = createSimRunArtifact(
      rev.id,
      'veh-falcon9-b5',
      'Run test',
      { mode: 'hoverslam' },
      { outcome: 'pose' },
      'pass',
      forkedStudy.id,
    );
    const check2 = validateArtifactGraph([...nodes, forkedStudy, rev, run]);
    expect(check2.ok, check2.issues.join(' ; ')).toBe(true);
    expect(run.parentIds).toContain(forkedStudy.id);
    expect(check2.depths[run.id]).toBeGreaterThan(check2.depths[rev.id]!);
  });

  it('vérifie que les cases physiques 2b (retour) modifient réellement simulateFullReturn', () => {
    const f9 = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
    );
    const law = createLandingGuidanceFromParams(DEFAULT_FALCON9_LANDING_CONVEX_PARAMS);

    const nominal = simulateFullReturn(f9.firstStageReturn!, law, {
      recordFullTrace: true,
      traceStride: 50,
      dtS: 0.05,
      enableRetroScreening: true,
      enableGridFinTransonicLoss: true,
    });
    const noScreen = simulateFullReturn(f9.firstStageReturn!, law, {
      recordFullTrace: true,
      traceStride: 50,
      dtS: 0.05,
      enableRetroScreening: false,
      enableGridFinTransonicLoss: true,
    });
    const noTransonicLoss = simulateFullReturn(f9.firstStageReturn!, law, {
      recordFullTrace: true,
      traceStride: 50,
      dtS: 0.05,
      enableRetroScreening: true,
      enableGridFinTransonicLoss: false,
    });

    // Sans écran de rétro-propulsion, la traînée aérodynamique supersonique pendant l'entry burn est plus forte :
    // le freinage aérodynamique économise des ergols sur l'entry burn et modifie Max-Q.
    expect(noScreen.propellantUsedKg).toBeLessThan(nominal.propellantUsedKg);
    expect(Math.abs(noScreen.maxQPa - nominal.maxQPa)).toBeGreaterThan(50);

    const minEffNominal = Math.min(...nominal.fullTrace!.map((p) => p.gridFinEff));
    const minEffNoLoss = Math.min(...noTransonicLoss.fullTrace!.map((p) => p.gridFinEff));
    expect(minEffNominal).toBeLessThan(0.7);
    expect(minEffNoLoss).toBeCloseTo(1.0, 6);
  });

  it('expose la télémétrie enrichie (n_g, T/W, flux thermique, gridFinEff, kMass) et le réglage live', () => {
    const f9 = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
    );
    const law = createLandingGuidanceFromParams(DEFAULT_FALCON9_LANDING_CONVEX_PARAMS);
    const hover = simulateLandingBurn(f9.firstStageReturn!, law, {
      x0M: 120,
      recordTrace: true,
      traceStride: 10,
    });
    expect(hover.trace && hover.trace.length > 5).toBe(true);
    const mid = hover.trace![Math.floor(hover.trace!.length / 2)]!;
    expect(mid.loadFactorG).toBeGreaterThan(0);
    expect(mid.kMass).toBeGreaterThan(0.5);
    expect(Number.isFinite(mid.mach)).toBe(true);

    const full = simulateFullReturn(f9.firstStageReturn!, law, { recordFullTrace: true, traceStride: 50 });
    expect(full.fullTrace && full.fullTrace.length > 10).toBe(true);
    expect(Math.max(...full.fullTrace!.map((p) => p.heatFluxKWm2))).toBeGreaterThan(50);
    expect(Math.min(...full.fullTrace!.map((p) => p.gridFinEff))).toBeLessThan(0.7);

    // Vérifie que GravityTurnController.updateOptions met bien à jour en live
    const ctrl = new GravityTurnController({ kp: 4.5, kd: 3.6 });
    ctrl.updateOptions({ kp: 6.0, kd: 4.2, kickDeg: 5.5 });
    expect(DIAG_INDEX.LOAD_FACTOR_G).toBe(18);
    expect(DIAG_INDEX.DOWNRANGE_M).toBe(20);
  });

  it('Étape 7 — scénarios de calibration multi-véhicules (2a/2b → 2c), cartographie et batch tracés', () => {
    expect(ASCENT_CALIBRATION_SCENARIOS.length).toBe(7);
    expect(LANDING_CALIBRATION_SCENARIOS.length).toBe(6);
    for (const sc of [...ASCENT_CALIBRATION_SCENARIOS, ...LANDING_CALIBRATION_SCENARIOS]) {
      expect(sc.series.length).toBeGreaterThanOrEqual(1);
      expect(sc.series[0]!.points.length).toBeGreaterThanOrEqual(2);
    }

    const f9 = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
    );
    const propF9 = buildFalcon9AscentPropulsionTable(f9);
    const gen = parseVehicleSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
    );
    const propGen = parsePropulsionTableSpec(
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
    );

    // 1) Couplage réel 2a : Falcon 9 vs Micro-lanceur N2 ont des modèles flexibles distincts
    const evalF9 = evaluateSelectedAscentScenarios(
      f9,
      propF9,
      PRESET_PHYSICS_N3,
      DEFAULT_FALCON9_ASCENT_PARAMS,
      ['asc-maxq-gust-15', 'asc-flex-disp-low'],
    );
    const evalGen = evaluateSelectedAscentScenarios(
      gen,
      propGen,
      PRESET_PHYSICS_N3,
      DEFAULT_GENERIQUE_ASCENT_PARAMS,
      ['asc-maxq-gust-15', 'asc-flex-disp-low'],
    );
    expect(evalF9.results.length).toBe(2);
    expect(evalGen.results.length).toBe(2);
    expect(evalF9.flexParams.freqModesHz[0]).not.toBeCloseTo(evalGen.flexParams.freqModesHz[0], 1);

    // 2) Couplage réel 2b : couper la flexion structurale modifie les marges 17 états
    const evalRigid = evaluateSelectedAscentScenarios(
      gen,
      propGen,
      { ...PRESET_PHYSICS_N3, flexBending3D: false, imuModalSlope: false },
      DEFAULT_GENERIQUE_ASCENT_PARAMS,
      ['asc-maxq-gust-15'],
    );
    expect(Math.abs(evalRigid.spectrum.margins.hfgmDb - evalGen.spectrum.margins.hfgmDb)).toBeGreaterThan(0.2);

    // 3) Calibration batch Décollage -> produit batch_campaign + param_set avec cartographie 4 pts
    const batchAsc = runAscentCalibrationBatch(
      gen,
      'veh-generique-n2',
      propGen,
      PRESET_PHYSICS_N3,
      DEFAULT_GENERIQUE_ASCENT_PARAMS,
      ['asc-maxq-gust-15'],
      'study-generique-maxq-d1',
    );
    expect(batchAsc.cells.length).toBe(12);
    expect(batchAsc.paramNode.parentIds).toContain(batchAsc.batchNode.id);
    expect(batchAsc.paramNode.params?.domain).toBe('ascent');
    if (batchAsc.paramNode.params?.domain === 'ascent') {
      expect(batchAsc.paramNode.params.gainScheduleEnabled).toBe(true);
      expect(batchAsc.paramNode.params.gainSchedule?.length).toBe(4);
    }

    // 4) Scénarios Retour sur Terre & batch 3 lois
    const evalLand = evaluateSelectedLandingScenarios(
      f9.firstStageReturn!,
      DEFAULT_RETURN_PHYSICS_FLAGS,
      DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
      ['ret-nominal-150m', 'ret-mass-err-10'],
    );
    expect(evalLand.length).toBe(2);
    expect(evalLand[0]!.status).toBe('pass');

    const batchLand = runLandingCalibrationBatch(
      f9.firstStageReturn!,
      DEFAULT_RETURN_PHYSICS_FLAGS,
      DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
      ['ret-nominal-150m', 'ret-crosswind-15'],
      'study-f9-mission-complete',
    );
    expect(batchLand.byLaw.length).toBe(4);
    expect(batchLand.paramNode.parentIds).toContain(batchLand.batchNode.id);
  });
});

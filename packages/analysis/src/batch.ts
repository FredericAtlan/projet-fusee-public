import {
  type FirstStageReturnSpec,
  type LandingGuidanceLaw,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  simulateLandingBurn,
  type ClosedLoopGustGains,
  type FlexibleVehicleParams,
  type LandingOutcome,
} from '@projetfusee/kernel';
import {
  ConvexFreeTfGuidance,
  SpringClosedFormGuidance,
  VerticalHoverslamGuidance,
} from '@projetfusee/gnc';
import { evaluateExactMargins17 } from './margins.js';
import { runMonteCarloFlexMargins, type MonteCarloFlexSummary } from './monte_carlo.js';

export interface GainSweepPoint {
  readonly kp: number;
  readonly kd: number;
  readonly notchF0Hz: number;
  readonly distributedAeroFlex: boolean;
  readonly stable: boolean;
  readonly compliant: boolean;
  readonly lfgmDb: number;
  readonly hfgmDb: number;
  readonly phaseMarginDeg: number;
  readonly delayMarginMs: number;
  readonly maxEigRe: number;
}

export interface GainSweepConfig {
  readonly kind: 'gain_sweep';
  readonly name: string;
  readonly kpValues: readonly number[];
  readonly kdValues: readonly number[];
  readonly notchF0Hz: number;
  readonly notchZetaNum: number;
  readonly notchZetaDen: number;
  readonly useNotch: boolean;
  readonly distributedAeroFlex: boolean;
}

export interface GainSweepReport {
  readonly kind: 'gain_sweep';
  readonly name: string;
  readonly generatedAtIso: string;
  readonly totalPoints: number;
  readonly stableCount: number;
  readonly compliantCount: number;
  readonly bestPoint: GainSweepPoint | null;
  readonly points: readonly GainSweepPoint[];
}

/**
 * Balayage paramétrique headless (kp × kd) des marges exactes 17 états à Max-Q.
 * Utilisé aussi bien en CLI batch que par la vue mince `apps/regulateur`.
 */
export function runGainSweepBatch(
  baseFlex: FlexibleVehicleParams,
  config: GainSweepConfig,
): GainSweepReport {
  const rocket = new CoupledFlexibleRocket(baseFlex, {
    distributedAeroFlex: config.distributedAeroFlex,
  });
  const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
  const points: GainSweepPoint[] = [];

  for (const kp of config.kpValues) {
    for (const kd of config.kdValues) {
      const gains: ClosedLoopGustGains = {
        kp,
        kd,
        notchF0Hz: config.notchF0Hz,
        notchZetaNum: config.notchZetaNum,
        notchZetaDen: config.notchZetaDen,
      };
      const m = evaluateExactMargins17(rocket, ema, gains, config.useNotch);
      const compliant =
        m.stable &&
        m.lfgmDb >= 6.0 &&
        m.hfgmDb >= 6.0 &&
        m.phaseMarginDeg >= 30.0 &&
        m.delayMarginMs >= 100.0;
      points.push({
        kp,
        kd,
        notchF0Hz: config.notchF0Hz,
        distributedAeroFlex: config.distributedAeroFlex,
        stable: m.stable,
        compliant,
        lfgmDb: m.lfgmDb,
        hfgmDb: m.hfgmDb,
        phaseMarginDeg: m.phaseMarginDeg,
        delayMarginMs: m.delayMarginMs,
        maxEigRe: m.maxClosedLoopRe,
      });
    }
  }

  let bestPoint: GainSweepPoint | null = null;
  let bestScore = -Infinity;
  for (const p of points) {
    if (!p.stable) continue;
    const score = Math.min(p.lfgmDb, p.hfgmDb) + 0.1 * p.phaseMarginDeg;
    if (score > bestScore) {
      bestScore = score;
      bestPoint = p;
    }
  }

  return {
    kind: 'gain_sweep',
    name: config.name,
    generatedAtIso: new Date().toISOString(),
    totalPoints: points.length,
    stableCount: points.filter((p) => p.stable).length,
    compliantCount: points.filter((p) => p.compliant).length,
    bestPoint,
    points,
  };
}

export interface Falcon9LandingGridConfig {
  readonly kind: 'falcon9_landing_grid';
  readonly name: string;
  readonly laws: readonly ('hoverslam-1d-vertical' | 'closed-form-spring' | 'convex-free-tf')[];
  readonly x0ValuesM: readonly number[];
  readonly windValuesMS: readonly number[];
  readonly massErrorFrac?: number;
}

export interface Falcon9LandingGridCell {
  readonly guidanceName: string;
  readonly x0M: number;
  readonly windMS: number;
  readonly outcome: LandingOutcome;
  readonly xContactM: number;
  readonly vContactMS: number;
  readonly vxContactMS: number;
  readonly tiltContactDeg: number;
  readonly propellantUsedKg: number;
}

export interface Falcon9LandingGridReport {
  readonly kind: 'falcon9_landing_grid';
  readonly name: string;
  readonly generatedAtIso: string;
  readonly summaryByLaw: readonly {
    readonly guidanceName: string;
    readonly successCount: number;
    readonly totalCases: number;
    readonly successRate: number;
    readonly meanPropellantKg: number;
  }[];
  readonly cells: readonly Falcon9LandingGridCell[];
}

export function createLandingGuidanceByName(
  name: 'hoverslam-1d-vertical' | 'closed-form-spring' | 'convex-free-tf',
): LandingGuidanceLaw {
  if (name === 'hoverslam-1d-vertical') return new VerticalHoverslamGuidance();
  if (name === 'closed-form-spring') return new SpringClosedFormGuidance();
  return new ConvexFreeTfGuidance();
}

/**
 * Balayage headless de l'enveloppe d'atterrissage Falcon 9 (décalage latéral x0 × vent)
 * comparant les lois de guidage interchangeables sur une grille identique.
 */
export function runFalcon9LandingGridBatch(
  spec: FirstStageReturnSpec,
  config: Falcon9LandingGridConfig,
): Falcon9LandingGridReport {
  const cells: Falcon9LandingGridCell[] = [];
  const summaryByLaw: {
    guidanceName: string;
    successCount: number;
    totalCases: number;
    successRate: number;
    meanPropellantKg: number;
  }[] = [];

  for (const lawName of config.laws) {
    const law = createLandingGuidanceByName(lawName);
    let ok = 0;
    let total = 0;
    let propSum = 0.0;
    for (const x0M of config.x0ValuesM) {
      for (const windMS of config.windValuesMS) {
        const res = simulateLandingBurn(spec, law, {
          x0M,
          windHorizontalMS: windMS,
          massErrorFrac: config.massErrorFrac ?? 0.0,
        });
        total += 1;
        if (res.outcome === 'pose') {
          ok += 1;
          propSum += res.propellantUsedKg;
        }
        cells.push({
          guidanceName: law.name,
          x0M,
          windMS,
          outcome: res.outcome,
          xContactM: res.xContactM,
          vContactMS: res.vContactMS,
          vxContactMS: res.vxContactMS,
          tiltContactDeg: res.tiltContactDeg,
          propellantUsedKg: res.propellantUsedKg,
        });
      }
    }
    summaryByLaw.push({
      guidanceName: law.name,
      successCount: ok,
      totalCases: total,
      successRate: ok / Math.max(total, 1),
      meanPropellantKg: ok > 0 ? propSum / ok : NaN,
    });
  }

  return {
    kind: 'falcon9_landing_grid',
    name: config.name,
    generatedAtIso: new Date().toISOString(),
    summaryByLaw,
    cells,
  };
}

export interface LhsBatchConfig {
  readonly kind: 'lhs_flex_margins';
  readonly name: string;
  readonly nSamples: number;
  readonly seed: number;
  readonly distributedAeroFlex?: boolean;
}

export interface LhsBatchReport {
  readonly kind: 'lhs_flex_margins';
  readonly name: string;
  readonly generatedAtIso: string;
  readonly summary: MonteCarloFlexSummary;
}

export function runLhsFlexBatch(
  baseFlex: FlexibleVehicleParams,
  baseGains: ClosedLoopGustGains,
  config: LhsBatchConfig,
): LhsBatchReport {
  const summary = runMonteCarloFlexMargins(baseFlex, baseGains, {
    nSamples: config.nSamples,
    seed: config.seed,
    distributedAeroFlex: config.distributedAeroFlex,
  });
  return {
    kind: 'lhs_flex_margins',
    name: config.name,
    generatedAtIso: new Date().toISOString(),
    summary,
  };
}

export type BatchCampaignConfig = GainSweepConfig | Falcon9LandingGridConfig | LhsBatchConfig;
export type BatchCampaignReport = GainSweepReport | Falcon9LandingGridReport | LhsBatchReport;

/** Sérialise un rapport batch en CSV tabulaire plat (pour post-traitement, graphiques ou articles). */
export function batchReportToCsv(report: BatchCampaignReport): string {
  if (report.kind === 'gain_sweep') {
    const header = 'kp,kd,notch_f0_hz,d1_aero,stable,compliant,lfgm_db,hfgm_db,pm_deg,dm_ms,max_eig_re';
    const rows = report.points.map((p) =>
      [
        p.kp,
        p.kd,
        p.notchF0Hz,
        p.distributedAeroFlex ? 1 : 0,
        p.stable ? 1 : 0,
        p.compliant ? 1 : 0,
        p.lfgmDb.toFixed(4),
        p.hfgmDb.toFixed(4),
        p.phaseMarginDeg.toFixed(3),
        p.delayMarginMs.toFixed(3),
        p.maxEigRe.toFixed(6),
      ].join(','),
    );
    return [header, ...rows].join('\n') + '\n';
  }
  if (report.kind === 'falcon9_landing_grid') {
    const header = 'guidance,x0_m,wind_m_s,outcome,x_contact_m,vz_contact_m_s,vx_contact_m_s,tilt_deg,prop_kg';
    const rows = report.cells.map((c) =>
      [
        c.guidanceName,
        c.x0M,
        c.windMS,
        c.outcome,
        c.xContactM.toFixed(3),
        c.vContactMS.toFixed(3),
        c.vxContactMS.toFixed(3),
        c.tiltContactDeg.toFixed(3),
        c.propellantUsedKg.toFixed(1),
      ].join(','),
    );
    return [header, ...rows].join('\n') + '\n';
  }
  const s = report.summary;
  const header = 'n_samples,n_compliant,compliance_rate,min_lfgm_db,min_hfgm_db,min_pm_deg,min_dm_ms,worst_re';
  const row = [
    s.nSamples,
    s.nCompliant,
    s.complianceRate.toFixed(4),
    s.minLfgmDb.toFixed(4),
    s.minHfgmDb.toFixed(4),
    s.minPhaseMarginDeg.toFixed(3),
    s.minDelayMarginMs.toFixed(3),
    s.worstClosedLoopRe.toFixed(6),
  ].join(',');
  return `${header}\n${row}\n`;
}

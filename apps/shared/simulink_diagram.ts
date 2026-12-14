/**
 * Composants de présentation SVG purs (zéro physique / zéro calcul numérique) :
 * - Schéma-bloc interactif façon Simulink pour la boucle Décollage et la boucle Retour
 * - Chronogrammes SVG des scénarios de calibration (pour les accordéons 2c)
 * - Courbes SVG de cartographie des gains (Gain Scheduling)
 */

import type {
  AscentRegulatorParams,
  FlightStateflowId,
  GainSchedulePoint,
  LandingRegulatorParams,
  PhysicsFlags,
  ReturnPhysicsFlags,
} from '@projetfusee/specs';
import { FLIGHT_STATEFLOW_META } from '@projetfusee/gnc';
import type {
  AscentEvaluationSummary,
  CalibrationScenarioDef,
  LandingScenarioEval,
  NeuralTrainingStep,
} from '@projetfusee/analysis';

import { tr } from '@projetfusee/specs';
export type AscentSimulinkBlockId = 'ref' | 'pid' | 'delay' | 'sat' | 'ema' | 'plant' | 'imu' | 'notch';
export type LandingSimulinkBlockId = 'target' | 'guidance' | 'mass_est' | 'actuators' | 'booster';

export interface SimulinkBlockDoc {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly formulaLatex: string;
  readonly description: string;
}

export const ASCENT_BLOCK_DOCS: Record<AscentSimulinkBlockId, SimulinkBlockDoc> = {
  ref: {
    id: 'ref',
    title: tr('Consigne & Profil de vol', 'Command & Flight profile'),
    subtitle: tr('Virage gravitaire + loi de poussée', 'Gravity turn + thrust law'),
    formulaLatex: '\\theta_{\\text{ref}}(t),\\; T_{\\text{throttle}}(q_{\\text{dyn}})',
    description:
      tr('Génère la bascule initiale (pitchover) après sortie de tour et le creux de poussée au passage Max-Q pour limiter la charge aérodynamique q·α.', 'Generates the initial pitchover after tower clearance and the thrust bucket through Max-Q to limit the aerodynamic load q·α.'),
  },
  pid: {
    id: 'pid',
    title: tr('Correcteur PID + Cartographie', 'PID controller + Scheduling map'),
    subtitle: tr('Gain scheduling en fonction du point de vol', 'Gain scheduling as a function of flight condition'),
    formulaLatex: 'u_{\\text{PID}}(t) = K_p(q)\\,e_\\theta + K_i(q)\\!\\int e_\\theta\\,dt + K_d(q)\\,\\dot{e}_\\theta',
    description:
      tr('Calcule la consigne de braquage cardan. Lorsque la cartographie est activée, les gains (Kp, Kd, Ki) évoluent en continu du pas de tir jusqu’à la fin de combustion.', 'Computes the gimbal deflection command. When scheduling is enabled, the gains (Kp, Kd, Ki) vary continuously from the launch pad to burnout.'),
  },
  delay: {
    id: 'delay',
    title: tr('Retard calculateur & ZOH', 'Computer delay & ZOH'),
    subtitle: tr('Latence avionique + échantillonnage', 'Avionics latency + sampling'),
    formulaLatex: 'G_{\\text{ret}}(s) = e^{-\\tau_{\\text{calc}}\\,s}',
    description:
      tr('Modélise la latence totale chaîne capteur → calculateur de vol → bus actionneur. Grève directement la marge de retard (DM) et la marge de phase (PM).', 'Models the total latency of the sensor → flight computer → actuator bus chain. Directly erodes the delay margin (DM) and the phase margin (PM).'),
  },
  sat: {
    id: 'sat',
    title: tr('Butée cardan & vitesse max', 'Gimbal stop & max rate'),
    subtitle: tr('Saturations mécaniques TVC', 'TVC mechanical saturations'),
    formulaLatex: '|\\beta_{\\text{cmd}}| \\le \\beta_{\\max},\\quad |\\dot\\beta| \\le \\dot\\beta_{\\max}',
    description:
      tr('Limite l’angle de braquage de la tuyère (et l’anti-emballement intégrateur). S’allume en rouge si un scénario sollicite la butée (> 94 %).', 'Limits the nozzle deflection angle (and the integrator anti-windup). Turns red if a scenario drives the stop (> 94%).'),
  },
  ema: {
    id: 'ema',
    title: tr('Actionneur EMA ordre 5', '5th-order EMA actuator'),
    subtitle: tr('Moteur électrique + compliance + i_q ≤ 95 A', 'Electric motor + compliance + i_q ≤ 95 A'),
    formulaLatex: 'L_m\\frac{di_q}{dt} + R_m i_q = u_q - k_e\\dot\\theta_m,\\quad |i_q| \\le 95\\,\\text{A}',
    description:
      tr('Dynamique complète de la chaîne électromécanique (Farì et al., DLR/ESA). Peut être simplifiée en actionneur idéal via les physiques 2b.', 'Full dynamics of the electromechanical chain (Farì et al., DLR/ESA). Can be simplified to an ideal actuator via the 2b physics.'),
  },
  plant: {
    id: 'plant',
    title: tr('Dynamique Fusée couplée', 'Coupled rocket dynamics'),
    subtitle: tr('Rigide + Flexion + Ballottement + Aéro D1', 'Rigid + Bending + Slosh + Aero D1'),
    formulaLatex: 'M\\ddot{q} + D\\dot{q} + Kq = Q_{\\text{TVC}}(\\beta, \\ddot\\beta) + Q_{\\text{' + tr('aéro', 'aero') + '}}(\\alpha, v_{\\text{vent}})',
    description:
      tr('Modèle linéarisé et temporel 17 états réellement dérivé du véhicule choisi en 2a et filtré selon vos cases physiques cochées en 2b.', 'Linearized time-domain 17-state model actually derived from the vehicle chosen in 2a and filtered according to the physics boxes you ticked in 2b.'),
  },
  imu: {
    id: 'imu',
    title: tr('Centrale inertielle (IMU)', 'Inertial unit (IMU)'),
    subtitle: tr('Mesure attitude + pente modale structurale', 'Attitude measurement + structural mode slope'),
    formulaLatex: '\\theta_{\\text{IMU}} = \\theta + \\psi_1\\eta_1 + \\psi_2\\eta_2',
    description:
      tr('L’IMU perçoit la déformation élastique locale du fuselage : sans filtre coupe-bande, le mode souple f₁ peut entrer en résonance avec la boucle TVC.', 'The IMU senses the local elastic deformation of the fuselage: without a notch filter, the flexible mode f₁ can resonate with the TVC loop.'),
  },
  notch: {
    id: 'notch',
    title: tr('Filtre coupe-bande (Notch biquad)', 'Notch filter (biquad)'),
    subtitle: tr('Réjection du 1er mode de flexion', 'Rejection of the 1st bending mode'),
    formulaLatex: 'H_N(s) = \\frac{s^2 + 2\\zeta_n\\omega_0 s + \\omega_0^2}{s^2 + 2\\zeta_d\\omega_0 s + \\omega_0^2}',
    description:
      tr('Atténue fortement le gain de boucle autour de la fréquence propre f₀ du lanceur tout en minimisant le déphasage en basse fréquence.', 'Strongly attenuates the loop gain around the launcher natural frequency f₀ while minimizing the phase lag at low frequency.'),
  },
};

export const LANDING_BLOCK_DOCS: Record<LandingSimulinkBlockId, SimulinkBlockDoc> = {
  target: {
    id: 'target',
    title: tr('Cible barge ASDS', 'ASDS barge target'),
    subtitle: 'Consigne (x = 0, z = 0, v = 0, θ = 0°)',
    formulaLatex: 'x_f = 0,\\; z_f = 0,\\; v_f = 0,\\; \\theta_f = 0^\\circ',
    description:
      tr('Point de contact nominal au centre de la barge autonome. Critères de réussite : |x| ≤ 15 m, |v_z| ≤ 4,5 m/s, |θ| ≤ 6°.', 'Nominal contact point at the center of the autonomous barge. Success criteria: |x| ≤ 15 m, |v_z| ≤ 4.5 m/s, |θ| ≤ 6°.'),
  },
  guidance: {
    id: 'guidance',
    title: tr('Loi de guidage Retour', 'Return guidance law'),
    subtitle: tr('Convexe t_f* / Forme fermée ZEM-ZEV / Hoverslam', 'Convex t_f* / Closed-form ZEM-ZEV / Hoverslam'),
    formulaLatex: '\\mathbf{a}_{\\text{cmd}}(t) = \\arg\\min\\!\\int\\!\\|\\mathbf{a}\\|\\,dt\\;\\text{s.c.}\\;|\\theta|\\le\\theta_{\\max}',
    description:
      tr('Calcule la poussée optimale et l’inclinaison pour annuler simultanément la vitesse verticale et le déport latéral malgré le vent traversier.', 'Computes the optimal thrust and tilt to simultaneously null the vertical velocity and the lateral offset despite the crosswind.'),
  },
  mass_est: {
    id: 'mass_est',
    title: tr('Estimateur de masse en vol', 'In-flight mass estimator'),
    subtitle: tr('Recalage accélérométrique k_mass', 'Accelerometer-based k_mass recalibration'),
    formulaLatex: '\\hat{m}(t) = k_m\\,m_{\\text{nom}}(t),\\quad \\dot{k}_m = \\gamma\\left(\\frac{T}{a_{\\text{mes}}} - \\hat{m}\\right)',
    description:
      tr('Corrige en temps réel les écarts de masse d’ergols restants (ex. +10 %) pour éviter un contact brutal ou un allumage trop tardif.', 'Corrects in real time the errors on the remaining propellant mass (e.g. +10%) to avoid a hard touchdown or a late ignition.'),
  },
  actuators: {
    id: 'actuators',
    title: 'TVC Merlin + Grid Fins',
    subtitle: tr('Cardan ±10°, throttling 40–100 %, grilles titane', 'Gimbal ±10°, throttling 40–100%, titanium grids'),
    formulaLatex: 'T \\in [0{,}4\\,T_{\\max},\\; T_{\\max}],\\quad |\\delta_{\\text{TVC}}| \\le 10^\\circ',
    description:
      tr('En descente aérodynamique les grid fins pilotent l’attitude (avec perte transsonique si cochée en 2b) ; à l’allumage Merlin, le TVC reprend l’autorité.', 'During the aerodynamic descent the grid fins control attitude (with transonic loss if ticked in 2b); at Merlin ignition, the TVC takes over authority.'),
  },
  booster: {
    id: 'booster',
    title: tr('1er Étage Falcon 9', 'Falcon 9 First Stage'),
    subtitle: tr('Écrantage rétropropulsif + vent traversier', 'Retropropulsive shielding + crosswind'),
    formulaLatex: 'm\\ddot{\\mathbf{r}} = \\mathbf{T} + \\mathbf{D}_{\\text{screen}}(M, T) + m\\mathbf{g}',
    description:
      tr('Dynamique complète de retour atmosphérique et hoverslam terminal, pilotée par les drapeaux physiques activés en 2b.', 'Full dynamics of atmospheric return and terminal hoverslam, driven by the physics flags enabled in 2b.'),
  },
};

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function blockColors(opts: {
  selected: boolean;
  alert?: boolean;
  disabled?: boolean;
  accent?: string;
}): { fill: string; stroke: string; strokeW: number; dash: string; titleColor: string } {
  if (opts.alert) {
    return {
      fill: opts.selected ? 'rgba(248, 113, 113, 0.24)' : 'rgba(248, 113, 113, 0.14)',
      stroke: '#f87171',
      strokeW: opts.selected ? 2.6 : 2.0,
      dash: '',
      titleColor: '#fecaca',
    };
  }
  if (opts.disabled) {
    return {
      fill: 'rgba(15, 23, 42, 0.55)',
      stroke: opts.selected ? '#fbbf24' : '#475569',
      strokeW: opts.selected ? 2.2 : 1.3,
      dash: '5 4',
      titleColor: '#94a3b8',
    };
  }
  const stroke = opts.selected ? '#38bdf8' : opts.accent ?? '#3b5177';
  return {
    fill: opts.selected ? 'rgba(56, 189, 248, 0.18)' : 'rgba(19, 28, 46, 0.92)',
    stroke,
    strokeW: opts.selected ? 2.6 : 1.5,
    dash: '',
    titleColor: '#e6edf7',
  };
}

function svgBlock(opts: {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  line1: string;
  line2?: string;
  badge?: string;
  badgeColor?: string;
  selected: boolean;
  alert?: boolean;
  disabled?: boolean;
  accent?: string;
}): string {
  const c = blockColors(opts);
  const cx = opts.x + opts.w / 2;
  return `
    <g class="sl-block" data-simulink-block="${opts.id}" style="cursor:pointer;">
      <rect x="${opts.x}" y="${opts.y}" width="${opts.w}" height="${opts.h}" rx="8"
            fill="${c.fill}" stroke="${c.stroke}" stroke-width="${c.strokeW}"
            ${c.dash ? `stroke-dasharray="${c.dash}"` : ''} />
      ${
        opts.badge
          ? `<rect x="${opts.x + opts.w - 44}" y="${opts.y - 9}" width="40" height="16" rx="4" fill="${opts.badgeColor ?? '#0ea5e9'}" />
             <text x="${opts.x + opts.w - 24}" y="${opts.y + 2}" text-anchor="middle" fill="#06121e" font-size="8.5" font-weight="700" font-family="ui-monospace,monospace">${esc(opts.badge)}</text>`
          : ''
      }
      <text x="${cx}" y="${opts.y + 20}" text-anchor="middle" fill="${c.titleColor}" font-size="11.5" font-weight="700">${esc(opts.title)}</text>
      <text x="${cx}" y="${opts.y + 37}" text-anchor="middle" fill="#93c5fd" font-size="9.5" font-family="ui-monospace,monospace">${esc(opts.line1)}</text>
      ${
        opts.line2
          ? `<text x="${cx}" y="${opts.y + 51}" text-anchor="middle" fill="#94a3b8" font-size="8.8" font-family="ui-monospace,monospace">${esc(opts.line2)}</text>`
          : ''
      }
    </g>
  `;
}

export function renderAscentSimulinkSvg(
  params: AscentRegulatorParams,
  flags: PhysicsFlags,
  summary: AscentEvaluationSummary,
  vehicleName: string,
  selectedBlock: AscentSimulinkBlockId,
): string {
  const worstTheta = Math.max(0, ...summary.results.map((r) => r.maxThetaDeg));
  const worstBeta = Math.max(0, ...summary.results.map((r) => r.maxBetaDeg));
  const worstCurr = Math.max(0, ...summary.results.map((r) => r.maxCurrentA));
  const m = summary.spectrum.margins;
  const unstable = !m.stable || summary.results.some((r) => !r.stable);
  const f1Hz = summary.flexParams.freqModesHz[0];
  const ki = params.ki ?? 0;
  const delayMs = params.calcDelayMs ?? 15;
  const betaMax = params.betaMaxDeg || 8.0;

  return `
    <svg class="simulink-svg" viewBox="0 0 920 265" width="100%" role="img" aria-label="${tr("Schéma-bloc Simulink boucle d'attitude décollage", 'Simulink block diagram: liftoff attitude loop')}">
      <defs>
        <marker id="sl-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#60a5fa" />
        </marker>
        <marker id="sl-arr-warn" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#f87171" />
        </marker>
        <marker id="sl-arr-dist" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
        </marker>
      </defs>

      <!-- Grille de fond légère façon Simulink -->
      <rect x="2" y="2" width="916" height="261" rx="10" fill="#09101d" stroke="#1e2d48" />
      <text x="16" y="20" fill="#64748b" font-size="9.5" font-family="ui-monospace,monospace">${esc(tr('BOUCLE FERMÉE TVC', 'TVC CLOSED LOOP'))} — ${esc(vehicleName.toUpperCase())} · ${esc(tr('Cliquez un bloc pour l’inspecter et le régler', 'Click a block to inspect and tune it'))}</text>

      <!-- Flèches chaîne directe -->
      <line x1="108" y1="92" x2="142" y2="92" stroke="#60a5fa" stroke-width="1.8" marker-end="url(#sl-arr)" />
      <line x1="172" y1="92" x2="206" y2="92" stroke="#60a5fa" stroke-width="1.8" marker-end="url(#sl-arr)" />
      <line x1="340" y1="92" x2="372" y2="92" stroke="#60a5fa" stroke-width="1.8" marker-end="url(#sl-arr)" />
      <line x1="454" y1="92" x2="484" y2="92" stroke="${summary.anySaturatedGimbal ? '#f87171' : '#60a5fa'}" stroke-width="1.8" marker-end="url(#${summary.anySaturatedGimbal ? 'sl-arr-warn' : 'sl-arr'})" />
      <line x1="566" y1="92" x2="598" y2="92" stroke="${summary.anySaturatedCurrent ? '#f87171' : '#60a5fa'}" stroke-width="1.8" marker-end="url(#${summary.anySaturatedCurrent ? 'sl-arr-warn' : 'sl-arr'})" />
      <line x1="712" y1="92" x2="744" y2="92" stroke="${unstable ? '#f87171' : '#60a5fa'}" stroke-width="1.8" marker-end="url(#${unstable ? 'sl-arr-warn' : 'sl-arr'})" />
      <line x1="884" y1="92" x2="906" y2="92" stroke="#60a5fa" stroke-width="1.8" />

      <!-- Perturbation vent (haut -> Fusée) -->
      <line x1="814" y1="26" x2="814" y2="56" stroke="#fbbf24" stroke-width="1.6" stroke-dasharray="3 2" marker-end="url(#sl-arr-dist)" />
      <text x="814" y="21" text-anchor="middle" fill="#fbbf24" font-size="9" font-family="ui-monospace,monospace">${tr('Vent / Rafales', 'Wind / Gusts')} ${flags.windAndDryden ? 'ON' : 'OFF'}</text>

      <!-- Chaîne de retour (Sortie -> IMU -> Notch -> Sommateur) -->
      <polyline points="894,92 894,205 660,205" fill="none" stroke="#60a5fa" stroke-width="1.7" marker-end="url(#sl-arr)" />
      <line x1="530" y1="205" x2="438" y2="205" stroke="#60a5fa" stroke-width="1.7" marker-end="url(#sl-arr)" />
      <polyline points="296,205 157,205 157,108" fill="none" stroke="#60a5fa" stroke-width="1.7" marker-end="url(#sl-arr)" />
      <circle cx="894" cy="92" r="3.5" fill="#38bdf8" />

      <!-- Valeurs en direct sur les fils -->
      <text x="188" y="83" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">e_θ</text>
      <text x="583" y="49" text-anchor="middle" fill="${summary.anySaturatedGimbal ? '#fca5a5' : '#7dd3fc'}" font-size="8.5" font-weight="700" font-family="ui-monospace,monospace">|β|=${worstBeta.toFixed(1)}°</text>
      <text x="729" y="49" text-anchor="middle" fill="${summary.anySaturatedCurrent ? '#fca5a5' : '#7dd3fc'}" font-size="8.5" font-family="ui-monospace,monospace">${worstCurr.toFixed(0)}A</text>
      <text x="894" y="154" text-anchor="end" dx="-6" fill="${unstable ? '#fca5a5' : '#34d399'}" font-size="9" font-weight="700" font-family="ui-monospace,monospace">|θ|=${worstTheta.toFixed(2)}°</text>
      <text x="225" y="198" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">DM=${m.delayMarginMs.toFixed(0)}ms · PM=${m.phaseMarginDeg.toFixed(0)}°</text>

      <!-- Sommateur Σ -->
      <circle cx="157" cy="92" r="14" fill="#131c2e" stroke="#60a5fa" stroke-width="1.8" />
      <text x="157" y="96" text-anchor="middle" fill="#e2e8f0" font-size="13" font-weight="700">Σ</text>
      <text x="139" y="85" fill="#34d399" font-size="10" font-weight="700">+</text>
      <text x="147" y="117" fill="#f87171" font-size="11" font-weight="700">−</text>

      <!-- Blocs cliquables -->
      ${svgBlock({
        id: 'ref',
        x: 16,
        y: 62,
        w: 92,
        h: 60,
        title: tr('Consigne', 'Command'),
        line1: `kick ${params.kickDeg.toFixed(1)}°`,
        line2: `thr ${Math.round(params.throttleMin * 100)}%`,
        selected: selectedBlock === 'ref',
      })}

      ${svgBlock({
        id: 'pid',
        x: 208,
        y: 59,
        w: 132,
        h: 66,
        title: params.gainScheduleEnabled ? tr('PID + Carto', 'PID + Map') : tr('Correcteur PID', 'PID controller'),
        line1: `Kp=${params.kp.toFixed(2)} Kd=${params.kd.toFixed(2)}`,
        line2: `Ki=${ki.toFixed(2)} · ${params.gainScheduleEnabled ? tr('4 pts', '4 pts') : tr('fixe', 'fixed')}`,
        badge: params.gainScheduleEnabled ? tr('CARTO', 'MAP') : tr('FIXE', 'FIXED'),
        badgeColor: params.gainScheduleEnabled ? '#34d399' : '#38bdf8',
        selected: selectedBlock === 'pid',
        alert: unstable,
      })}

      ${svgBlock({
        id: 'delay',
        x: 374,
        y: 62,
        w: 80,
        h: 60,
        title: tr('Retard', 'Delay'),
        line1: `τ = ${delayMs} ms`,
        line2: 'e^(-τs)',
        selected: selectedBlock === 'delay',
        alert: m.delayMarginMs - delayMs < 80,
      })}

      ${svgBlock({
        id: 'sat',
        x: 486,
        y: 62,
        w: 80,
        h: 60,
        title: tr('Butée TVC', 'TVC stop'),
        line1: `±${betaMax.toFixed(1)}°`,
        line2: summary.anySaturatedGimbal ? tr('SATURÉ !', 'SATURATED!') : tr('linéaire', 'linear'),
        badge: summary.anySaturatedGimbal ? 'SAT' : undefined,
        badgeColor: '#f87171',
        selected: selectedBlock === 'sat',
        alert: summary.anySaturatedGimbal,
      })}

      ${svgBlock({
        id: 'ema',
        x: 600,
        y: 59,
        w: 112,
        h: 66,
        title: tr('EMA ordre 5', '5th-order EMA'),
        line1: flags.emaActuator5thOrder ? 'i_max = 95 A' : tr('Idéal (2b)', 'Ideal (2b)'),
        line2: tr(`pic ${worstCurr.toFixed(0)} A`, `peak ${worstCurr.toFixed(0)} A`),
        badge: summary.anySaturatedCurrent ? '95A!' : flags.emaActuator5thOrder ? 'ON' : 'OFF',
        badgeColor: summary.anySaturatedCurrent ? '#f87171' : flags.emaActuator5thOrder ? '#38bdf8' : '#64748b',
        selected: selectedBlock === 'ema',
        alert: summary.anySaturatedCurrent,
        disabled: !flags.emaActuator5thOrder,
      })}

      ${svgBlock({
        id: 'plant',
        x: 746,
        y: 56,
        w: 138,
        h: 72,
        title: tr('Fusée (17 états)', 'Rocket (17 states)'),
        line1: `f₁=${f1Hz.toFixed(2)}Hz · D1=${flags.distributedAeroFlex ? 'ON' : 'OFF'}`,
        line2: `Flex=${flags.flexBending3D ? 'ON' : 'OFF'} Slosh=${flags.slosh3D ? 'ON' : 'OFF'}`,
        badge: unstable ? tr('INSTAB', 'UNSTABLE') : tr('STABLE', 'STABLE'),
        badgeColor: unstable ? '#f87171' : '#34d399',
        selected: selectedBlock === 'plant',
        alert: unstable,
      })}

      ${svgBlock({
        id: 'imu',
        x: 532,
        y: 174,
        w: 126,
        h: 62,
        title: tr('Capteur IMU', 'IMU sensor'),
        line1: flags.imuModalSlope ? 'θ + ψ₁η₁ + ψ₂η₂' : tr('θ pur (2b)', 'pure θ (2b)'),
        line2: `ψ₁=${summary.flexParams.psiImu[0].toFixed(4)}`,
        badge: flags.imuModalSlope ? tr('COUP', 'MODAL') : tr('PUR', 'PURE'),
        badgeColor: flags.imuModalSlope ? '#fbbf24' : '#64748b',
        selected: selectedBlock === 'imu',
        disabled: !flags.imuModalSlope,
      })}

      ${svgBlock({
        id: 'notch',
        x: 298,
        y: 174,
        w: 138,
        h: 62,
        title: tr('Filtre Notch', 'Notch filter'),
        line1: `f₀ = ${params.notchF0Hz.toFixed(2)} Hz`,
        line2: `ζn=${params.notchZetaNum.toFixed(2)} / ζd=${params.notchZetaDen.toFixed(2)}`,
        badge: params.useNotch ? 'ON' : tr('BYPASS', 'BYPASS'),
        badgeColor: params.useNotch ? '#34d399' : '#fbbf24',
        selected: selectedBlock === 'notch',
        disabled: !params.useNotch,
      })}
    </svg>
  `;
}

export function renderLandingSimulinkSvg(
  params: LandingRegulatorParams,
  returnFlags: ReturnPhysicsFlags,
  evals: readonly LandingScenarioEval[],
  selectedBlock: LandingSimulinkBlockId,
): string {
  const anyFail = evals.some((e) => e.status === 'fail');
  const anySat = evals.some((e) => e.saturatedGimbal);
  const worstX = Math.max(0, ...evals.map((e) => Math.abs(e.xContactM)));
  const worstG = Math.max(0, ...evals.map((e) => e.maxGimbalDeg));
  const lawShort =
    params.guidanceLaw === 'convex-free-tf'
      ? tr('Convexe t_f*', 'Convex t_f*')
      : params.guidanceLaw === 'closed-form-spring'
        ? tr('ZEM/ZEV + ressort', 'ZEM/ZEV + spring')
        : 'Hoverslam 1D';

  return `
    <svg class="simulink-svg" viewBox="0 0 920 250" width="100%" role="img" aria-label="${tr('Schéma-bloc Simulink retour sur Terre', 'Simulink block diagram: return to Earth')}">
      <defs>
        <marker id="sl-arr-l" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
        </marker>
        <marker id="sl-arr-lerr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#f87171" />
        </marker>
      </defs>

      <rect x="2" y="2" width="916" height="246" rx="10" fill="#09101d" stroke="#1e2d48" />
      <text x="16" y="20" fill="#64748b" font-size="9.5" font-family="ui-monospace,monospace">${esc(tr('BOUCLE FERMÉE RETOUR 1er ÉTAGE — FALCON 9 BLOCK 5 · Cliquez un bloc pour le régler', '1st-STAGE RETURN CLOSED LOOP — FALCON 9 BLOCK 5 · Click a block to tune it'))}</text>

      <!-- Chaîne directe -->
      <line x1="126" y1="88" x2="170" y2="88" stroke="#34d399" stroke-width="1.8" marker-end="url(#sl-arr-l)" />
      <line x1="200" y1="88" x2="246" y2="88" stroke="#34d399" stroke-width="1.8" marker-end="url(#sl-arr-l)" />
      <line x1="436" y1="88" x2="486" y2="88" stroke="${anySat ? '#f87171' : '#34d399'}" stroke-width="1.8" marker-end="url(#${anySat ? 'sl-arr-lerr' : 'sl-arr-l'})" />
      <line x1="654" y1="88" x2="704" y2="88" stroke="${anyFail ? '#f87171' : '#34d399'}" stroke-width="1.8" marker-end="url(#${anyFail ? 'sl-arr-lerr' : 'sl-arr-l'})" />
      <line x1="876" y1="88" x2="904" y2="88" stroke="#34d399" stroke-width="1.8" />

      <!-- Retour -->
      <polyline points="892,88 892,195 574,195" fill="none" stroke="#34d399" stroke-width="1.7" marker-end="url(#sl-arr-l)" />
      <polyline points="384,195 185,195 185,104" fill="none" stroke="#34d399" stroke-width="1.7" marker-end="url(#sl-arr-l)" />
      <circle cx="892" cy="88" r="3.5" fill="#34d399" />

      <!-- Valeurs live -->
      <text x="462" y="77" text-anchor="middle" fill="${anySat ? '#fca5a5' : '#6ee7b7'}" font-size="8.8" font-family="ui-monospace,monospace">δ=${worstG.toFixed(1)}°</text>
      <text x="890" y="146" text-anchor="end" dx="-6" fill="${anyFail ? '#fca5a5' : '#6ee7b7'}" font-size="9" font-weight="700" font-family="ui-monospace,monospace">|x|max=${worstX.toFixed(1)}m</text>

      <!-- Sommateur -->
      <circle cx="185" cy="88" r="14" fill="#131c2e" stroke="#34d399" stroke-width="1.8" />
      <text x="185" y="92" text-anchor="middle" fill="#e2e8f0" font-size="13" font-weight="700">Σ</text>

      ${svgBlock({
        id: 'target',
        x: 16,
        y: 58,
        w: 110,
        h: 60,
        title: tr('Cible Barge', 'Barge target'),
        line1: 'x=0 · z=0',
        line2: tr(`porte ${params.gateAltM} m`, `gate ${params.gateAltM} m`),
        selected: selectedBlock === 'target',
      })}

      ${svgBlock({
        id: 'guidance',
        x: 248,
        y: 54,
        w: 188,
        h: 68,
        title: lawShort,
        line1: `corr=${params.corridorFrac.toFixed(2)} · tilt≤${params.maxTiltDeg}°`,
        line2: `t_lead=${params.lateralLeadS.toFixed(1)}s · ω=${params.wLat.toFixed(2)}`,
        badge: 'GNC',
        badgeColor: '#34d399',
        selected: selectedBlock === 'guidance',
      })}

      ${svgBlock({
        id: 'actuators',
        x: 488,
        y: 54,
        w: 166,
        h: 68,
        title: tr('TVC + Grid Fins', 'TVC + Grid Fins'),
        line1: tr(`Cardan ±10° (pic ${worstG.toFixed(1)}°)`, `Gimbal ±10° (peak ${worstG.toFixed(1)}°)`),
        line2: `${tr('Transsonique', 'Transonic')}: ${returnFlags.enableGridFinTransonicLoss ? 'ON' : 'OFF'}`,
        badge: anySat ? 'SAT' : 'OK',
        badgeColor: anySat ? '#f87171' : '#38bdf8',
        selected: selectedBlock === 'actuators',
        alert: anySat,
      })}

      ${svgBlock({
        id: 'booster',
        x: 706,
        y: 54,
        w: 170,
        h: 68,
        title: tr('1er Étage F9', 'F9 1st Stage'),
        line1: `${tr('Écrantage', 'Shielding')}: ${returnFlags.enableRetroScreening ? 'ON' : 'OFF'}`,
        line2: tr(`${evals.filter((e) => e.status === 'pass').length}/${evals.length} posés`, `${evals.filter((e) => e.status === 'pass').length}/${evals.length} landed`),
        badge: anyFail ? tr('ÉCHEC', 'FAILED') : tr('POSÉ', 'LANDED'),
        badgeColor: anyFail ? '#f87171' : '#34d399',
        selected: selectedBlock === 'booster',
        alert: anyFail,
      })}

      ${svgBlock({
        id: 'mass_est',
        x: 386,
        y: 164,
        w: 186,
        h: 62,
        title: tr('Estimateur masse k_m', 'Mass estimator k_m'),
        line1: returnFlags.enableMassEstimator ? tr('Recalage actif (2b)', 'Calibration active (2b)') : tr('Désactivé (2b)', 'Disabled (2b)'),
        line2: tr('Compensation Δm en vol', 'In-flight Δm compensation'),
        badge: returnFlags.enableMassEstimator ? 'ON' : 'OFF',
        badgeColor: returnFlags.enableMassEstimator ? '#34d399' : '#fbbf24',
        selected: selectedBlock === 'mass_est',
        disabled: !returnFlags.enableMassEstimator,
      })}
    </svg>
  `;
}

/** Génère un chronogramme SVG compact pour un scénario de calibration (dans un accordéon). */
export function renderChronogramSvg(sc: CalibrationScenarioDef): string {
  const w = 420;
  const h = 104;
  const padL = 34;
  const padR = 12;
  const padT = 18;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const allX = sc.series.flatMap((s) => s.points.map((p) => p.x));
  const xMin = Math.min(0, ...allX);
  const xMax = Math.max(1, ...allX);

  const toX = (x: number) => padL + ((x - xMin) / Math.max(xMax - xMin, 1e-6)) * plotW;

  const paths = sc.series
    .map((s) => {
      const ys = s.points.map((p) => p.y);
      const yMin = Math.min(0, ...ys);
      const yMax = Math.max(1, ...ys);
      const span = Math.max(yMax - yMin, 1e-6);
      const toY = (y: number) => padT + plotH - ((y - yMin) / span) * plotH;
      const d = s.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.x).toFixed(1)},${toY(p.y).toFixed(1)}`)
        .join(' ');
      const y0 = toY(0);
      const areaD = `${d} L${toX(s.points[s.points.length - 1]!.x).toFixed(1)},${y0.toFixed(1)} L${toX(s.points[0]!.x).toFixed(1)},${y0.toFixed(1)} Z`;
      return `
        <path d="${areaD}" fill="${s.color}" fill-opacity="0.12" />
        <path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" />
      `;
    })
    .join('');

  const legend = sc.series
    .map((s, idx) => {
      const ys = s.points.map((p) => p.y);
      const peak = Math.max(...ys.map((v) => Math.abs(v)));
      const sign = ys.some((v) => v < 0) && !ys.some((v) => v > 0) ? '-' : '';
      return `<g transform="translate(${padL + idx * 170}, 11)">
        <rect x="0" y="-7" width="10" height="3" fill="${s.color}" rx="1.5" />
        <text x="14" y="-3" fill="#cbd5e1" font-size="8.8" font-family="ui-monospace,monospace">${esc(s.label)}: ${sign}${peak.toFixed(1)} ${esc(s.unit)}</text>
      </g>`;
    })
    .join('');

  return `
    <svg class="chrono-svg" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${tr('Chronogramme', 'Timing diagram')} ${esc(sc.title)}">
      <rect x="0" y="0" width="${w}" height="${h}" rx="6" fill="#0b1222" stroke="#1e2d48" />
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#334155" />
      <line x1="${padL}" y1="${padT + plotH / 2}" x2="${w - padR}" y2="${padT + plotH / 2}" stroke="#1e293b" stroke-dasharray="3 3" />
      ${paths}
      ${legend}
      <text x="${padL}" y="${h - 6}" fill="#64748b" font-size="8.5" font-family="ui-monospace,monospace">${xMin.toFixed(0)}</text>
      <text x="${padL + plotW / 2}" y="${h - 6}" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${esc(sc.xAxisLabel)}</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="#64748b" font-size="8.5" font-family="ui-monospace,monospace">${xMax.toFixed(1)}</text>
    </svg>
  `;
}

/** Génère le graphe SVG des courbes de cartographie (Gain Scheduling Kp, Kd, Notch f0). */
export function renderGainScheduleSvg(
  schedule: readonly GainSchedulePoint[],
  enabled: boolean,
): string {
  const w = 520;
  const h = 152;
  const padL = 36;
  const padR = 16;
  const padT = 22;
  const padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  if (schedule.length < 2) {
    return `<svg viewBox="0 0 ${w} ${h}" width="100%"><rect width="${w}" height="${h}" fill="#0b1222" /></svg>`;
  }

  const maxVal = Math.max(
    1,
    ...schedule.map((p) => Math.max(p.kp, p.kd, p.notchF0Hz)),
  ) * 1.15;
  const toX = (i: number) => padL + (i / (schedule.length - 1)) * plotW;
  const toY = (v: number) => padT + plotH - (v / maxVal) * plotH;

  const makeCurve = (getter: (p: GainSchedulePoint) => number, color: string) => {
    const pts = schedule.map((p, i) => ({ x: toX(i), y: toY(getter(p)) }));
    const d = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const dots = pts
      .map((pt) => `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.5" fill="${color}" stroke="#09101d" stroke-width="1.2" />`)
      .join('');
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${enabled ? 2.2 : 1.4}" ${enabled ? '' : 'stroke-dasharray="4 3"'} />${dots}`;
  };

  const labels = schedule
    .map(
      (p, i) =>
        `<text x="${toX(i).toFixed(1)}" y="${h - 14}" text-anchor="${i === 0 ? 'start' : i === schedule.length - 1 ? 'end' : 'middle'}" fill="#94a3b8" font-size="8.0" font-family="ui-monospace,monospace">${esc(p.stateflowState ? FLIGHT_STATEFLOW_META[p.stateflowState].shortLabel : (p.phase.split(' ')[0] ?? p.phase))}</text>
         <text x="${toX(i).toFixed(1)}" y="${h - 4}" text-anchor="${i === 0 ? 'start' : i === schedule.length - 1 ? 'end' : 'middle'}" fill="#64748b" font-size="7.5" font-family="ui-monospace,monospace">q=${p.qDynKpa}kPa · M=${p.mach}</text>`,
    )
    .join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${tr('Courbes de cartographie Gain Scheduling', 'Gain scheduling map curves')}">
      <rect x="0" y="0" width="${w}" height="${h}" rx="6" fill="#0b1222" stroke="#1e2d48" />
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#334155" />
      <line x1="${padL}" y1="${padT + plotH / 2}" x2="${w - padR}" y2="${padT + plotH / 2}" stroke="#1e293b" stroke-dasharray="3 3" />
      ${makeCurve((p) => p.kp, '#38bdf8')}
      ${makeCurve((p) => p.kd, '#34d399')}
      ${makeCurve((p) => p.notchF0Hz, '#fbbf24')}
      ${labels}
      <text x="${padL - 5}" y="${padT + 4}" text-anchor="end" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">${maxVal.toFixed(1)}</text>
      <text x="${padL - 5}" y="${padT + plotH}" text-anchor="end" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">0</text>
      <g transform="translate(${padL + 4}, 13)">
        <rect x="0" y="-7" width="10" height="3" fill="#38bdf8" /><text x="14" y="-3" fill="#cbd5e1" font-size="8.8" font-family="ui-monospace,monospace">Kp</text>
        <rect x="46" y="-7" width="10" height="3" fill="#34d399" /><text x="60" y="-3" fill="#cbd5e1" font-size="8.8" font-family="ui-monospace,monospace">Kd</text>
        <rect x="92" y="-7" width="10" height="3" fill="#fbbf24" /><text x="106" y="-3" fill="#cbd5e1" font-size="8.8" font-family="ui-monospace,monospace">Notch f₀ [Hz]</text>
        <text x="470" y="-3" text-anchor="end" fill="${enabled ? '#34d399' : '#fbbf24'}" font-size="8.5" font-weight="700" font-family="ui-monospace,monospace">${enabled ? tr('STATEFLOW ACTIF', 'STATEFLOW ACTIVE') : tr('GAINS FIXES (APERÇU)', 'FIXED GAINS (PREVIEW)')}</text>
      </g>
    </svg>
  `;
}

/**
 * Schéma interactif Stateflow des états physiques du lanceur (100 % indépendant du temps t —
 * valable en Vol Auto comme en Vol Libre).
 */
export function renderFlightStateflowSvg(
  selectedState: FlightStateflowId,
  supportsReturn: boolean,
): string {
  const nodes: { id: FlightStateflowId; x: number; y: number; w: number; h: number }[] = [
    { id: 'ON_PAD', x: 14, y: 24, w: 108, h: 46 },
    { id: 'TOWER_CLEAR', x: 158, y: 24, w: 126, h: 46 },
    { id: 'SUBSONIC_ASCENT', x: 326, y: 24, w: 124, h: 46 },
    { id: 'MAX_Q_TRANSONIC', x: 492, y: 24, w: 132, h: 46 },
    { id: 'SUPERSONIC_ASCENT', x: 666, y: 24, w: 130, h: 46 },
    { id: 'EXOATM_COAST', x: 666, y: 112, w: 130, h: 46 },
    ...(supportsReturn
      ? [
          { id: 'ENTRY_DESCENT' as FlightStateflowId, x: 454, y: 112, w: 138, h: 46 },
          { id: 'TERMINAL_LANDING' as FlightStateflowId, x: 240, y: 112, w: 146, h: 46 },
          { id: 'TOUCHDOWN' as FlightStateflowId, x: 34, y: 112, w: 126, h: 46 },
        ]
      : []),
  ];

  const renderNode = (n: { id: FlightStateflowId; x: number; y: number; w: number; h: number }) => {
    const meta = FLIGHT_STATEFLOW_META[n.id];
    const sel = n.id === selectedState;
    return `
      <g data-sf-state="${n.id}" style="cursor:pointer;">
        <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8"
          fill="${sel ? 'rgba(56,189,248,0.18)' : '#0f1a2f'}"
          stroke="${sel ? '#38bdf8' : meta.color}" stroke-width="${sel ? 2.4 : 1.3}" />
        <text x="${n.x + n.w / 2}" y="${n.y + 18}" text-anchor="middle" fill="${meta.color}" font-size="9.2" font-weight="700" font-family="ui-monospace,monospace">${esc(meta.shortLabel)}</text>
        <text x="${n.x + n.w / 2}" y="${n.y + 34}" text-anchor="middle" fill="#cbd5e1" font-size="8.1" font-family="system-ui,sans-serif">${esc(meta.title)}</text>
      </g>
    `;
  };

  return `
    <svg viewBox="0 0 812 ${supportsReturn ? 182 : 176}" width="100%" role="img" aria-label="${tr('Automate physique Stateflow', 'Physical Stateflow automaton')}">
      <defs>
        <marker id="sf-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
        </marker>
      </defs>
      <rect x="0" y="0" width="812" height="${supportsReturn ? 182 : 176}" rx="8" fill="#091120" stroke="#1e2d48" />
      <text x="14" y="15" fill="#7dd3fc" font-size="9" font-weight="700" font-family="ui-monospace,monospace">${tr('STATEFLOW PHYSIQUE (TRANSITIONS SANS HORLOGE t — VOL AUTO &amp; VOL LIBRE)', 'PHYSICAL STATEFLOW (CLOCK-FREE t TRANSITIONS — AUTO &amp; FREE FLIGHT)')}</text>

      <line x1="122" y1="47" x2="156" y2="47" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
      <text x="139" y="40" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">T/W&gt;1</text>

      <line x1="284" y1="47" x2="324" y2="47" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
      <text x="304" y="40" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">h&gt;h_tour</text>

      <line x1="450" y1="47" x2="490" y2="47" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
      <text x="470" y="40" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">q≥15kPa</text>

      <line x1="624" y1="47" x2="664" y2="47" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
      <text x="644" y="40" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">M&gt;1.35</text>

      <line x1="731" y1="70" x2="731" y2="110" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
      <text x="738" y="94" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">${tr('T≈0 (MECO/libre)', 'T≈0 (MECO/free)')}</text>

      <path d="M 388 70 L 388 90 L 700 90 L 700 110" fill="none" stroke="#475569" stroke-width="1.1" stroke-dasharray="3 3" marker-end="url(#sf-arr)" />
      <text x="530" y="86" text-anchor="middle" fill="#64748b" font-size="7.1" font-family="ui-monospace,monospace">${tr('coupure gaz vol libre', 'free-flight throttle cut')}</text>

      ${
        supportsReturn
          ? `
        <line x1="666" y1="135" x2="594" y2="135" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
        <text x="630" y="128" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">v_z&lt;-10</text>

        <line x1="454" y1="135" x2="388" y2="135" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
        <text x="421" y="128" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">h≤3.5km</text>

        <line x1="240" y1="135" x2="162" y2="135" stroke="#64748b" stroke-width="1.4" marker-end="url(#sf-arr)" />
        <text x="201" y="128" text-anchor="middle" fill="#94a3b8" font-size="7.2" font-family="ui-monospace,monospace">h≤0.6m</text>
      `
          : ''
      }

      ${nodes.map(renderNode).join('')}
    </svg>
  `;
}

/** Courbe d'apprentissage SVG du Réseau de Neurones MLP (Score / Loss par génération). */
export function renderNeuralLearningSvg(
  history: readonly NeuralTrainingStep[],
  title = tr('Courbe d’apprentissage Réseau de Neurones (ES 1+λ)', 'Neural network learning curve (ES 1+λ)'),
): string {
  if (history.length < 2) return '';
  const w = 480;
  const h = 135;
  const padL = 38;
  const padR = 16;
  const padT = 22;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxGen = Math.max(1, history[history.length - 1]!.gen);
  const scores = history.map((p) => p.score);
  const minS = Math.min(...scores) * 0.92;
  const maxS = Math.max(...scores, minS + 0.2) * 1.05;

  const toX = (gen: number) => padL + (gen / maxGen) * plotW;
  const toY = (s: number) => padT + plotH - ((s - minS) / Math.max(maxS - minS, 1e-4)) * plotH;
  const d = history
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.gen).toFixed(1)},${toY(p.score).toFixed(1)}`)
    .join(' ');
  const first = history[0]!;
  const last = history[history.length - 1]!;

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(title)}">
      <rect x="0" y="0" width="${w}" height="${h}" rx="6" fill="#0b1222" stroke="#1e2d48" />
      <text x="${padL}" y="14" fill="#c084fc" font-size="8.8" font-weight="700" font-family="ui-monospace,monospace">${esc(title)}</text>
      <text x="${w - padR}" y="14" text-anchor="end" fill="#34d399" font-size="8.4" font-family="ui-monospace,monospace">Gen 0: ${first.score.toFixed(2)} → Gen ${last.gen}: ${last.score.toFixed(2)}</text>
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#334155" />
      <path d="${d}" fill="none" stroke="#c084fc" stroke-width="2.2" />
      ${history
        .map((p) => `<circle cx="${toX(p.gen).toFixed(1)}" cy="${toY(p.score).toFixed(1)}" r="2.8" fill="#e879f9" />`)
        .join('')}
      <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" fill="#64748b" font-size="7.8" font-family="ui-monospace,monospace">${maxS.toFixed(2)}</text>
      <text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" fill="#64748b" font-size="7.8" font-family="ui-monospace,monospace">${minS.toFixed(2)}</text>
      <text x="${padL}" y="${h - 6}" fill="#64748b" font-size="7.8" font-family="ui-monospace,monospace">Gen 0</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="#64748b" font-size="7.8" font-family="ui-monospace,monospace">Gen ${maxGen}</text>
    </svg>
  `;
}

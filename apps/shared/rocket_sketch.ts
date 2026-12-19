/**
 * Générateur SVG partagé des silhouettes de lanceurs (Falcon 9 Block 5 vs Micro-lanceur générique N2)
 * avec calques physiques illustrés selon le phénomène sélectionné (étape 2b et Catalogue physiques).
 * 100 % présentationnel : zéro calcul physique ici.
 */

import { tr } from '@projetfusee/specs';

export type SketchVehicleId = 'veh-falcon9-b5' | 'veh-generique-n2';

export interface RocketSketchOptions {
  readonly vehicleId: SketchVehicleId;
  readonly selectedPhenomenonId?: string | null;
  readonly highlightedParts?: ReadonlySet<string>;
  readonly disabledParts?: ReadonlySet<string>;
  readonly compact?: boolean;
}

function partClass(
  part: string,
  highlighted?: ReadonlySet<string>,
  disabled?: ReadonlySet<string>,
): string {
  const cls = ['rocket-part'];
  if (highlighted?.has(part)) cls.push('hl');
  if (disabled?.has(part)) cls.push('off');
  return cls.join(' ');
}

/** Calque vectoriel illustrant le phénomène physique actuellement sélectionné. */
function renderPhysicsOverlay(phenId: string | null | undefined, vehicleId: SketchVehicleId): string {
  if (!phenId) return '';
  const isF9 = vehicleId === 'veh-falcon9-b5';
  const cx = isF9 ? 130 : 148; // axe longitudinal du lanceur dans viewBox 0 0 260 470

  switch (phenId) {
    case 'flexion': {
      // Déformée modale 1er mode + pentes ψ_imu et φ_g + 6 stations D1
      const yTop = isF9 ? 65 : 88;
      const yBot = isF9 ? 368 : 352;
      const yMid = (yTop + yBot) * 0.5;
      const yImu = isF9 ? 138 : 142;
      const stations = [0, 1, 2, 3, 4, 5].map((i) => {
        const y = yTop + 18 + (i / 5) * (yBot - yTop - 36);
        const len = 18 + Math.sin((i / 5) * Math.PI) * 14;
        return `<line x1="${cx - 48}" y1="${y.toFixed(1)}" x2="${(cx - 48 + len).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#f59e0b" stroke-width="1.6" marker-end="url(#arr-warn)" />`;
      });
      return `
        <g class="phys-overlay">
          <path d="M ${cx + 12} ${yTop} Q ${cx - 18} ${yMid} ${cx + 14} ${yBot}" fill="none" stroke="#38bdf8" stroke-width="2.4" stroke-dasharray="5 3" />
          <circle cx="${cx - 3}" cy="${yImu}" r="3.5" fill="#38bdf8" />
          <line x1="${cx - 3}" y1="${yImu}" x2="${cx - 22}" y2="${yImu - 22}" stroke="#38bdf8" stroke-width="1.8" marker-end="url(#arr-cyan)" />
          <text x="${cx + 22}" y="${yImu - 4}" fill="#7dd3fc" font-size="9" font-family="monospace">${tr('ψ_imu (pente)', 'ψ_imu (slope)')}</text>
          <circle cx="${cx + 13}" cy="${yBot}" r="3.5" fill="#34d399" />
          <text x="${cx + 22}" y="${yBot - 2}" fill="#6ee7b7" font-size="9" font-family="monospace">${tr('φ_g (cardan)', 'φ_g (gimbal)')}</text>
          ${stations.join('')}
          <text x="${cx - 64}" y="${yTop + 8}" fill="#fbbf24" font-size="8.5" font-family="monospace">${tr('D1 (6 tronçons)', 'D1 (6 segments)')}</text>
        </g>`;
    }

    case 'ballottement': {
      const ySurf = isF9 ? 205 : 208;
      const w = isF9 ? 20 : 18;
      return `
        <g class="phys-overlay">
          <path d="M ${cx - w} ${ySurf + 6} Q ${cx - w * 0.4} ${ySurf - 6} ${cx} ${ySurf} T ${cx + w} ${ySurf - 6} L ${cx + w} ${ySurf + 36} L ${cx - w} ${ySurf + 36} Z" fill="rgba(56,189,248,0.38)" stroke="#38bdf8" stroke-width="1.8" />
          <line x1="${cx}" y1="${ySurf - 26}" x2="${cx + 12}" y2="${ySurf + 2}" stroke="#fbbf24" stroke-width="1.6" stroke-dasharray="3 2" />
          <circle cx="${cx + 12}" cy="${ySurf + 2}" r="4.5" fill="#fbbf24" stroke="#0b101b" stroke-width="1" />
          <path d="M ${cx - 10} ${ySurf + 14} Q ${cx} ${ySurf + 22} ${cx + 14} ${ySurf + 12}" fill="none" stroke="#fbbf24" stroke-width="1.3" marker-end="url(#arr-warn)" />
          <rect x="${cx + 24}" y="${ySurf - 18}" width="84" height="32" rx="4" fill="rgba(7,13,24,0.84)" stroke="rgba(56,189,248,0.35)" />
          <text x="${cx + 30}" y="${ySurf - 5}" fill="#7dd3fc" font-size="8.5" font-family="monospace">${tr('Surface libre', 'Free surface')}</text>
          <text x="${cx + 30}" y="${ySurf + 8}" fill="#fde68a" font-size="8.5" font-family="monospace">m_s, f_slosh</text>
        </g>`;
    }

    case 'vent': {
      const ys = [115, 165, 215, 265, 315];
      return `
        <g class="phys-overlay">
          ${ys
            .map(
              (y, i) =>
                `<line x1="16" y1="${y}" x2="${cx - 34 + (i % 2) * 8}" y2="${y}" stroke="#38bdf8" stroke-width="${i === 2 ? 2.4 : 1.5}" stroke-dasharray="${i % 2 ? '6 3' : ''}" marker-end="url(#arr-cyan)" />`,
            )
            .join('')}
          <rect x="8" y="84" width="102" height="16" rx="3" fill="rgba(7,13,24,0.82)" />
          <text x="12" y="95" fill="#7dd3fc" font-size="8.2" font-family="monospace">${tr('Rafale 1-cos+Dryden', '1-cos + Dryden gust')}</text>
          <path d="M ${cx} 74 L ${cx + 24} 38" stroke="#fbbf24" stroke-width="1.8" marker-end="url(#arr-warn)" />
          <line x1="${cx}" y1="74" x2="${cx}" y2="34" stroke="#94a3b8" stroke-width="1.1" stroke-dasharray="3 2" />
          <text x="${cx + 28}" y="44" fill="#fde68a" font-size="8.5" font-family="monospace">α (v_air)</text>
        </g>`;
    }

    case 'aero-basculement': {
      const yCp = isF9 ? 168 : 165;
      const yCg = isF9 ? 268 : 258;
      return `
        <g class="phys-overlay">
          <path d="M ${cx - 42} 84 Q ${cx} 12 ${cx + 42} 84" fill="none" stroke="#f59e0b" stroke-width="2" stroke-dasharray="4 3" />
          <text x="${cx + 26}" y="42" fill="#fde68a" font-size="8.5" font-family="monospace">${tr('Onde M≈1', 'M≈1 shock wave')}</text>
          <circle cx="${cx}" cy="${yCp}" r="5" fill="#f87171" stroke="#fff" stroke-width="1.2" />
          <text x="${cx + 28}" y="${yCp + 3}" fill="#fca5a5" font-size="9" font-family="monospace">${tr('CP (centre de poussée aéro)', 'CP (aero center of pressure)')}</text>
          <line x1="${cx - 46}" y1="${yCp}" x2="${cx - 10}" y2="${yCp}" stroke="#f87171" stroke-width="2.2" marker-end="url(#arr-err)" />
          <circle cx="${cx}" cy="${yCg}" r="5" fill="#34d399" stroke="#fff" stroke-width="1.2" />
          <text x="${cx + 28}" y="${yCg + 3}" fill="#6ee7b7" font-size="9" font-family="monospace">${tr('CG (masse)', 'CG (mass)')}</text>
          <line x1="${cx + 18}" y1="${yCp}" x2="${cx + 18}" y2="${yCg}" stroke="#e2e8f0" stroke-width="1.2" stroke-dasharray="2 2" />
          <text x="${cx + 28}" y="${(yCp + yCg) * 0.5 + 3}" fill="#e2e8f0" font-size="8.5" font-family="monospace">${tr('q·α (instable)', 'q·α (unstable)')}</text>
        </g>`;
    }

    case 'actionneur':
    case 'tail-wags-dog': {
      const yNoz = isF9 ? 378 : 358;
      const yCg = isF9 ? 268 : 258;
      return `
        <g class="phys-overlay">
          <line x1="${cx}" y1="${yCg}" x2="${cx}" y2="${yNoz}" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="3 2" />
          <text x="${cx + 28}" y="${(yCg + yNoz) * 0.5}" fill="#cbd5e1" font-size="9" font-family="monospace">${tr('l_g (bras)', 'l_g (arm)')}</text>
          <line x1="${cx}" y1="${yNoz}" x2="${cx - 24}" y2="${yNoz + 52}" stroke="#fbbf24" stroke-width="2.6" marker-end="url(#arr-warn)" />
          <path d="M ${cx - 14} ${yNoz + 32} A 34 34 0 0 0 ${cx + 14} ${yNoz + 32}" fill="none" stroke="#38bdf8" stroke-width="1.8" />
          <text x="${cx + 24}" y="${yNoz + 24}" fill="#7dd3fc" font-size="9" font-family="monospace">β ±8° (EMA)</text>
          ${
            phenId === 'tail-wags-dog'
              ? `<line x1="${cx + 22}" y1="${yNoz + 4}" x2="${cx - 14}" y2="${yNoz + 4}" stroke="#f87171" stroke-width="2" marker-end="url(#arr-err)" />
                 <text x="${cx + 24}" y="${yNoz + 10}" fill="#fca5a5" font-size="8.5" font-family="monospace">m_e l_e β̈ (TWD)</text>`
              : `<text x="${cx + 24}" y="${yNoz + 38}" fill="#fde68a" font-size="8.5" font-family="monospace">i_q ≤ 95 A</text>`
          }
        </g>`;
    }

    case 'capteur':
    case 'regulateur':
    case 'notch': {
      const yImu = isF9 ? 138 : 142;
      const yTvc = isF9 ? 364 : 344;
      return `
        <g class="phys-overlay">
          <circle cx="${cx}" cy="${yImu}" r="7" fill="none" stroke="#38bdf8" stroke-width="2" />
          <path d="M ${cx + 26} ${yImu} C ${cx + 68} ${yImu + 40}, ${cx + 68} ${yTvc - 40}, ${cx + 24} ${yTvc}" fill="none" stroke="#34d399" stroke-width="2" stroke-dasharray="4 2" marker-end="url(#arr-ok)" />
          <text x="${cx + 30}" y="${yImu - 6}" fill="#7dd3fc" font-size="8.5" font-family="monospace">θ_m = θ + ψ·η</text>
          <text x="${cx + 46}" y="${(yImu + yTvc) * 0.5}" fill="#6ee7b7" font-size="8.5" font-family="monospace">${phenId === 'notch' ? 'Notch f₀' : 'PD → β_c'}</text>
          ${
            phenId === 'notch'
              ? `<g transform="translate(${cx - 98}, ${yImu - 12})">
                   <rect x="0" y="0" width="64" height="36" rx="4" fill="#070d18" stroke="#38bdf8" stroke-width="1.2" />
                   <path d="M 6 12 L 24 12 L 32 30 L 40 12 L 58 12" fill="none" stroke="#fbbf24" stroke-width="1.8" />
                   <text x="32" y="10" text-anchor="middle" fill="#7dd3fc" font-size="7.5" font-family="monospace">H_notch(s)</text>
                 </g>`
              : ''
          }
        </g>`;
    }

    case 'pas-de-tir':
    case 'degagement-tour': {
      const yBase = isF9 ? 418 : 408;
      return `
        <g class="phys-overlay">
          <path d="M ${cx - 32} ${yBase - 12} L ${cx - 22} ${yBase - 6} L ${cx - 32} ${yBase}" fill="none" stroke="#fbbf24" stroke-width="2" />
          <path d="M ${cx + 32} ${yBase - 12} L ${cx + 22} ${yBase - 6} L ${cx + 32} ${yBase}" fill="none" stroke="#fbbf24" stroke-width="2" />
          <text x="${cx + 36}" y="${yBase - 4}" fill="#fde68a" font-size="8.5" font-family="monospace">${tr('4 pinces (k, c)', '4 clamps (k, c)')}</text>
          ${
            !isF9
              ? `<line x1="68" y1="120" x2="${cx - 20}" y2="120" stroke="#34d399" stroke-width="2" marker-end="url(#arr-ok)" />
                 <text x="72" y="112" fill="#6ee7b7" font-size="8.5" font-family="monospace">d_tour</text>`
              : `<line x1="${cx - 65}" y1="130" x2="${cx - 22}" y2="130" stroke="#34d399" stroke-width="2" marker-end="url(#arr-ok)" />
                 <text x="${cx - 72}" y="122" fill="#6ee7b7" font-size="8.5" font-family="monospace">${tr('Dégagement', 'Clearance')}</text>`
          }
        </g>`;
    }

    case 'retour-retropropulsion': {
      const yNoz = isF9 ? 388 : 368;
      return `
        <g class="phys-overlay">
          <path d="M ${cx - 46} ${yNoz + 34} Q ${cx} ${yNoz + 10} ${cx + 46} ${yNoz + 34}" fill="none" stroke="#f97316" stroke-width="2.6" />
          <path d="M ${cx - 36} ${yNoz + 44} Q ${cx} ${yNoz + 24} ${cx + 36} ${yNoz + 44}" fill="none" stroke="#fbbf24" stroke-width="1.6" stroke-dasharray="4 3" />
          <line x1="${cx - 26}" y1="${yNoz + 52}" x2="${cx - 26}" y2="${yNoz + 22}" stroke="#f87171" stroke-width="1.8" marker-end="url(#arr-err)" />
          <line x1="${cx + 26}" y1="${yNoz + 52}" x2="${cx + 26}" y2="${yNoz + 22}" stroke="#f87171" stroke-width="1.8" marker-end="url(#arr-err)" />
          <rect x="${cx - 86}" y="${yNoz + 1}" width="172" height="16" rx="4" fill="rgba(7,13,24,0.88)" stroke="rgba(249,115,22,0.45)" />
          <text x="${cx}" y="${yNoz + 12}" text-anchor="middle" fill="#fdba74" font-size="8.4" font-family="monospace">${tr('Écrantage C_D ×0,35 + flux q̇', 'C_D screening ×0.35 + q̇ flux')}</text>
          ${
            isF9
              ? `<polygon points="${cx - 20},140 ${cx - 48},133 ${cx - 48},147" fill="rgba(186,230,253,0.45)" stroke="#7dd3fc" stroke-width="1" />
                 <text x="${cx - 56}" y="128" text-anchor="end" fill="#bae6fd" font-size="8" font-family="monospace">RCS Flip</text>`
              : ''
          }
        </g>`;
    }

    case 'grid-fins-transsonique': {
      const yGf = 158;
      return `
        <g class="phys-overlay">
          <path d="M ${cx - 56} ${yGf + 20} Q ${cx - 36} ${yGf - 8} ${cx - 18} ${yGf + 18}" fill="none" stroke="#f87171" stroke-width="2" stroke-dasharray="3 2" />
          <path d="M ${cx + 56} ${yGf + 20} Q ${cx + 36} ${yGf - 8} ${cx + 18} ${yGf + 18}" fill="none" stroke="#f87171" stroke-width="2" stroke-dasharray="3 2" />
          <line x1="${cx - 44}" y1="${yGf + 4}" x2="${cx - 64}" y2="${yGf + 4}" stroke="#38bdf8" stroke-width="2" marker-end="url(#arr-cyan)" />
          <line x1="${cx + 44}" y1="${yGf + 4}" x2="${cx + 64}" y2="${yGf + 4}" stroke="#38bdf8" stroke-width="2" marker-end="url(#arr-cyan)" />
          <rect x="${cx + 26}" y="${yGf - 26}" width="102" height="16" rx="4" fill="rgba(7,13,24,0.88)" stroke="rgba(248,113,113,0.45)" />
          <text x="${cx + 77}" y="${yGf - 15}" text-anchor="middle" fill="#fca5a5" font-size="8" font-family="monospace">${tr('Étouff. M≈1 (−45 %)', 'Choking M≈1 (−45%)')}</text>
        </g>`;
    }

    case 'guidage-hoverslam-convexe': {
      return `
        <g class="phys-overlay">
          <path d="M 32 76 Q 74 230 ${cx} 418" fill="none" stroke="#34d399" stroke-width="2.2" stroke-dasharray="5 3" marker-end="url(#arr-ok)" />
          <circle cx="${cx}" cy="422" r="8" fill="none" stroke="#34d399" stroke-width="1.8" />
          <text x="20" y="68" fill="#6ee7b7" font-size="9" font-family="monospace">${tr('Trajectoire convexe t_f*', 'Convex trajectory t_f*')}</text>
          <text x="16" y="405" fill="#7dd3fc" font-size="8.5" font-family="monospace">v_z→0 · x→0</text>
          <text x="${cx + 36}" y="405" fill="#fde68a" font-size="8.5" font-family="monospace">k_mass (est.)</text>
        </g>`;
    }

    case 'terre':
    case 'mouvement-6dof': {
      return `
        <g class="phys-overlay">
          <path d="M 14 452 Q ${cx} 410 246 452" fill="rgba(56,189,248,0.12)" stroke="#38bdf8" stroke-width="2" />
          <line x1="${cx}" y1="265" x2="${cx}" y2="322" stroke="#f87171" stroke-width="2.2" marker-end="url(#arr-err)" />
          <text x="${cx + 12}" y="316" fill="#fca5a5" font-size="9" font-family="monospace">g(r,φ) + J₂</text>
          <line x1="${cx}" y1="265" x2="${cx + 42}" y2="265" stroke="#fbbf24" stroke-width="2" marker-end="url(#arr-warn)" />
          <text x="${cx + 12}" y="256" fill="#fde68a" font-size="8.5" font-family="monospace">-2 Ω × v</text>
          <text x="${cx}" y="446" text-anchor="middle" fill="#7dd3fc" font-size="8.5" font-family="monospace">WGS-84 (a, J₂, Ω_E)</text>
        </g>`;
    }

    case 'atmosphere': {
      return `
        <g class="phys-overlay">
          <rect x="8" y="30" width="244" height="110" fill="rgba(56,189,248,0.05)" stroke="rgba(56,189,248,0.22)" stroke-dasharray="3 3" />
          <rect x="8" y="140" width="244" height="135" fill="rgba(56,189,248,0.09)" stroke="rgba(56,189,248,0.25)" stroke-dasharray="3 3" />
          <rect x="8" y="275" width="244" height="145" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.28)" stroke-dasharray="3 3" />
          <text x="14" y="46" fill="#7dd3fc" font-size="8.5" font-family="monospace">${tr('Mésosphère (50–86 km)', 'Mesosphere (50–86 km)')}</text>
          <text x="14" y="156" fill="#7dd3fc" font-size="8.5" font-family="monospace">${tr('Stratosphère (11–50 km)', 'Stratosphere (11–50 km)')}</text>
          <text x="14" y="292" fill="#7dd3fc" font-size="8.5" font-family="monospace">${tr('Troposphère · ρ(h), P(h), a(h)', 'Troposphere · ρ(h), P(h), a(h)')}</text>
        </g>`;
    }

    case 'moteur-chambre':
    case 'tuyere-decollement':
    case 'jet-damping': {
      const yNoz = isF9 ? 386 : 368;
      return `
        <g class="phys-overlay">
          <circle cx="${cx}" cy="${yNoz - 14}" r="11" fill="rgba(251,191,36,0.32)" stroke="#fbbf24" stroke-width="1.8" />
          <text x="${cx + 26}" y="${yNoz - 12}" fill="#fde68a" font-size="8.5" font-family="monospace">${
            phenId === 'moteur-chambre'
              ? 'P_c, ṁ, T(p_a)'
              : phenId === 'tuyere-decollement'
                ? 'x_sep · F_side'
                : '−ṁ l_e² q (Eke)'
          }</text>
          <line x1="${cx}" y1="${yNoz + 2}" x2="${cx}" y2="${yNoz + 44}" stroke="#fbbf24" stroke-width="2.4" marker-end="url(#arr-warn)" />
        </g>`;
    }

    case 'integration':
    case 'linearisation': {
      return `
        <g class="phys-overlay">
          <rect x="14" y="26" width="96" height="48" rx="6" fill="rgba(7,13,24,0.88)" stroke="#38bdf8" stroke-width="1.3" />
          <text x="62" y="44" text-anchor="middle" fill="#7dd3fc" font-size="8.5" font-family="monospace">${
            phenId === 'integration' ? 'RK4 + Strang exp' : tr('17 états / QR', '17 states / QR')
          }</text>
          <text x="62" y="60" text-anchor="middle" fill="#6ee7b7" font-size="8" font-family="monospace">${
            phenId === 'integration' ? 'Float64Array(44)' : 'LFGM · HFGM · PM'
          }</text>
        </g>`;
    }

    default:
      return '';
  }
}

function renderFalcon9Silhouette(opts: RocketSketchOptions): string {
  const hl = opts.highlightedParts;
  const dis = opts.disabledParts;
  const cx = 130;
  return `
    <!-- Coiffe bulbeuse Falcon 9 -->
    <path class="${partClass('coiffe', hl, dis)}" data-part="coiffe"
      d="M ${cx} 20 Q ${cx + 26} 44 ${cx + 25} 84 L ${cx + 18} 96 L ${cx - 18} 96 L ${cx - 25} 84 Q ${cx - 26} 44 ${cx} 20 Z"
      fill="#1e2d47" stroke="#647ea8" stroke-width="1.5" />
    <!-- Étage 2 -->
    <rect class="${partClass('structure', hl, dis)}" data-part="structure"
      x="${cx - 18}" y="96" width="36" height="32" fill="#20314e" stroke="#647ea8" stroke-width="1.4" />
    <!-- Inter-étage noir + IMU / GNC / RCS -->
    <rect class="${partClass('centrale_inertielle', hl, dis)}" data-part="centrale_inertielle"
      x="${cx - 18}" y="128" width="36" height="28" fill="#0f172a" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="145" text-anchor="middle" fill="#94a3b8" font-size="7.5" font-family="monospace">${tr('INTER / IMU', 'INTER / IMU')}</text>
    <!-- Grid fins titane (4, 2 visibles de profil) -->
    <rect class="${partClass('grid_fins', hl, dis)}" data-part="grid_fins"
      x="${cx - 42}" y="154" width="22" height="12" rx="2" fill="#233554" stroke="#7dd3fc" stroke-width="1.4" />
    <rect class="${partClass('grid_fins', hl, dis)}" data-part="grid_fins"
      x="${cx + 20}" y="154" width="22" height="12" rx="2" fill="#233554" stroke="#7dd3fc" stroke-width="1.4" />
    <!-- 1er étage : Réservoir LOX + Slosh -->
    <rect class="${partClass('reservoir_lox', hl, dis)}" data-part="reservoir_lox"
      x="${cx - 18}" y="156" width="36" height="92" fill="#17253d" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="204" text-anchor="middle" fill="#8ea1be" font-size="8" font-family="monospace">LOX</text>
    <!-- 1er étage : Réservoir RP-1 + Structure -->
    <rect class="${partClass('structure', hl, dis)}" data-part="structure"
      x="${cx - 18}" y="248" width="36" height="96" fill="#162238" stroke="#647ea8" stroke-width="1.5" />
    <rect x="${cx - 2.5}" y="166" width="5" height="168" fill="rgba(15,23,42,0.55)" pointer-events="none" />
    <text x="${cx}" y="300" text-anchor="middle" fill="#8ea1be" font-size="8" font-family="monospace">RP-1</text>
    <!-- Baie Octaweb / TVC / EMA -->
    <rect class="${partClass('actionneurs_tvc', hl, dis)}" data-part="actionneurs_tvc"
      x="${cx - 19}" y="344" width="38" height="24" fill="#1e2d4a" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="359" text-anchor="middle" fill="#94a3b8" font-size="7.5" font-family="monospace">EMA/TVC</text>
    <!-- Jambes d'atterrissage carbone repliées -->
    <polygon class="${partClass('jambes', hl, dis)}" data-part="jambes"
      points="${cx - 18},316 ${cx - 32},376 ${cx - 18},368" fill="#111b2e" stroke="#647ea8" stroke-width="1.5" />
    <polygon class="${partClass('jambes', hl, dis)}" data-part="jambes"
      points="${cx + 18},316 ${cx + 32},376 ${cx + 18},368" fill="#111b2e" stroke="#647ea8" stroke-width="1.5" />
    <!-- 9 moteurs Merlin 1D (cluster) -->
    <g class="${partClass('tuyere', hl, dis)}" data-part="tuyere">
      <polygon points="${cx - 17},368 ${cx - 8},368 ${cx - 6},388 ${cx - 19},388" fill="#25344f" stroke="#647ea8" stroke-width="1.2" />
      <polygon points="${cx - 5},368 ${cx + 5},368 ${cx + 7},390 ${cx - 7},390" fill="#2b3d5c" stroke="#647ea8" stroke-width="1.3" />
      <polygon points="${cx + 8},368 ${cx + 17},368 ${cx + 19},388 ${cx + 6},388" fill="#25344f" stroke="#647ea8" stroke-width="1.2" />
    </g>
    <!-- Jet Merlin -->
    <polygon class="${partClass('jet', hl, dis)}" data-part="jet"
      points="${cx - 16},390 ${cx + 16},390 ${cx},426" fill="rgba(251, 191, 36, 0.28)" stroke="#fbbf24" stroke-width="1.2" />
    <!-- Barge OCISLY / Table -->
    <rect class="${partClass('barge', hl, dis)}" data-part="barge"
      x="42" y="428" width="176" height="14" rx="3" fill="#182338" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="438" text-anchor="middle" fill="#8ea1be" font-size="8" font-family="monospace">${tr('Pas de tir / barge OCISLY', 'Launch pad / OCISLY drone ship')}</text>
  `;
}

function renderGeneriqueSilhouette(opts: RocketSketchOptions): string {
  const hl = opts.highlightedParts;
  const dis = opts.disabledParts;
  const cx = 148;
  return `
    <!-- Tour ombilicale (spécifique pas de tir Micro-lanceur) -->
    <g class="${partClass('tour', hl, dis)}" data-part="tour">
      <rect x="34" y="76" width="28" height="340" fill="#121c2e" stroke="#4f668c" stroke-width="1.4" />
      <path d="M 34 116 L 62 156 M 62 116 L 34 156 M 34 196 L 62 236 M 62 196 L 34 236 M 34 276 L 62 316 M 62 276 L 34 316 M 34 356 L 62 396 M 62 356 L 34 396"
        stroke="#364a6b" stroke-width="1" />
      <line x1="62" y1="146" x2="${cx - 22}" y2="146" stroke="#647ea8" stroke-width="2" stroke-dasharray="4 2" />
      <text x="48" y="68" text-anchor="middle" fill="#8ea1be" font-size="8" font-family="monospace">${tr('TOUR', 'TOWER')}</text>
    </g>

    <!-- Coiffe ogivale fine -->
    <path class="${partClass('coiffe', hl, dis)}" data-part="coiffe"
      d="M ${cx} 54 Q ${cx + 21} 92 ${cx + 20} 126 L ${cx - 20} 126 Q ${cx - 21} 92 ${cx} 54 Z"
      fill="#1e2d47" stroke="#647ea8" stroke-width="1.5" />
    <!-- Case à équipements IMU / GNC -->
    <rect class="${partClass('centrale_inertielle', hl, dis)}" data-part="centrale_inertielle"
      x="${cx - 20}" y="126" width="40" height="34" fill="#1a263d" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="146" text-anchor="middle" fill="#94a3b8" font-size="8" font-family="monospace">IMU/GNC</text>
    <!-- Réservoir LOX -->
    <rect class="${partClass('reservoir_lox', hl, dis)}" data-part="reservoir_lox"
      x="${cx - 20}" y="160" width="40" height="84" fill="#16233a" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="205" text-anchor="middle" fill="#8ea1be" font-size="8" font-family="monospace">LOX+Slosh</text>
    <!-- Réservoir CH4 + Structure -->
    <rect class="${partClass('structure', hl, dis)}" data-part="structure"
      x="${cx - 20}" y="244" width="40" height="84" fill="#152036" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="289" text-anchor="middle" fill="#8ea1be" font-size="8" font-family="monospace">CH₄</text>
    <!-- Baie EMA / TVC -->
    <rect class="${partClass('actionneurs_tvc', hl, dis)}" data-part="actionneurs_tvc"
      x="${cx - 20}" y="328" width="40" height="28" fill="#1e2d4a" stroke="#647ea8" stroke-width="1.5" />
    <text x="${cx}" y="345" text-anchor="middle" fill="#94a3b8" font-size="8" font-family="monospace">EMA/TVC</text>
    <!-- Mono-tuyère LOX/CH4 -->
    <polygon class="${partClass('tuyere', hl, dis)}" data-part="tuyere"
      points="${cx - 11},356 ${cx + 11},356 ${cx + 17},386 ${cx - 17},386" fill="#25344f" stroke="#647ea8" stroke-width="1.5" />
    <!-- Jet méthane bleu-or -->
    <polygon class="${partClass('jet', hl, dis)}" data-part="jet"
      points="${cx - 12},386 ${cx + 12},386 ${cx},418" fill="rgba(56, 189, 248, 0.28)" stroke="#38bdf8" stroke-width="1.2" />
    <!-- Table de lancement + pinces de retenue -->
    <rect class="${partClass('barge', hl, dis)}" data-part="barge"
      x="22" y="416" width="214" height="16" rx="3" fill="#182338" stroke="#647ea8" stroke-width="1.5" />
    <text x="129" y="427" text-anchor="middle" fill="#8ea1be" font-size="8" font-family="monospace">${tr('Table de tir + 4 pinces', 'Launch table + 4 clamps')}</text>
  `;
}

export function renderRocketSketchSvg(opts: RocketSketchOptions): string {
  const maxH = opts.compact ? '220px' : '460px';
  const body =
    opts.vehicleId === 'veh-falcon9-b5'
      ? renderFalcon9Silhouette(opts)
      : renderGeneriqueSilhouette(opts);
  const overlay = opts.compact ? '' : renderPhysicsOverlay(opts.selectedPhenomenonId, opts.vehicleId);
  const label = opts.vehicleId === 'veh-falcon9-b5' ? 'Falcon 9 Block 5 · 70 m' : tr('Micro-lanceur N2 · 19 m', 'N2 micro-launcher · 19 m');

  return `
    <svg class="rocket-sketch-svg" viewBox="0 0 260 462" style="width:100%; max-height:${maxH}; display:block; margin:0 auto;">
      <defs>
        <marker id="arr-cyan" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
        </marker>
        <marker id="arr-warn" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
        </marker>
        <marker id="arr-ok" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
        </marker>
        <marker id="arr-err" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#f87171" />
        </marker>
      </defs>
      ${body}
      ${overlay}
      <text x="130" y="457" text-anchor="middle" fill="#64748b" font-size="8" font-family="monospace">${label}</text>
    </svg>
  `;
}

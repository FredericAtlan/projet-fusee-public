import { allocateActuatorGroups } from '@projetfusee/gnc';
import { tr } from '@projetfusee/specs';
import type { VehicleSpec } from '@projetfusee/specs';
import type { AscentEvaluationSummary } from '@projetfusee/analysis';

export interface Step1ActuatorsOptions {
  readonly vehicle: VehicleSpec;
  readonly shortName: string;
  readonly isF9: boolean;
  readonly regTab: 'ascent' | 'landing';
}

/**
 * Étape ① — Inventaire des actionneurs + frise « Qui fonctionne quand ? » + encart « Comment compenser le vent ? ».
 */
export function renderStep1ActuatorsHtml(opts: Step1ActuatorsOptions): string {
  const { isF9, shortName, regTab } = opts;

  const rocketDiagramSvg = isF9
    ? `
      <svg viewBox="0 0 260 360" width="100%" style="max-width:260px; display:block; margin:0 auto;" aria-label="${tr('Schéma actionneurs Falcon 9', 'Falcon 9 actuator diagram')}">
        <defs>
          <linearGradient id="ped-body-f9" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#cbd5e1"/><stop offset="50%" stop-color="#f8fafc"/><stop offset="100%" stop-color="#94a3b8"/>
          </linearGradient>
        </defs>
        <!-- Coiffe / étage 2 -->
        <path d="M115 26 Q130 4 145 26 L145 64 L115 64 Z" fill="url(#ped-body-f9)" opacity="${regTab === 'landing' ? '0.22' : '0.92'}" stroke="#64748b" stroke-width="0.8"/>
        <!-- Inter-étage noir -->
        <rect x="116" y="64" width="28" height="22" fill="#1e293b" stroke="#475569" stroke-width="0.8"/>
        <!-- 1er étage -->
        <rect x="116" y="86" width="28" height="205" rx="2" fill="url(#ped-body-f9)" stroke="#64748b" stroke-width="0.9"/>
        <!-- RCS N2 (violet) -->
        <rect x="109" y="88" width="7" height="10" rx="2" fill="#a78bfa"/>
        <rect x="144" y="88" width="7" height="10" rx="2" fill="#a78bfa"/>
        <path d="M108 93 L90 88 L90 98 Z" fill="#a78bfa" opacity="0.55"/>
        <path d="M152 93 L170 88 L170 98 Z" fill="#a78bfa" opacity="0.55"/>
        <!-- Grid Fins (cyan) -->
        <rect x="98" y="103" width="18" height="9" rx="1.5" fill="#38bdf8" stroke="#0284c7" stroke-width="1"/>
        <rect x="144" y="103" width="18" height="9" rx="1.5" fill="#38bdf8" stroke="#0284c7" stroke-width="1"/>
        <!-- CG -->
        <circle cx="130" cy="${regTab === 'landing' ? '238' : '195'}" r="6.5" fill="#0f172a" stroke="#fbbf24" stroke-width="1.8"/>
        <path d="M130 ${regTab === 'landing' ? '231.5' : '188.5'} L130 ${regTab === 'landing' ? '244.5' : '201.5'} M123.5 ${regTab === 'landing' ? '238' : '195'} L136.5 ${regTab === 'landing' ? '238' : '195'}" stroke="#fbbf24" stroke-width="1.3"/>
        <text x="150" y="${regTab === 'landing' ? '242' : '199'}" fill="#fbbf24" font-size="9.5" font-weight="700">${tr(`CG (${regTab === 'landing' ? 'vide, bas' : 'plein, milieu'})`, `CG (${regTab === 'landing' ? 'empty, low' : 'full, mid'})`)}</text>
        <!-- Jambes -->
        <path d="M116 258 L108 292 L116 290 Z" fill="#34d399" opacity="0.8"/>
        <path d="M144 258 L152 292 L144 290 Z" fill="#34d399" opacity="0.8"/>
        <!-- Tuyères TVC (orange) -->
        <polygon points="118,291 124,291 126,304 116,304" fill="#fb923c"/>
        <polygon points="127,291 133,291 135,305 125,305" fill="#f97316"/>
        <polygon points="136,291 142,291 144,304 134,304" fill="#fb923c"/>
        <path d="M120 306 L130 342 L140 306 Z" fill="#fb923c" opacity="0.55"/>
        <!-- Annotations -->
        <line x1="172" y1="93" x2="195" y2="80" stroke="#a78bfa" stroke-width="1.1"/>
        <text x="198" y="83" fill="#c4b5fd" font-size="9.5" font-weight="700">8× RCS N₂</text>
        <line x1="164" y1="108" x2="195" y2="115" stroke="#38bdf8" stroke-width="1.1"/>
        <text x="198" y="118" fill="#7dd3fc" font-size="9.5" font-weight="700">4× Grid Fins</text>
        <line x1="146" y1="298" x2="188" y2="306" stroke="#fb923c" stroke-width="1.1"/>
        <text x="190" y="309" fill="#fdba74" font-size="9.5" font-weight="700">9× Merlin TVC</text>
        <text x="190" y="321" fill="#94a3b8" font-size="8.2">${tr(`(18 vérins EMA)`, `(18 EMA actuators)`)}</text>
        <line x1="110" y1="278" x2="72" y2="278" stroke="#34d399" stroke-width="1.1"/>
        <text x="8" y="281" fill="#6ee7b7" font-size="9" font-weight="700">${tr(`4× Jambes`, `4× Legs`)}</text>
      </svg>
    `
    : `
      <svg viewBox="0 0 260 340" width="100%" style="max-width:260px; display:block; margin:0 auto;" aria-label="${tr('Schéma actionneurs Micro-lanceur N2', 'N2 micro-launcher actuator diagram')}">
        <defs>
          <linearGradient id="ped-body-n2" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#cbd5e1"/><stop offset="50%" stop-color="#f8fafc"/><stop offset="100%" stop-color="#94a3b8"/>
          </linearGradient>
        </defs>
        <path d="M117 44 Q130 12 143 44 L143 84 L117 84 Z" fill="url(#ped-body-n2)" stroke="#64748b" stroke-width="0.9"/>
        <rect x="117" y="84" width="26" height="190" rx="2" fill="url(#ped-body-n2)" stroke="#64748b" stroke-width="0.9"/>
        <rect x="117" y="110" width="26" height="14" fill="#1e293b"/>
        <!-- RCS N2 (4 buses) -->
        <rect x="111" y="92" width="6" height="9" rx="2" fill="#a78bfa"/>
        <rect x="143" y="92" width="6" height="9" rx="2" fill="#a78bfa"/>
        <path d="M110 96 L94 92 L94 101 Z" fill="#a78bfa" opacity="0.55"/>
        <path d="M150 96 L166 92 L166 101 Z" fill="#a78bfa" opacity="0.55"/>
        <!-- CG -->
        <circle cx="130" cy="186" r="6.5" fill="#0f172a" stroke="#fbbf24" stroke-width="1.8"/>
        <path d="M130 179.5 L130 192.5 M123.5 186 L136.5 186" stroke="#fbbf24" stroke-width="1.3"/>
        <text x="148" y="189" fill="#fbbf24" font-size="9.5" font-weight="700">${tr('CG (milieu)', 'CG (mid)')}</text>
        <!-- Tuyère unique Méthane -->
        <polygon points="122,274 138,274 142,292 118,292" fill="#38bdf8"/>
        <path d="M121 294 L130 330 L139 294 Z" fill="#60a5fa" opacity="0.65"/>
        <!-- Annotations -->
        <line x1="168" y1="96" x2="188" y2="86" stroke="#a78bfa" stroke-width="1.1"/>
        <text x="190" y="89" fill="#c4b5fd" font-size="9.5" font-weight="700">4× RCS N₂</text>
        <text x="190" y="101" fill="#94a3b8" font-size="8.2">${tr(`(roulis &amp; vide)`, `(roll &amp; vacuum)`)}</text>
        <line x1="144" y1="283" x2="184" y2="288" stroke="#38bdf8" stroke-width="1.1"/>
        <text x="187" y="291" fill="#7dd3fc" font-size="9.5" font-weight="700">${tr(`1× Tuyère TVC`, `1× TVC nozzle`)}</text>
        <text x="187" y="303" fill="#94a3b8" font-size="8.2">${tr(`(2 vérins EMA)`, `(2 EMA actuators)`)}</text>
      </svg>
    `;

  const bottomDiagramSvg = isF9
    ? `
      <svg viewBox="0 0 260 260" width="100%" style="max-width:240px; display:block; margin:0 auto;" aria-label="${tr('Vue de dessous Falcon 9', 'Falcon 9 bottom view')}">
        <!-- 4 Grid Fins en croix -->
        <rect x="115" y="18" width="30" height="10" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <rect x="115" y="232" width="30" height="10" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <rect x="18" y="115" width="10" height="30" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <rect x="232" y="115" width="10" height="30" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <!-- Corps + Octaweb 8+1 -->
        <circle cx="130" cy="130" r="68" fill="#0f172a" stroke="#64748b" stroke-width="2"/>
        ${[0, 1, 2, 3, 4, 5, 6, 7]
          .map((i) => {
            const a = (i * Math.PI) / 4;
            return `<circle cx="${(130 + Math.cos(a) * 42).toFixed(1)}" cy="${(130 + Math.sin(a) * 42).toFixed(1)}" r="11" fill="#fb923c" stroke="#fffbeb" stroke-width="1.2"/>`;
          })
          .join('')}
        <circle cx="130" cy="130" r="12" fill="#f97316" stroke="#fffbeb" stroke-width="1.5"/>
        <text x="130" y="14" text-anchor="middle" fill="#7dd3fc" font-size="9" font-weight="700">${tr(`4× Grid Fins (croix)`, `4× Grid Fins (cross)`)}</text>
        <text x="130" y="255" text-anchor="middle" fill="#fdba74" font-size="9" font-weight="700">${tr(`Octaweb : 8 ext. + 1 central (TVC)`, `Octaweb: 8 outer + 1 center (TVC)`)}</text>
      </svg>
    `
    : `
      <svg viewBox="0 0 260 260" width="100%" style="max-width:240px; display:block; margin:0 auto;" aria-label="${tr('Vue de dessous Micro-lanceur N2', 'N2 micro-launcher bottom view')}">
        <circle cx="130" cy="130" r="62" fill="#0f172a" stroke="#64748b" stroke-width="2"/>
        <circle cx="130" cy="130" r="24" fill="#38bdf8" stroke="#e0f2fe" stroke-width="1.6"/>
        <circle cx="130" cy="56" r="5" fill="#a78bfa"/><circle cx="130" cy="204" r="5" fill="#a78bfa"/>
        <circle cx="56" cy="130" r="5" fill="#a78bfa"/><circle cx="204" cy="130" r="5" fill="#a78bfa"/>
        <text x="130" y="26" text-anchor="middle" fill="#c4b5fd" font-size="9" font-weight="700">${tr(`4× Buses RCS N₂`, `4× RCS N₂ nozzles`)}</text>
        <text x="130" y="246" text-anchor="middle" fill="#7dd3fc" font-size="9" font-weight="700">${tr(`1× Tuyère Méthane centrale (0 roulis)`, `1× central Methane nozzle (0 roll)`)}</text>
      </svg>
    `;

  const topDiagramSvg = isF9
    ? `
      <svg viewBox="0 0 260 260" width="100%" style="max-width:240px; display:block; margin:0 auto;" aria-label="${tr('Vue de dessus Falcon 9', 'Falcon 9 top view')}">
        <rect x="112" y="18" width="36" height="14" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <rect x="112" y="228" width="36" height="14" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <rect x="18" y="112" width="14" height="36" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <rect x="228" y="112" width="14" height="36" rx="2" fill="#38bdf8" stroke="#0284c7"/>
        <!-- Pods RCS -->
        <polygon points="62,126 38,118 38,134" fill="#a78bfa" opacity="0.7"/>
        <polygon points="198,126 222,118 222,134" fill="#a78bfa" opacity="0.7"/>
        <circle cx="130" cy="130" r="64" fill="#1e293b" stroke="#94a3b8" stroke-width="2"/>
        <circle cx="130" cy="130" r="46" fill="#e2e8f0" stroke="#64748b" stroke-width="1.2"/>
        <circle cx="130" cy="130" r="8" fill="#0f172a" stroke="#fbbf24" stroke-width="1.6"/>
        <text x="130" y="14" text-anchor="middle" fill="#7dd3fc" font-size="9" font-weight="700">${tr(`Vue de dessus : 4× Grid Fins + 8× RCS`, `Top view: 4× Grid Fins + 8× RCS`)}</text>
        <text x="130" y="255" text-anchor="middle" fill="#c4b5fd" font-size="9" font-weight="700">${tr(`Gouvernes hautes (bras de levier ~30 m)`, `Upper control surfaces (lever arm ~30 m)`)}</text>
      </svg>
    `
    : `
      <svg viewBox="0 0 260 260" width="100%" style="max-width:240px; display:block; margin:0 auto;" aria-label="${tr('Vue de dessus Micro-lanceur N2', 'N2 micro-launcher top view')}">
        <polygon points="68,130 42,123 42,137" fill="#a78bfa" opacity="0.75"/>
        <polygon points="192,130 218,123 218,137" fill="#a78bfa" opacity="0.75"/>
        <polygon points="130,68 123,42 137,42" fill="#a78bfa" opacity="0.75"/>
        <polygon points="130,192 123,218 137,218" fill="#a78bfa" opacity="0.75"/>
        <circle cx="130" cy="130" r="56" fill="#e2e8f0" stroke="#64748b" stroke-width="2"/>
        <circle cx="130" cy="130" r="14" fill="#cbd5e1" stroke="#475569"/>
        <text x="130" y="24" text-anchor="middle" fill="#c4b5fd" font-size="9" font-weight="700">${tr(`Vue de dessus : coiffe + 4× RCS N₂`, `Top view: fairing + 4× RCS N₂`)}</text>
        <text x="130" y="248" text-anchor="middle" fill="#94a3b8" font-size="8.5">${tr(`Contrôle roulis &amp; attitude hors atmosphère`, `Roll &amp; attitude control outside the atmosphere`)}</text>
      </svg>
    `;

  return `
    <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(56,189,248,0.35);">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.6rem; margin-bottom:0.75rem;">
        <div>
          <h3 style="margin:0 0 0.25rem 0;">${tr(`① Inventaire des actionneurs — Avec quoi agit-on sur ${shortName} ?`, `① Actuator inventory — What do we act with on ${shortName}?`)}</h3>
          <p class="muted" style="margin:0; font-size:0.82rem; max-width:780px;">
            ${tr(`Dans l’espace 3D, une fusée possède <strong>6 degrés de liberté</strong> (3 translations + 3 rotations : <strong>Tangage</strong>, <strong>Lacet</strong>, <strong>Roulis</strong>).`, `In 3D space, a rocket has <strong>6 degrees of freedom</strong> (3 translations + 3 rotations: <strong>Pitch</strong>, <strong>Yaw</strong>, <strong>Roll</strong>).`)}
            ${tr(`Sans roues ni ailes portantes, elle dispose uniquement de <strong>${isF9 ? '4' : '3'} familles d’organes mécaniques</strong> pour créer des forces et des couples autour de son centre de gravité (CG).`, `Without wheels or lifting wings, it only has <strong>${isF9 ? '4' : '3'} families of mechanical devices</strong> to create forces and torques about its center of gravity (CG).`)}
          </p>
        </div>
        <span class="badge ok" style="white-space:normal">${tr(`Distinction clé : on règle le régulateur, pas les butées matérielles`, `Key distinction: we tune the controller, not the hardware stops`)}</span>
      </div>

      <div style="display:grid; grid-template-columns:minmax(250px, 310px) 1fr; gap:1rem; align-items:start;">
        <div class="card" style="padding:0.7rem; background:rgba(7,13,25,0.68); text-align:center;">
          <div id="s1-view-bar" style="display:flex; gap:0.25rem; justify-content:center; flex-wrap:wrap; margin-bottom:0.5rem;">
            <button data-s1-view="side" class="primary" style="font-size:0.7rem; padding:0.22rem 0.48rem;">${tr('Côté', 'Side')}</button>
            <button data-s1-view="bottom" style="font-size:0.7rem; padding:0.22rem 0.48rem;">${tr('Dessous', 'Bottom')}</button>
            <button data-s1-view="top" style="font-size:0.7rem; padding:0.22rem 0.48rem;">${tr('Dessus', 'Top')}</button>
            <button data-s1-view="all" style="font-size:0.7rem; padding:0.22rem 0.48rem;">${tr('Toutes', 'All')}</button>
          </div>
          <div id="s1-pane-side">${rocketDiagramSvg}</div>
          <div id="s1-pane-bottom" style="display:none;">${bottomDiagramSvg}</div>
          <div id="s1-pane-top" style="display:none;">${topDiagramSvg}</div>
          <div id="s1-pane-all" style="display:none;">
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.35rem; align-items:center;">
              <div style="grid-row:span 2;">${rocketDiagramSvg.replace(/ped-body-(f9|n2)/g, 'ped-body-$1-all')}</div>
              <div>${topDiagramSvg}</div>
              <div>${bottomDiagramSvg}</div>
            </div>
          </div>
          <div class="muted" style="font-size:0.73rem; margin-top:0.35rem;">
            ${tr(`Couple créé = <strong>Force × bras de levier (distance au CG)</strong>`, `Torque created = <strong>Force × lever arm (distance to CG)</strong>`)}
          </div>
        </div>

        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(235px, 1fr)); gap:0.7rem;">
          <div class="card" style="padding:0.75rem; border-left:3px solid #34d399;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="color:#6ee7b7;">${tr(`1. Poussée principale (Throttle)`, `1. Main thrust (Throttle)`)}</strong>
              <span class="badge">${isF9 ? '9× / 3× / 1×' : tr('1× Méthane', '1× Methane')}</span>
            </div>
            <p class="muted" style="font-size:0.78rem; margin:0.35rem 0;">
              ${tr(`Modulation du débit d’ergols (${isF9 ? '40–100 %' : '60–100 %'}) et sélection du nombre de moteurs allumés.`, `Propellant flow modulation (${isF9 ? '40–100%' : '60–100%'}) and selection of the number of engines lit.`)}
            </p>
            <div style="font-size:0.75rem; color:#cbd5e1;">${tr(`<strong>Analogie :</strong> l’accélérateur + boîte de vitesses.`, `<strong>Analogy:</strong> the accelerator + gearbox.`)}</div>
            <div style="font-size:0.73rem; color:#94a3b8; margin-top:0.2rem;">${tr(`Actif : moteur allumé uniquement.`, `Active: engine lit only.`)}</div>
          </div>

          <div class="card" style="padding:0.75rem; border-left:3px solid #fb923c;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="color:#fdba74;">${tr(`2. Tuyères orientables (TVC)`, `2. Gimballed nozzles (TVC)`)}</strong>
              <span class="badge">${tr(`${isF9 ? '18 vérins EMA' : '2 vérins EMA'}`, `${isF9 ? '18 EMA actuators' : '2 EMA actuators'}`)}</span>
            </div>
            <p class="muted" style="font-size:0.78rem; margin:0.35rem 0;">
              ${tr(`Des vérins électriques orientent la poussée de <code>±5° à ±8°</code> (courant max <code>95 A</code>). Couple colossal en propulsion.`, `Electric actuators steer the thrust by <code>±5° to ±8°</code> (max current <code>95 A</code>). Colossal torque while under thrust.`)}
            </p>
            <div style="font-size:0.75rem; color:#cbd5e1;">${tr(`<strong>Analogie :</strong> garder un manche à balai en équilibre sur la paume.`, `<strong>Analogy:</strong> balancing a broomstick on your palm.`)}</div>
            <div style="font-size:0.73rem; color:#94a3b8; margin-top:0.2rem;">${tr(`Piège roulis : un moteur seul ne crée <strong>aucun couple de roulis</strong> !`, `Roll trap: a single engine creates <strong>no roll torque</strong>!`)}</div>
          </div>

          <div class="card" style="padding:0.75rem; border-left:3px solid #a78bfa;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="color:#c4b5fd;">${tr(`3. Propulseurs gaz froids (RCS N₂)`, `3. Cold-gas thrusters (RCS N₂)`)}</strong>
              <span class="badge">${tr(`${isF9 ? '8 buses (2 pods)' : '4 buses'}`, `${isF9 ? '8 nozzles (2 pods)' : '4 nozzles'}`)}</span>
            </div>
            <p class="muted" style="font-size:0.78rem; margin:0.35rem 0;">
              ${tr(`Petites buses d’azote comprimé en haut de l’étage. Couple faible mais grand bras de levier (~30 m sur F9 vide).`, `Small compressed-nitrogen nozzles at the top of the stage. Low torque but a long lever arm (~30 m on an empty F9).`)}
            </p>
            <div style="font-size:0.75rem; color:#cbd5e1;">${tr(`<strong>Analogie :</strong> des soufflettes d’air comprimé en bout de perche.`, `<strong>Analogy:</strong> compressed-air blowguns at the end of a pole.`)}</div>
            <div style="font-size:0.73rem; color:#94a3b8; margin-top:0.2rem;">${tr(`Indispensable : <strong>dans le vide / moteur éteint</strong> (Flip 180°).`, `Essential: <strong>in vacuum / engine off</strong> (180° Flip).`)}</div>
          </div>

          <div class="card" style="padding:0.75rem; border-left:3px solid #38bdf8; ${isF9 ? '' : 'opacity:0.55;'}">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="color:#7dd3fc;">${tr(`4. Ailerons cellulaires (Grid Fins)`, `4. Lattice fins (Grid Fins)`)}</strong>
              <span class="badge">${tr(`${isF9 ? '4 ailerons' : 'Non équipés'}`, `${isF9 ? '4 fins' : 'Not fitted'}`)}</span>
            </div>
            <p class="muted" style="font-size:0.78rem; margin:0.35rem 0;">
              ${
                isF9
                  ? tr(`4 grilles rotatives en titane en haut du 1er étage. Effort proportionnel à la pression de l’air (q_dyn), avec creux autour de Mach 1.`, `4 rotating titanium grids at the top of the 1st stage. Force proportional to air pressure (q_dyn), with a dip around Mach 1.`)
                  : tr(`Le Micro-lanceur N2 est consommable (pas de retour sur Terre) : il ne dispose pas de Grid Fins ni de jambes.`, `The N2 micro-launcher is expendable (no return to Earth): it has no Grid Fins or legs.`)
              }
            </p>
            <div style="font-size:0.75rem; color:#cbd5e1;">${tr(`<strong>Analogie :</strong> la main sortie par la fenêtre d’une voiture (efficace à haute vitesse).`, `<strong>Analogy:</strong> a hand held out of a car window (effective at high speed).`)}</div>
          </div>
        </div>
      </div>

      <!-- Frise : Qui fonctionne quand ? -->
      <div class="card" style="margin-top:0.85rem; padding:0.75rem; background:rgba(10,18,34,0.75);">
        <strong style="font-size:0.84rem; display:block; margin-bottom:0.45rem;">${tr(`Frise « Qui fonctionne quand ? » — Aucun actionneur ne couvre tout le vol seul`, `“Who works when?” timeline — No single actuator covers the whole flight`)}</strong>
        <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:0.45rem; font-size:0.74rem;">
          <div style="padding:0.48rem; border-radius:6px; background:rgba(251,146,60,0.16); border:1px solid rgba(251,146,60,0.45);">
            <div style="font-weight:700; color:#fdba74;">${tr(`1. Décollage → 65 km`, `1. Liftoff → 65 km`)}</div>
            <div class="muted" style="margin-top:0.15rem;">${tr(`Moteur plein gaz → <strong>TVC maître absolu</strong>.`, `Engine at full throttle → <strong>TVC is the absolute master</strong>.`)}</div>
          </div>
          <div style="padding:0.48rem; border-radius:6px; background:rgba(167,139,250,0.16); border:1px solid rgba(167,139,250,0.45);">
            <div style="font-weight:700; color:#c4b5fd;">${tr(`2. Vide &amp; Flip 180° (65–150 km)`, `2. Vacuum &amp; 180° Flip (65–150 km)`)}</div>
            <div class="muted" style="margin-top:0.15rem;">${tr(`Moteur OFF + zéro air → <strong>RCS N₂ seuls actifs</strong>.`, `Engine OFF + zero air → <strong>only RCS N₂ active</strong>.`)}</div>
          </div>
          <div style="padding:0.48rem; border-radius:6px; background:rgba(56,189,248,0.16); border:1px solid rgba(56,189,248,0.45);">
            <div style="font-weight:700; color:#7dd3fc;">${tr(`3. Rentrée air dense (70→1 km)`, `3. Dense-air reentry (70→1 km)`)}</div>
            <div class="muted" style="margin-top:0.15rem;">${tr(`Moteur OFF + grande vitesse → <strong>Grid Fins dominants</strong>.`, `Engine OFF + high speed → <strong>Grid Fins dominate</strong>.`)}</div>
          </div>
          <div style="padding:0.48rem; border-radius:6px; background:rgba(52,211,153,0.16); border:1px solid rgba(52,211,153,0.45);">
            <div style="font-weight:700; color:#6ee7b7;">${tr(`4. Hoverslam final (1 km → 0 m)`, `4. Final hoverslam (1 km → 0 m)`)}</div>
            <div class="muted" style="margin-top:0.15rem;">${tr(`Vitesse → 0 (fins inefficaces) → <strong>1× TVC reprend la main</strong>.`, `Speed → 0 (fins ineffective) → <strong>1× TVC takes over</strong>.`)}</div>
          </div>
        </div>
      </div>

      <!-- Encart dédié : Comment compenser le vent ? -->
      <div class="card" style="margin-top:0.85rem; padding:0.8rem; border:1px solid rgba(251,191,36,0.42); background:rgba(251,191,36,0.06);">
        <strong style="font-size:0.88rem; color:#fde68a; display:block; margin-bottom:0.4rem;">${tr(`💨 Comment une fusée compense-t-elle le vent sans propulseur latéral puissant ?`, `💨 How does a rocket compensate for wind without a powerful lateral thruster?`)}</strong>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:0.65rem; font-size:0.77rem;">
          <div>
            <div style="font-weight:700; color:#f8fafc; margin-bottom:0.2rem;">${tr(`Effet 1 : Le vent fait BASCULER`, `Effect 1: Wind makes it TIP OVER`)}</div>
            <p class="muted" style="margin:0; line-height:1.42;">
              ${tr(`Le point d’appui du vent (CP) étant souvent au-dessus du CG, la fusée est instable comme un balai à l’envers.`, `Since the wind’s center of pressure (CP) is often above the CG, the rocket is unstable like an upside-down broom.`)}
              ${tr(`Le <strong>TVC</strong> braque immédiatement la tuyère pour créer un couple opposé exact.`, `The <strong>TVC</strong> immediately deflects the nozzle to create an exactly opposing torque.`)}
            </p>
          </div>
          <div>
            <div style="font-weight:700; color:#f8fafc; margin-bottom:0.2rem;">${tr(`Effet 2 : Le vent fait DÉRIVER`, `Effect 2: Wind makes it DRIFT`)}</div>
            <p class="muted" style="margin:0; line-height:1.42;">
              ${tr(`Pour pousser latéralement contre le vent, on <strong>penche volontairement toute la fusée face au vent</strong> (vol en crabe, comme un hélicoptère) :`, `To push sideways against the wind, we <strong>deliberately tilt the whole rocket into the wind</strong> (crabbing, like a helicopter):`)}
              ${tr(`une fraction <code>T·sin(θ)</code> de la poussée principale annule la dérive.`, `a fraction <code>T·sin(θ)</code> of the main thrust cancels the drift.`)}
            </p>
          </div>
          <div>
            <div style="font-weight:700; color:#f8fafc; margin-bottom:0.2rem;">${tr(`3 stratégies selon la phase`, `3 strategies depending on the phase`)}</div>
            <ul class="muted" style="margin:0; padding-left:1rem; line-height:1.42;">
              <li>${tr(`<strong>Pas de tir (0–30 m) :</strong> résister à la dérive pour ne jamais toucher la tour.`, `<strong>Launch pad (0–30 m):</strong> resist the drift so as never to touch the tower.`)}</li>
              <li>${tr(`<strong>Max-Q (12 km) :</strong> <em>ne PAS lutter</em> contre la dérive ! S’aligner dans le vent (<code>α → 0</code>) pour éviter de casser la structure (<code>q·α</code>).`, `<strong>Max-Q (12 km):</strong> <em>do NOT fight</em> the drift! Align with the wind (<code>α → 0</code>) to avoid breaking the structure (<code>q·α</code>).`)}</li>
              <li>${tr(`<strong>Atterrissage :</strong> planer avec Grid Fins + pencher face au vent + redresser droit (<code>&lt; 5°</code>) sous 70 m.`, `<strong>Landing:</strong> glide with Grid Fins + lean into the wind + straighten up (<code>&lt; 5°</code>) below 70 m.`)}</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  `;
}

type MixerScenarioId = 'pad' | 'maxq' | 'flip' | 'entry' | 'hover';
type MixerDemoId = 'manual' | 'pitch' | 'yaw' | 'roll' | 'wind';
type MixerViewLayout = 'quad' | 'duo' | 'side' | 'front' | 'bottom' | 'top';

/** Active le sélecteur multi-vues (Côté / Dessous / Dessus / Toutes) du schéma annoté de l'Étape ①. */
export function mountStep1ViewSwitcher(root: HTMLElement): void {
  const btns = root.querySelectorAll<HTMLButtonElement>('button[data-s1-view]');
  if (btns.length === 0) return;
  const panes: Record<string, HTMLElement | null> = {
    side: root.querySelector('#s1-pane-side'),
    bottom: root.querySelector('#s1-pane-bottom'),
    top: root.querySelector('#s1-pane-top'),
    all: root.querySelector('#s1-pane-all'),
  };
  btns.forEach((b) => {
    b.addEventListener('click', () => {
      const target = b.dataset.s1View ?? 'side';
      btns.forEach((x) => x.classList.toggle('primary', x === b));
      Object.entries(panes).forEach(([k, el]) => {
        if (el) el.style.display = k === target ? 'block' : 'none';
      });
    });
  });
}

interface MixerScenarioPreset {
  readonly id: MixerScenarioId;
  readonly label: string;
  readonly subtitle: string;
  readonly altM: number;
  readonly qDynPa: number;
  readonly mach: number;
  readonly throttle: number;
  readonly nEngines: number;
  readonly airFlowDir: 0 | 1 | -1; // 1 = air venant du haut (montée), -1 = air venant du bas (descente), 0 = vide
  readonly cgFracFromBottom: number;
  readonly gridFinsActive: boolean;
  readonly defaultWindTorque: number;
}

const F9_SCENARIOS: readonly MixerScenarioPreset[] = [
  {
    id: 'pad',
    label: tr('1. Décollage (Sol)', '1. Liftoff (Ground)'),
    subtitle: tr('9× Merlin pleins gaz · air calme · CG milieu → TVC prioritaire', '9× Merlin at full throttle · calm air · mid CG → TVC first'),
    altM: 15,
    qDynPa: 250,
    mach: 0.05,
    throttle: 1.0,
    nEngines: 9,
    airFlowDir: 1,
    cgFracFromBottom: 0.48,
    gridFinsActive: false,
    defaultWindTorque: 0,
  },
  {
    id: 'maxq',
    label: tr('2. Rafale Max-Q (12 km)', '2. Max-Q gust (12 km)'),
    subtitle: tr('9× Merlin · air très dense (28 kPa, Mach 1,3) → TVC contre le basculement du vent', '9× Merlin · very dense air (28 kPa, Mach 1.3) → TVC against wind tipping'),
    altM: 12_000,
    qDynPa: 28_000,
    mach: 1.3,
    throttle: 0.72,
    nEngines: 9,
    airFlowDir: 1,
    cgFracFromBottom: 0.56,
    gridFinsActive: false,
    defaultWindTorque: 0.55,
  },
  {
    id: 'flip',
    label: tr('3. Flip 180° dans le vide (90 km)', '3. 180° Flip in vacuum (90 km)'),
    subtitle: tr('Moteurs OFF · vide spatial (q_dyn = 0) → seuls les RCS N₂ peuvent pivoter l’étage !', 'Engines OFF · space vacuum (q_dyn = 0) → only the RCS N₂ can rotate the stage!'),
    altM: 90_000,
    qDynPa: 0,
    mach: 5.0,
    throttle: 0.0,
    nEngines: 0,
    airFlowDir: 0,
    cgFracFromBottom: 0.25,
    gridFinsActive: true,
    defaultWindTorque: 0,
  },
  {
    id: 'entry',
    label: tr('4. Rentrée air dense (25 km)', '4. Dense-air reentry (25 km)'),
    subtitle: tr('Moteurs OFF · culot en avant (Mach 2, 18 kPa) → Grid Fins dominants (sens inversé)', 'Engines OFF · base-first (Mach 2, 18 kPa) → Grid Fins dominate (reversed sense)'),
    altM: 25_000,
    qDynPa: 18_000,
    mach: 2.0,
    throttle: 0.0,
    nEngines: 0,
    airFlowDir: -1,
    cgFracFromBottom: 0.24,
    gridFinsActive: true,
    defaultWindTorque: 0.25,
  },
  {
    id: 'hover',
    label: tr('5. Atterrissage Barge (500 m, 1×)', '5. Barge landing (500 m, 1×)'),
    subtitle: tr('1× Merlin central seul · tangage/lacet par TVC, mais ROULIS basculé sur Grid Fins / RCS !', 'Single central Merlin · pitch/yaw via TVC, but ROLL handed over to Grid Fins / RCS!'),
    altM: 500,
    qDynPa: 3_500,
    mach: 0.22,
    throttle: 0.65,
    nEngines: 1,
    airFlowDir: -1,
    cgFracFromBottom: 0.22,
    gridFinsActive: true,
    defaultWindTorque: 0.3,
  },
];

const N2_SCENARIOS: readonly MixerScenarioPreset[] = [
  {
    id: 'pad',
    label: tr('1. Décollage (Sol, 1× Méthane)', '1. Liftoff (Ground, 1× Methane)'),
    subtitle: tr('1× moteur méthane · TVC pour tangage/lacet, mais ROULIS uniquement par les 4 RCS N₂ !', '1× methane engine · TVC for pitch/yaw, but ROLL only through the 4 RCS N₂!'),
    altM: 10,
    qDynPa: 150,
    mach: 0.04,
    throttle: 1.0,
    nEngines: 1,
    airFlowDir: 1,
    cgFracFromBottom: 0.47,
    gridFinsActive: false,
    defaultWindTorque: 0,
  },
  {
    id: 'maxq',
    label: tr('2. Rafale Max-Q (11 km)', '2. Max-Q gust (11 km)'),
    subtitle: tr('1× Méthane · vent latéral fort (28 kPa) → TVC contre le basculement + RCS pour le roulis', '1× Methane · strong crosswind (28 kPa) → TVC against tipping + RCS for roll'),
    altM: 11_000,
    qDynPa: 28_000,
    mach: 1.25,
    throttle: 0.78,
    nEngines: 1,
    airFlowDir: 1,
    cgFracFromBottom: 0.54,
    gridFinsActive: false,
    defaultWindTorque: 0.55,
  },
  {
    id: 'flip',
    label: tr('3. Balistique haute altitude (90 km)', '3. High-altitude ballistic (90 km)'),
    subtitle: tr('Moteur coupé (MECO) dans le vide → seuls les 4 RCS N₂ contrôlent l’attitude', 'Engine cut off (MECO) in vacuum → only the 4 RCS N₂ control attitude'),
    altM: 90_000,
    qDynPa: 0,
    mach: 5.5,
    throttle: 0.0,
    nEngines: 0,
    airFlowDir: 0,
    cgFracFromBottom: 0.42,
    gridFinsActive: false,
    defaultWindTorque: 0,
  },
];

/**
 * Étape ② — Simulateur visuel animé « Mixeur en action » (Vue de côté + Vue de dessous synchronisées à 60 fps)
 * alimenté directement par le vrai mixeur headless `allocateActuatorGroups()`.
 */
export function mountStep2MixerAnimator(
  container: HTMLElement,
  opts: { readonly vehicle: VehicleSpec; readonly shortName: string; readonly isF9: boolean },
): () => void {
  const { vehicle, shortName, isF9 } = opts;
  const presets = isF9 ? F9_SCENARIOS : N2_SCENARIOS;

  let activeScenario: MixerScenarioPreset = presets[0]!;
  let activeDemo: MixerDemoId = 'roll'; // Démarre sur Roulis pour montrer immédiatement le moulin à vent & la coordination multi-vues !
  let activeView: MixerViewLayout = 'quad';
  let pitchCmd = 0;
  let yawCmd = 0;
  let rollCmd = 0;
  let thrOverride: number | null = null;
  let rafId = 0;
  let tAnim = 0;

  container.innerHTML = `
    <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(56,189,248,0.35);">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0 0 0.25rem 0;">${tr(`② Le regroupement (Mixeur) — Comment 4 ordres pilotent ${isF9 ? '30' : '6'} actionneurs`, `② The grouping (Mixer) — How 4 commands drive ${isF9 ? '30' : '6'} actuators`)}</h3>
          <p class="muted" style="margin:0; font-size:0.81rem; max-width:820px;">
            ${tr(`Le pilote automatique (ou un humain) ne commande jamais chaque vérin un par un. Il envoie seulement <strong>Tangage, Lacet, Roulis et Poussée</strong> au <strong>Mixeur</strong>,`, `The autopilot (or a human) never commands each actuator one by one. It only sends <strong>Pitch, Yaw, Roll and Thrust</strong> to the <strong>Mixer</strong>,`)}
            ${tr(`qui répartit automatiquement l’effort sur les groupes disponibles (<code>TVC</code>, <code>Grid Fins</code>, <code>RCS N₂</code>) selon la phase de vol.`, `which automatically distributes the effort across the available groups (<code>TVC</code>, <code>Grid Fins</code>, <code>RCS N₂</code>) depending on the flight phase.`)}
          </p>
        </div>
        <span class="badge ok">${tr(`Calculé en direct par le vrai mixeur headless`, `Computed live by the real headless mixer`)}</span>
      </div>

      <!-- Sélecteur de scénarios + Sélecteur de vues -->
      <div style="display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:0.6rem; margin-bottom:0.65rem;">
        <div>
          <div class="muted" style="font-size:0.72rem; margin-bottom:0.28rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em;">${tr(`1. Scénario (phase de vol) :`, `1. Scenario (flight phase):`)}</div>
          <div id="mx-scen-bar" style="display:flex; gap:0.32rem; flex-wrap:wrap;">
            ${presets
              .map(
                (p) =>
                  `<button data-mx-scen="${p.id}" class="${p.id === activeScenario.id ? 'primary' : ''}" style="font-size:0.74rem; padding:0.3rem 0.56rem;">${p.label}</button>`,
              )
              .join('')}
          </div>
        </div>
        <div>
          <div class="muted" style="font-size:0.72rem; margin-bottom:0.28rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em;">${tr(`Vues d’animation :`, `Animation views:`)}</div>
          <div id="mx-view-bar" style="display:flex; gap:0.28rem; flex-wrap:wrap;">
            <button data-mx-view="quad" class="primary" style="font-size:0.72rem; padding:0.28rem 0.52rem;">${tr(`QUAD 2×2 (Toutes)`, `QUAD 2×2 (All)`)}</button>
            <button data-mx-view="duo" style="font-size:0.72rem; padding:0.28rem 0.52rem;">${tr(`Duo Côté+Dessous`, `Duo Side+Bottom`)}</button>
            <button data-mx-view="side" style="font-size:0.72rem; padding:0.28rem 0.52rem;">${tr(`Côté (Tangage)`, `Side (Pitch)`)}</button>
            <button data-mx-view="front" style="font-size:0.72rem; padding:0.28rem 0.52rem;">${tr(`Face (Lacet)`, `Front (Yaw)`)}</button>
            <button data-mx-view="bottom" style="font-size:0.72rem; padding:0.28rem 0.52rem;">${tr(`Dessous (Tuyères)`, `Bottom (Nozzles)`)}</button>
            <button data-mx-view="top" style="font-size:0.72rem; padding:0.28rem 0.52rem;">${tr(`Dessus (Fins/RCS)`, `Top (Fins/RCS)`)}</button>
          </div>
        </div>
      </div>
      <div id="mx-scen-sub" class="muted" style="font-size:0.77rem; margin-bottom:0.65rem; color:#bae6fd;">${activeScenario.subtitle}</div>

      <!-- Grille principale : Conteneur multi-vues + Panneau commandes -->
      <div style="display:grid; grid-template-columns:1fr minmax(260px, 315px); gap:0.75rem; align-items:stretch;">
        <div id="mx-views-grid" style="display:grid; grid-template-columns:1fr 1fr; gap:0.6rem;">
          <div id="mx-card-side" class="card" style="padding:0.55rem; background:#070d19; display:flex; flex-direction:column;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.25rem;">
              <button data-mx-focus="side" style="background:none; border:none; padding:0; color:#7dd3fc; font-weight:700; font-size:0.76rem; cursor:pointer;" title="${tr('Cliquer pour agrandir / revenir', 'Click to enlarge / go back')}">${tr(`VUE DE CÔTÉ · TANGAGE (Profil)`, `SIDE VIEW · PITCH (Profile)`)}</button>
              <span class="mono muted" style="font-size:0.65rem;">${tr(`CG + Air + Tangage`, `CG + Air + Pitch`)}</span>
            </div>
            <svg id="mx-svg-side" viewBox="0 0 280 340" width="100%" style="flex:1; max-height:280px; display:block;"></svg>
          </div>

          <div id="mx-card-front" class="card" style="padding:0.55rem; background:#070d19; display:flex; flex-direction:column;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.25rem;">
              <button data-mx-focus="front" style="background:none; border:none; padding:0; color:#34d399; font-weight:700; font-size:0.76rem; cursor:pointer;" title="${tr('Cliquer pour agrandir / revenir', 'Click to enlarge / go back')}">${tr(`VUE DE FACE · LACET`, `FRONT VIEW · YAW`)}</button>
              <span class="mono muted" style="font-size:0.65rem;">${tr(`Gauche / Droite`, `Left / Right`)}</span>
            </div>
            <svg id="mx-svg-front" viewBox="0 0 280 340" width="100%" style="flex:1; max-height:280px; display:block;"></svg>
          </div>

          <div id="mx-card-bottom" class="card" style="padding:0.55rem; background:#070d19; display:flex; flex-direction:column;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.25rem;">
              <button data-mx-focus="bottom" style="background:none; border:none; padding:0; color:#fdba74; font-weight:700; font-size:0.76rem; cursor:pointer;" title="${tr('Cliquer pour agrandir / revenir', 'Click to enlarge / go back')}">${tr(`VUE DE DESSOUS · CULOT (${isF9 ? 'Octaweb 9×' : '1× Méthane'})`, `BOTTOM VIEW · BASE (${isF9 ? 'Octaweb 9×' : '1× Methane'})`)}</button>
              <span class="mono muted" style="font-size:0.65rem;">${tr(`Parallèle / Moulin à vent`, `Parallel / Windmill`)}</span>
            </div>
            <svg id="mx-svg-bot" viewBox="0 0 280 340" width="100%" style="flex:1; max-height:280px; display:block;"></svg>
          </div>

          <div id="mx-card-top" class="card" style="padding:0.55rem; background:#070d19; display:flex; flex-direction:column;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.25rem;">
              <button data-mx-focus="top" style="background:none; border:none; padding:0; color:#c4b5fd; font-weight:700; font-size:0.76rem; cursor:pointer;" title="${tr('Cliquer pour agrandir / revenir', 'Click to enlarge / go back')}">${tr(`VUE DE DESSUS · SOMMET (Fins &amp; RCS)`, `TOP VIEW · TOP END (Fins &amp; RCS)`)}</button>
              <span class="mono muted" style="font-size:0.65rem;">${tr(`Hélice + Paires N₂`, `Propeller + N₂ pairs`)}</span>
            </div>
            <svg id="mx-svg-top" viewBox="0 0 280 340" width="100%" style="flex:1; max-height:280px; display:block;"></svg>
          </div>
        </div>

        <div class="card" style="padding:0.75rem; display:flex; flex-direction:column; gap:0.55rem;">
          <div>
            <div class="muted" style="font-size:0.72rem; font-weight:700; text-transform:uppercase; margin-bottom:0.28rem;">${tr(`2. Les 3 axes de rotation (commandes) :`, `2. The 3 rotation axes (commands):`)}</div>
            <div id="mx-demo-bar" style="display:flex; gap:0.28rem; flex-wrap:wrap; margin-bottom:0.38rem;">
              <button data-mx-demo="pitch" style="font-size:0.73rem; padding:0.26rem 0.48rem;">${tr(`▶ Tangage`, `▶ Pitch`)}</button>
              <button data-mx-demo="yaw" style="font-size:0.73rem; padding:0.26rem 0.48rem;">${tr(`▶ Lacet`, `▶ Yaw`)}</button>
              <button data-mx-demo="roll" class="primary" style="font-size:0.73rem; padding:0.26rem 0.48rem;">${tr(`▶ Roulis`, `▶ Roll`)}</button>
              <button data-mx-demo="manual" style="font-size:0.73rem; padding:0.26rem 0.48rem;">${tr(`✋ Manuel`, `✋ Manual`)}</button>
            </div>
            <div class="muted" style="font-size:0.69rem; font-weight:700; text-transform:uppercase; margin-bottom:0.22rem;">${tr(`Perturbation externe (corrigée par Tangage/Lacet) :`, `External disturbance (corrected by Pitch/Yaw):`)}</div>
            <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
              <button data-mx-demo="wind" style="font-size:0.72rem; padding:0.26rem 0.5rem; border-color:rgba(248,113,113,0.45); color:#fca5a5;">${tr(`💨 Démo Rafale vent`, `💨 Wind gust demo`)}</button>
              <span class="muted" style="font-size:0.68rem;">${tr(`(pas un 4ᵉ axe !)`, `(not a 4th axis!)`)}</span>
            </div>
          </div>

          <div style="border-top:1px solid var(--border); padding-top:0.5rem;">
            <div class="control-group"><label><span>${tr(`Tangage souhaité`, `Desired pitch`)}</span><strong id="mx-v-pitch">0 %</strong></label>
              <input id="mx-sl-pitch" type="range" min="-100" max="100" step="2" value="0" /></div>
            <div class="control-group"><label><span>${tr(`Lacet souhaité`, `Desired yaw`)}</span><strong id="mx-v-yaw">0 %</strong></label>
              <input id="mx-sl-yaw" type="range" min="-100" max="100" step="2" value="0" /></div>
            <div class="control-group"><label><span>${tr(`Roulis souhaité`, `Desired roll`)}</span><strong id="mx-v-roll">0 %</strong></label>
              <input id="mx-sl-roll" type="range" min="-100" max="100" step="2" value="0" /></div>
            <div class="control-group"><label><span>${tr(`Poussée moteurs`, `Engine thrust`)}</span><strong id="mx-v-thr">100 %</strong></label>
              <input id="mx-sl-thr" type="range" min="0" max="100" step="5" value="100" /></div>
          </div>

          <div style="border-top:1px solid var(--border); padding-top:0.5rem;">
            <div class="muted" style="font-size:0.72rem; font-weight:700; text-transform:uppercase; margin-bottom:0.35rem;">${tr(`Répartition en direct du Mixeur :`, `Live Mixer distribution:`)}</div>
            <div style="font-size:0.74rem; margin-bottom:0.3rem;">
              <div style="display:flex; justify-content:space-between;"><span>${tr(`🔥 TVC (Tuyères)`, `🔥 TVC (Nozzles)`)}</span><strong id="mx-g-tvc" class="mono">0 %</strong></div>
              <div style="height:6px; background:#1e293b; border-radius:4px; overflow:hidden;"><div id="mx-b-tvc" style="height:100%; width:0%; background:#fb923c;"></div></div>
            </div>
            <div style="font-size:0.74rem; margin-bottom:0.3rem;">
              <div style="display:flex; justify-content:space-between;"><span>${tr(`💨 Grid Fins (Air)`, `💨 Grid Fins (Air)`)}</span><strong id="mx-g-gf" class="mono">0 %</strong></div>
              <div style="height:6px; background:#1e293b; border-radius:4px; overflow:hidden;"><div id="mx-b-gf" style="height:100%; width:0%; background:#38bdf8;"></div></div>
            </div>
            <div style="font-size:0.74rem;">
              <div style="display:flex; justify-content:space-between;"><span>${tr(`❄️ RCS N₂ (Gaz froids)`, `❄️ RCS N₂ (Cold gas)`)}</span><strong id="mx-g-rcs" class="mono">0 %</strong></div>
              <div style="height:6px; background:#1e293b; border-radius:4px; overflow:hidden;"><div id="mx-b-rcs" style="height:100%; width:0%; background:#a78bfa;"></div></div>
            </div>
          </div>

          <div id="mx-explain" style="margin-top:auto; padding:0.55rem; border-radius:6px; background:rgba(56,189,248,0.1); border:1px solid rgba(56,189,248,0.32); font-size:0.75rem; line-height:1.38; color:#e0f2fe;"></div>
        </div>
      </div>

      <div class="muted" style="font-size:0.75rem; margin-top:0.6rem;">
        ${tr(`<strong>Analogie :</strong> comme la pédale de frein unique d’une voiture hybride (le calculateur répartit tout seul entre frein moteur électrique, disques et ESP).`, `<strong>Analogy:</strong> like the single brake pedal of a hybrid car (the computer distributes by itself between electric-motor braking, discs and ESP).`)}
        ${tr(`Ici, <strong>${shortName}</strong> répartit une commande simple entre les bons groupes d’actionneurs à chaque pas de calcul.`, `Here, <strong>${shortName}</strong> distributes a simple command among the right actuator groups at every computation step.`)}
      </div>
    </div>
  `;

  const svgSide = container.querySelector<SVGSVGElement>('#mx-svg-side')!;
  const svgFront = container.querySelector<SVGSVGElement>('#mx-svg-front')!;
  const svgBot = container.querySelector<SVGSVGElement>('#mx-svg-bot')!;
  const svgTop = container.querySelector<SVGSVGElement>('#mx-svg-top')!;
  const viewsGrid = container.querySelector<HTMLElement>('#mx-views-grid')!;
  const cardSide = container.querySelector<HTMLElement>('#mx-card-side')!;
  const cardFront = container.querySelector<HTMLElement>('#mx-card-front')!;
  const cardBottom = container.querySelector<HTMLElement>('#mx-card-bottom')!;
  const cardTop = container.querySelector<HTMLElement>('#mx-card-top')!;
  const slPitch = container.querySelector<HTMLInputElement>('#mx-sl-pitch')!;
  const slYaw = container.querySelector<HTMLInputElement>('#mx-sl-yaw')!;
  const slRoll = container.querySelector<HTMLInputElement>('#mx-sl-roll')!;
  const slThr = container.querySelector<HTMLInputElement>('#mx-sl-thr')!;
  const vPitch = container.querySelector<HTMLElement>('#mx-v-pitch')!;
  const vYaw = container.querySelector<HTMLElement>('#mx-v-yaw')!;
  const vRoll = container.querySelector<HTMLElement>('#mx-v-roll')!;
  const vThr = container.querySelector<HTMLElement>('#mx-v-thr')!;
  const gTvc = container.querySelector<HTMLElement>('#mx-g-tvc')!;
  const gGf = container.querySelector<HTMLElement>('#mx-g-gf')!;
  const gRcs = container.querySelector<HTMLElement>('#mx-g-rcs')!;
  const bTvc = container.querySelector<HTMLElement>('#mx-b-tvc')!;
  const bGf = container.querySelector<HTMLElement>('#mx-b-gf')!;
  const bRcs = container.querySelector<HTMLElement>('#mx-b-rcs')!;
  const explainEl = container.querySelector<HTMLElement>('#mx-explain')!;
  const scenSubEl = container.querySelector<HTMLElement>('#mx-scen-sub')!;

  const applyViewLayout = () => {
    const showSide = activeView === 'quad' || activeView === 'duo' || activeView === 'side';
    const showFront = activeView === 'quad' || activeView === 'front';
    const showBottom = activeView === 'quad' || activeView === 'duo' || activeView === 'bottom';
    const showTop = activeView === 'quad' || activeView === 'top';
    cardSide.style.display = showSide ? 'flex' : 'none';
    cardFront.style.display = showFront ? 'flex' : 'none';
    cardBottom.style.display = showBottom ? 'flex' : 'none';
    cardTop.style.display = showTop ? 'flex' : 'none';

    const single = activeView !== 'quad' && activeView !== 'duo';
    viewsGrid.style.gridTemplateColumns = single ? '1fr' : '1fr 1fr';
    const maxH = single ? '460px' : activeView === 'duo' ? '390px' : '270px';
    [svgSide, svgFront, svgBot, svgTop].forEach((s) => {
      s.style.maxHeight = maxH;
    });
  };

  const syncButtons = () => {
    container.querySelectorAll<HTMLButtonElement>('button[data-mx-scen]').forEach((b) => {
      b.classList.toggle('primary', b.dataset.mxScen === activeScenario.id);
    });
    container.querySelectorAll<HTMLButtonElement>('button[data-mx-demo]').forEach((b) => {
      b.classList.toggle('primary', b.dataset.mxDemo === activeDemo);
    });
    container.querySelectorAll<HTMLButtonElement>('button[data-mx-view]').forEach((b) => {
      b.classList.toggle('primary', b.dataset.mxView === activeView);
    });
    scenSubEl.textContent = activeScenario.subtitle;
    applyViewLayout();
  };

  container.querySelectorAll<HTMLButtonElement>('button[data-mx-view]').forEach((b) => {
    b.addEventListener('click', () => {
      activeView = b.dataset.mxView as MixerViewLayout;
      syncButtons();
    });
  });
  container.querySelectorAll<HTMLButtonElement>('button[data-mx-focus]').forEach((b) => {
    b.addEventListener('click', () => {
      const target = b.dataset.mxFocus as MixerViewLayout;
      activeView = activeView === target ? 'quad' : target;
      syncButtons();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('button[data-mx-scen]').forEach((b) => {
    b.addEventListener('click', () => {
      const found = presets.find((p) => p.id === b.dataset.mxScen);
      if (found) {
        activeScenario = found;
        thrOverride = null;
        slThr.value = String(Math.round(found.throttle * 100));
        syncButtons();
      }
    });
  });

  container.querySelectorAll<HTMLButtonElement>('button[data-mx-demo]').forEach((b) => {
    b.addEventListener('click', () => {
      activeDemo = b.dataset.mxDemo as MixerDemoId;
      if (activeDemo === 'manual') {
        pitchCmd = Number(slPitch.value) / 100;
        yawCmd = Number(slYaw.value) / 100;
        rollCmd = Number(slRoll.value) / 100;
      }
      syncButtons();
    });
  });

  const onManualSlider = () => {
    activeDemo = 'manual';
    pitchCmd = Number(slPitch.value) / 100;
    yawCmd = Number(slYaw.value) / 100;
    rollCmd = Number(slRoll.value) / 100;
    thrOverride = Number(slThr.value) / 100;
    syncButtons();
  };
  [slPitch, slYaw, slRoll, slThr].forEach((s) => s.addEventListener('input', onManualSlider));

  const renderFrame = () => {
    rafId = requestAnimationFrame(renderFrame);
    tAnim += 0.025;

    let pIn = pitchCmd;
    let yIn = yawCmd;
    let rIn = rollCmd;
    let windDisturb = activeScenario.defaultWindTorque;

    if (activeDemo === 'pitch') {
      pIn = Math.sin(tAnim * 1.45) * 0.85;
      yIn = 0;
      rIn = 0;
    } else if (activeDemo === 'yaw') {
      pIn = 0;
      yIn = Math.sin(tAnim * 1.45) * 0.85;
      rIn = 0;
    } else if (activeDemo === 'roll') {
      pIn = 0;
      yIn = 0;
      rIn = Math.sin(tAnim * 1.35) * 0.9;
    } else if (activeDemo === 'wind') {
      const gust = Math.max(0, Math.sin(tAnim * 1.2));
      windDisturb = 0.85 * gust;
      pIn = -0.82 * gust; // Contre-braquage pour annuler le couple du vent
      yIn = 0;
      rIn = 0;
    }

    const effThrottle = thrOverride !== null ? thrOverride : activeScenario.throttle;
    const effEngines = effThrottle > 0.02 ? Math.max(1, activeScenario.nEngines || (isF9 ? 1 : 1)) : 0;

    if (activeDemo !== 'manual') {
      slPitch.value = String(Math.round(pIn * 100));
      slYaw.value = String(Math.round(yIn * 100));
      slRoll.value = String(Math.round(rIn * 100));
      slThr.value = String(Math.round(effThrottle * 100));
    }
    vPitch.textContent = `${Math.round(pIn * 100)} %`;
    vYaw.textContent = `${Math.round(yIn * 100)} %`;
    vRoll.textContent = `${Math.round(rIn * 100)} %`;
    vThr.textContent = `${Math.round(effThrottle * 100)} %`;

    // Appel du VRAI mixeur headless (@projetfusee/gnc) !
    const thrustFullN = isF9 ? 7_600_000 : 245_000;
    const cluster: 0 | 1 | 3 | 9 = effEngines >= 9 ? 9 : effEngines >= 3 ? 3 : effEngines >= 1 ? 1 : 0;
    const alloc = allocateActuatorGroups(
      { pitch: pIn, yaw: yIn, roll: rIn, throttle: effThrottle },
      {
        tvc: true,
        rcs: true,
        gridFins: isF9 && activeScenario.gridFinsActive,
        legsDeployed: false,
        engineCluster: cluster,
      },
      {
        qDynPa: activeScenario.qDynPa,
        mach: activeScenario.mach,
        thrustFullN,
      },
      vehicle,
      {
        mode: 'manual',
        maxEngines: isF9 ? 9 : 1,
        betaMaxDeg: isF9 ? 8.0 : 6.0,
        minThrottle: isF9 ? 0.4 : 0.6,
      },
    );
    const tel = alloc.telemetry;

    const tvcRollPct = Math.abs(tel.tvcRollNm) > 100 ? rIn * 100 : 0;
    const tvcMag = Math.min(
      100,
      Math.max((Math.max(Math.abs(tel.tvcPitchDeg), Math.abs(tel.tvcYawDeg)) / (isF9 ? 8 : 6)) * 100, Math.abs(tvcRollPct)),
    );
    const gfMag = Math.min(100, (Math.max(Math.abs(tel.gridFinPitchDeg), Math.abs(tel.gridFinYawDeg), Math.abs(tel.gridFinRollDeg)) / 20) * 100);
    const rcsMag = Math.min(100, Math.max(Math.abs(tel.rcsPitchPct), Math.abs(tel.rcsYawPct), Math.abs(tel.rcsRollPct)));

    gTvc.textContent = `${Math.round(tvcMag)} %${cluster > 0 ? ` (${cluster}×)` : ' (OFF)'}`;
    gGf.textContent = isF9 && activeScenario.gridFinsActive ? `${Math.round(gfMag)} % (eff ${Math.round(tel.gridFinTransonicEff * 100)}%)` : tr(`Inactif`, `Inactive`);
    gRcs.textContent = `${Math.round(rcsMag)} %`;
    bTvc.style.width = `${Math.round(tvcMag)}%`;
    bGf.style.width = `${Math.round(isF9 && activeScenario.gridFinsActive ? gfMag : 0)}%`;
    bRcs.style.width = `${Math.round(rcsMag)}%`;

    // Explication dynamique en français simple
    if ((activeDemo === 'roll' || Math.abs(rIn) > 0.08) && Math.abs(pIn) < 0.15 && Math.abs(yIn) < 0.15) {
      if (cluster >= 9) {
        explainEl.innerHTML = tr('<strong>Roulis en 9× Merlin :</strong> regarde la vue de dessous ! Les 8 tuyères périphériques tournent en <em>moulin à vent</em>, le moteur central reste droit, les RCS restent économisés.', '<strong>Roll with 9× Merlin:</strong> look at the bottom view! The 8 outer nozzles turn like a <em>windmill</em>, the central engine stays straight, the RCS are spared.');
      } else if (isF9 && activeScenario.gridFinsActive && tel.gridFinAuthorityPct > 10) {
        explainEl.innerHTML = tr('<strong>Roulis dans l’air :</strong> les <strong>4 Grid Fins</strong> pivotent tous dans le même sens comme une hélice (le moteur central seul ne peut pas faire de roulis !).', '<strong>Roll in the air:</strong> the <strong>4 Grid Fins</strong> all rotate in the same direction like a propeller (the central engine alone cannot produce roll!).');
      } else {
        explainEl.innerHTML = tr('<strong>Roulis sans multi-moteur ni air :</strong> impossible avec 1 seule tuyère → le mixeur bascule automatiquement le roulis sur les <strong>paires opposées RCS N₂</strong> !', '<strong>Roll with no multi-engine and no air:</strong> impossible with a single nozzle → the mixer automatically hands roll over to the <strong>opposing RCS N₂ pairs</strong>!');
      }
    } else if (activeDemo === 'wind') {
      explainEl.innerHTML = tr('<strong>Contre-vent :</strong> la rafale (flèche rouge) pousse le nez et tend à faire basculer la fusée. Le mixeur braque instantanément les tuyères (flèche verte) pour créer un couple opposé exact.', '<strong>Counter-wind:</strong> the gust (red arrow) pushes the nose and tends to tip the rocket over. The mixer instantly deflects the nozzles (green arrow) to create an exactly opposing torque.');
    } else if (cluster === 0 && activeScenario.qDynPa < 100) {
      explainEl.innerHTML = tr('<strong>Vide spatial, moteurs coupés :</strong> TVC = 0 % et Grid Fins = 0 %. Seuls les <strong>jets de gaz froid RCS N₂</strong> en haut de l’étage peuvent faire tourner la fusée.', '<strong>Space vacuum, engines cut off:</strong> TVC = 0% and Grid Fins = 0%. Only the <strong>RCS N₂ cold-gas jets</strong> at the top of the stage can turn the rocket.');
    } else if (cluster === 0 && activeScenario.qDynPa >= 100) {
      explainEl.innerHTML = tr('<strong>Rentrée atmosphérique (culot en avant) :</strong> l’air vient du bas ! Les <strong>Grid Fins</strong> prennent toute l’autorité aérodynamique (et les RCS n’interviennent qu’en renfort).', '<strong>Atmospheric reentry (base-first):</strong> the air comes from below! The <strong>Grid Fins</strong> take all the aerodynamic authority (and the RCS only step in as backup).');
    } else {
      explainEl.innerHTML = tr(`<strong>Tangage / Lacet propulsé (${cluster}×) :</strong> toutes les tuyères actives braquent <em>en parallèle</em> dans le même sens (<code>β_pitch=${tel.tvcPitchDeg.toFixed(1)}° · β_yaw=${tel.tvcYawDeg.toFixed(1)}°</code>) pour faire pivoter la fusée autour du CG.`, `<strong>Powered pitch / yaw (${cluster}×):</strong> all active nozzles deflect <em>in parallel</em> in the same direction (<code>β_pitch=${tel.tvcPitchDeg.toFixed(1)}° · β_yaw=${tel.tvcYawDeg.toFixed(1)}°</code>) to rotate the rocket about the CG.`);
    }

    // --- DESSIN 1 : VUE DE CÔTÉ (Profil) ---
    const cgY = 278 - activeScenario.cgFracFromBottom * 210;
    const tiltVisualDeg = pIn * 7.5;
    const nozAngleDeg = Math.max(-18, Math.min(18, tel.tvcPitchDeg * 2.1));
    const gfAngleDeg = Math.max(-25, Math.min(25, tel.gridFinPitchDeg * 1.4));
    const plumeColor = isF9 ? '#fb923c' : '#60a5fa';

    let airArrowsSvg = '';
    if (activeScenario.airFlowDir !== 0) {
      const flowShift = ((tAnim * 24) % 44);
      const col = activeScenario.qDynPa > 10_000 ? '#38bdf8' : '#64748b';
      const op = activeScenario.qDynPa > 10_000 ? 0.55 : 0.25;
      for (const x of [34, 62, 218, 246]) {
        for (let k = 0; k < 5; k += 1) {
          const yBase = activeScenario.airFlowDir > 0 ? 20 + k * 64 + flowShift : 320 - k * 64 - flowShift;
          const y2 = yBase + activeScenario.airFlowDir * 24;
          const headY = y2 - activeScenario.airFlowDir * 5;
          airArrowsSvg += `<line x1="${x}" y1="${yBase.toFixed(1)}" x2="${x}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="1.4" opacity="${op}"/>
            <polyline points="${x - 3},${headY.toFixed(1)} ${x},${y2.toFixed(1)} ${x + 3},${headY.toFixed(1)}" fill="none" stroke="${col}" stroke-width="1.3" opacity="${op}"/>`;
        }
      }
    }

    const windArrowSvg =
      windDisturb > 0.08
        ? `<g opacity="${Math.min(1, windDisturb + 0.2).toFixed(2)}">
            <line x1="20" y1="95" x2="${(20 + 78 * windDisturb).toFixed(1)}" y2="95" stroke="#f87171" stroke-width="3"/>
            <polygon points="${(20 + 78 * windDisturb).toFixed(1)},90 ${(30 + 78 * windDisturb).toFixed(1)},95 ${(20 + 78 * windDisturb).toFixed(1)},100" fill="#f87171"/>
            <text x="16" y="84" fill="#fca5a5" font-size="9.5" font-weight="700">${tr(`RAFALE VENT`, `WIND GUST`)}</text>
          </g>`
        : '';

    const rcsSideL = tel.rcsPitchPct > 4 ? Math.min(1, tel.rcsPitchPct / 65) : 0;
    const rcsSideR = tel.rcsPitchPct < -4 ? Math.min(1, -tel.rcsPitchPct / 65) : 0;
    const plumeLen = effEngines > 0 ? 22 + effThrottle * 32 * (0.94 + 0.06 * Math.sin(tAnim * 18)) : 0;

    svgSide.innerHTML = `
      ${airArrowsSvg}
      ${windArrowSvg}
      <g transform="rotate(${tiltVisualDeg.toFixed(2)} 140 ${cgY.toFixed(1)})">
        <!-- Fuselage -->
        ${
          isF9 && !activeScenario.gridFinsActive
            ? `<path d="M126 52 Q140 24 154 52 L154 88 L126 88 Z" fill="#e2e8f0" stroke="#64748b"/>`
            : `<rect x="128" y="68" width="24" height="16" rx="2" fill="#1e293b" stroke="#475569"/>`
        }
        <rect x="128" y="84" width="24" height="190" rx="2" fill="#e2e8f0" stroke="#64748b"/>
        <!-- Grid Fins côté -->
        ${
          isF9 && activeScenario.gridFinsActive
            ? `<g transform="translate(128,96) rotate(${gfAngleDeg.toFixed(1)})">
                 <rect x="-18" y="-4" width="18" height="8" rx="1.5" fill="#38bdf8" stroke="#0284c7"/>
               </g>
               <g transform="translate(152,96) rotate(${gfAngleDeg.toFixed(1)})">
                 <rect x="0" y="-4" width="18" height="8" rx="1.5" fill="#38bdf8" stroke="#0284c7"/>
               </g>`
            : ''
        }
        <!-- RCS côté -->
        ${
          rcsSideL > 0.05
            ? `<polygon points="126,86 ${(126 - 38 * rcsSideL).toFixed(1)},79 ${(126 - 38 * rcsSideL).toFixed(1)},93" fill="#c4b5fd" opacity="${(0.45 + 0.5 * rcsSideL).toFixed(2)}"/>`
            : ''
        }
        ${
          rcsSideR > 0.05
            ? `<polygon points="154,86 ${(154 + 38 * rcsSideR).toFixed(1)},79 ${(154 + 38 * rcsSideR).toFixed(1)},93" fill="#c4b5fd" opacity="${(0.45 + 0.5 * rcsSideR).toFixed(2)}"/>`
            : ''
        }
        <!-- Bloc tuyères orientables -->
        <g transform="translate(140,274) rotate(${(-nozAngleDeg).toFixed(1)})">
          <polygon points="-9,0 9,0 12,14 -12,14" fill="${effEngines > 0 ? '#334155' : '#1e293b'}" stroke="#94a3b8"/>
          ${
            effEngines > 0
              ? `<polygon points="-8,14 8,14 0,${(14 + plumeLen).toFixed(1)}" fill="${plumeColor}" opacity="0.88"/>
                 <polygon points="-4,14 4,14 0,${(14 + plumeLen * 0.65).toFixed(1)}" fill="#fffbeb" opacity="0.95"/>`
              : `<text x="16" y="12" fill="#94a3b8" font-size="8.5" font-weight="700">${tr(`MOTEUR OFF`, `ENGINE OFF`)}</text>`
          }
        </g>
        <!-- Marqueur CG -->
        <circle cx="140" cy="${cgY.toFixed(1)}" r="6" fill="#0f172a" stroke="#fbbf24" stroke-width="1.8"/>
        <text x="158" y="${(cgY + 3).toFixed(1)}" fill="#fbbf24" font-size="9" font-weight="700">CG</text>
        <!-- Flèche couple résultant autour du CG -->
        ${
          Math.abs(pIn) > 0.1
            ? `<path d="M ${pIn > 0 ? '118' : '162'} ${(cgY - 18).toFixed(1)} A 26 26 0 0 ${pIn > 0 ? '1' : '0'} ${pIn > 0 ? '162' : '118'} ${(cgY - 18).toFixed(1)}" fill="none" stroke="#34d399" stroke-width="2.4"/>
               <polygon points="${pIn > 0 ? '162' : '118'},${(cgY - 22).toFixed(1)} ${pIn > 0 ? '169' : '111'},${(cgY - 17).toFixed(1)} ${pIn > 0 ? '160' : '120'},${(cgY - 13).toFixed(1)}" fill="#34d399"/>`
            : ''
        }
      </g>
      <text x="10" y="330" fill="#94a3b8" font-size="8.5">${activeScenario.airFlowDir > 0 ? tr(`↑ Montée (air venant du haut)`, `↑ Ascent (air coming from above)`) : activeScenario.airFlowDir < 0 ? tr(`↓ Descente culot en avant (air du bas)`, `↓ Descent base-first (air from below)`) : tr(`✦ Vide spatial (zéro air)`, `✦ Space vacuum (zero air)`)}</text>
    `;

    // --- DESSIN 2 : VUE DE DESSOUS (Culot Octaweb 9× ou 1× Méthane + 4 Grid Fins + 8 RCS) ---
    const cx = 140;
    const cy = 165;
    const bodyR = 58;

    // 4 Grid Fins vus de dessous (Nord/Sud/Est/Ouest)
    let finsBotSvg = '';
    if (isF9) {
      const gfOp = activeScenario.gridFinsActive ? 0.95 : 0.22;
      const finAngles = [
        { deg: 0, rot: tel.gridFinYawDeg + tel.gridFinRollDeg },
        { deg: 90, rot: tel.gridFinPitchDeg + tel.gridFinRollDeg },
        { deg: 180, rot: -tel.gridFinYawDeg + tel.gridFinRollDeg },
        { deg: 270, rot: -tel.gridFinPitchDeg + tel.gridFinRollDeg },
      ];
      for (const f of finAngles) {
        const rad = (f.deg * Math.PI) / 180;
        const fx = cx + Math.cos(rad) * (bodyR + 20);
        const fy = cy + Math.sin(rad) * (bodyR + 20);
        const twist = Math.max(-28, Math.min(28, f.rot * 1.4));
        finsBotSvg += `
          <g transform="translate(${fx.toFixed(1)},${fy.toFixed(1)}) rotate(${(f.deg + 90 + twist).toFixed(1)})" opacity="${gfOp}">
            <rect x="-15" y="-5" width="30" height="10" rx="2" fill="${Math.abs(f.rot) > 1.5 && activeScenario.gridFinsActive ? '#38bdf8' : '#1e3a5f'}" stroke="#7dd3fc" stroke-width="1.2"/>
            <line x1="-10" y1="-5" x2="-10" y2="5" stroke="#0f172a" stroke-width="0.9"/>
            <line x1="0" y1="-5" x2="0" y2="5" stroke="#0f172a" stroke-width="0.9"/>
            <line x1="10" y1="-5" x2="10" y2="5" stroke="#0f172a" stroke-width="0.9"/>
          </g>
        `;
      }
    }

    // Buses RCS vues de dessous (paires opposées pour Tangage, Lacet, Roulis)
    const rcsPairs: { x: number; y: number; dx: number; dy: number; power: number }[] = [
      // Tangage + / -
      { x: cx + bodyR + 4, y: cy - 8, dx: 1, dy: 0, power: tel.rcsPitchPct < -4 ? -tel.rcsPitchPct / 100 : 0 },
      { x: cx - bodyR - 4, y: cy - 8, dx: -1, dy: 0, power: tel.rcsPitchPct > 4 ? tel.rcsPitchPct / 100 : 0 },
      // Lacet + / -
      { x: cx + 8, y: cy + bodyR + 4, dx: 0, dy: 1, power: tel.rcsYawPct > 4 ? tel.rcsYawPct / 100 : 0 },
      { x: cx + 8, y: cy - bodyR - 4, dx: 0, dy: -1, power: tel.rcsYawPct < -4 ? -tel.rcsYawPct / 100 : 0 },
      // Roulis couple pur (2 buses opposées tangentielles)
      { x: cx + bodyR + 4, y: cy + 8, dx: 0, dy: tel.rcsRollPct > 0 ? 1 : -1, power: Math.abs(tel.rcsRollPct) > 4 ? Math.abs(tel.rcsRollPct) / 100 : 0 },
      { x: cx - bodyR - 4, y: cy - 8, dx: 0, dy: tel.rcsRollPct > 0 ? -1 : 1, power: Math.abs(tel.rcsRollPct) > 4 ? Math.abs(tel.rcsRollPct) / 100 : 0 },
    ];
    let rcsBotSvg = '';
    for (const j of rcsPairs) {
      if (j.power < 0.05) continue;
      const len = 14 + 30 * Math.min(1, j.power);
      const ex = j.x + j.dx * len;
      const ey = j.y + j.dy * len;
      const px = -j.dy * 6;
      const py = j.dx * 6;
      rcsBotSvg += `<polygon points="${j.x.toFixed(1)},${j.y.toFixed(1)} ${(ex + px).toFixed(1)},${(ey + py).toFixed(1)} ${(ex - px).toFixed(1)},${(ey - py).toFixed(1)}" fill="#c4b5fd" opacity="${(0.45 + 0.5 * Math.min(1, j.power)).toFixed(2)}"/>`;
    }

    // Moteurs vus de dessous (8 périphériques + 1 central sur F9, ou 1 central sur N2)
    let enginesSvg = '';
    const drawNozzle = (nx: number, ny: number, r: number, on: boolean, vx: number, vy: number) => {
      const fill = on ? (isF9 ? '#fb923c' : '#38bdf8') : '#1e293b';
      const stroke = on ? '#fffbeb' : '#475569';
      let out = `<circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.3" opacity="${on ? '0.92' : '0.55'}"/>`;
      const mag = Math.hypot(vx, vy);
      if (on && mag > 0.06) {
        const len = Math.min(26, 8 + mag * 22);
        const ux = vx / mag;
        const uy = vy / mag;
        const ex = nx + ux * len;
        const ey = ny + uy * len;
        out += `<line x1="${nx.toFixed(1)}" y1="${ny.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="#ffffff" stroke-width="2.2"/>
          <circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="2.6" fill="#34d399"/>`;
      }
      return out;
    };

    const gPitch = tel.tvcPitchDeg / (isF9 ? 8 : 6);
    const gYaw = tel.tvcYawDeg / (isF9 ? 8 : 6);
    const gRoll = tvcRollPct / 100;

    if (isF9) {
      // 8 moteurs périphériques
      const ringR = 37;
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4;
        const nx = cx + Math.cos(a) * ringR;
        const ny = cy + Math.sin(a) * ringR;
        const on = cluster >= 9 || (cluster === 3 && (i === 0 || i === 4));
        // Vecteur tuyère = tangage/lacet parallèle + composante tangentielle « moulin à vent » pour le roulis !
        const tx = -Math.sin(a) * gRoll;
        const ty = Math.cos(a) * gRoll;
        enginesSvg += drawNozzle(nx, ny, 9.5, on, gPitch + tx, gYaw + ty);
      }
      // Moteur central (pas de bras de levier en roulis !)
      enginesSvg += drawNozzle(cx, cy, 10.5, cluster >= 1, gPitch, gYaw);
    } else {
      enginesSvg += drawNozzle(cx, cy, 18, cluster >= 1, gPitch, gYaw);
    }

    // Flèche circulaire de roulis si roulis demandé
    const rollArcSvg =
      Math.abs(rIn) > 0.12
        ? `<path d="M ${cx - 32} ${cy - 95} A 96 96 0 0 ${rIn > 0 ? '1' : '0'} ${cx + 32} ${cy - 95}" fill="none" stroke="#34d399" stroke-width="2.5"/>
           <polygon points="${rIn > 0 ? cx + 32 : cx - 32},${cy - 100} ${rIn > 0 ? cx + 40 : cx - 40},${cy - 94} ${rIn > 0 ? cx + 30 : cx - 30},${cy - 90}" fill="#34d399"/>
           <text x="${cx}" y="${cy - 106}" text-anchor="middle" fill="#6ee7b7" font-size="9.5" font-weight="700">${tr('ROULIS', 'ROLL')} ${rIn > 0 ? '↻' : '↺'}</text>`
        : '';

    svgBot.innerHTML = `
      ${rollArcSvg}
      ${rcsBotSvg}
      ${finsBotSvg}
      <circle cx="${cx}" cy="${cy}" r="${bodyR}" fill="#0f172a" stroke="#64748b" stroke-width="2"/>
      ${enginesSvg}
      <text x="10" y="316" fill="#fdba74" font-size="8.4">${tr('● Orange/Bleu = moteurs allumés · Flèches = braquage TVC', '● Orange/Blue = engines lit · Arrows = TVC deflection')}</text>
      <text x="10" y="330" fill="#7dd3fc" font-size="8.4">${tr('■ Cyan = Grid Fins · ▸ Violet = paires RCS N₂', '■ Cyan = Grid Fins · ▸ Purple = RCS N₂ pairs')}</text>
    `;

    // --- DESSIN 3 : VUE DE FACE (Plan Lacet / Yaw) ---
    const yawTiltDeg = yIn * 7.5;
    const nozYawDeg = Math.max(-18, Math.min(18, tel.tvcYawDeg * 2.1));
    const gfYawDeg = Math.max(-25, Math.min(25, tel.gridFinYawDeg * 1.4));
    const rcsYawL = tel.rcsYawPct > 4 ? Math.min(1, tel.rcsYawPct / 65) : 0;
    const rcsYawR = tel.rcsYawPct < -4 ? Math.min(1, -tel.rcsYawPct / 65) : 0;

    svgFront.innerHTML = `
      ${airArrowsSvg}
      <g transform="rotate(${yawTiltDeg.toFixed(2)} 140 ${cgY.toFixed(1)})">
        ${
          isF9 && !activeScenario.gridFinsActive
            ? `<path d="M126 52 Q140 24 154 52 L154 88 L126 88 Z" fill="#e2e8f0" stroke="#64748b"/>`
            : `<rect x="128" y="68" width="24" height="16" rx="2" fill="#1e293b" stroke="#475569"/>`
        }
        <rect x="128" y="84" width="24" height="190" rx="2" fill="#e2e8f0" stroke="#64748b"/>
        ${
          isF9 && activeScenario.gridFinsActive
            ? `<g transform="translate(128,96) rotate(${gfYawDeg.toFixed(1)})">
                 <rect x="-18" y="-4" width="18" height="8" rx="1.5" fill="#38bdf8" stroke="#0284c7"/>
               </g>
               <g transform="translate(152,96) rotate(${gfYawDeg.toFixed(1)})">
                 <rect x="0" y="-4" width="18" height="8" rx="1.5" fill="#38bdf8" stroke="#0284c7"/>
               </g>`
            : ''
        }
        ${
          rcsYawL > 0.05
            ? `<polygon points="126,86 ${(126 - 38 * rcsYawL).toFixed(1)},79 ${(126 - 38 * rcsYawL).toFixed(1)},93" fill="#c4b5fd" opacity="${(0.45 + 0.5 * rcsYawL).toFixed(2)}"/>`
            : ''
        }
        ${
          rcsYawR > 0.05
            ? `<polygon points="154,86 ${(154 + 38 * rcsYawR).toFixed(1)},79 ${(154 + 38 * rcsYawR).toFixed(1)},93" fill="#c4b5fd" opacity="${(0.45 + 0.5 * rcsYawR).toFixed(2)}"/>`
            : ''
        }
        <g transform="translate(140,274) rotate(${(-nozYawDeg).toFixed(1)})">
          <polygon points="-9,0 9,0 12,14 -12,14" fill="${cluster > 0 ? '#334155' : '#1e293b'}" stroke="#94a3b8"/>
          ${
            cluster > 0
              ? `<polygon points="-8,14 8,14 0,${(14 + plumeLen).toFixed(1)}" fill="${plumeColor}" opacity="0.88"/>
                 <polygon points="-4,14 4,14 0,${(14 + plumeLen * 0.65).toFixed(1)}" fill="#fffbeb" opacity="0.95"/>`
              : `<text x="16" y="12" fill="#94a3b8" font-size="8.5" font-weight="700">${tr(`MOTEUR OFF`, `ENGINE OFF`)}</text>`
          }
        </g>
        <circle cx="140" cy="${cgY.toFixed(1)}" r="6" fill="#0f172a" stroke="#fbbf24" stroke-width="1.8"/>
        <text x="158" y="${(cgY + 3).toFixed(1)}" fill="#fbbf24" font-size="9" font-weight="700">CG</text>
        ${
          Math.abs(yIn) > 0.1
            ? `<path d="M ${yIn > 0 ? '118' : '162'} ${(cgY - 18).toFixed(1)} A 26 26 0 0 ${yIn > 0 ? '1' : '0'} ${yIn > 0 ? '162' : '118'} ${(cgY - 18).toFixed(1)}" fill="none" stroke="#34d399" stroke-width="2.4"/>
               <polygon points="${yIn > 0 ? '162' : '118'},${(cgY - 22).toFixed(1)} ${yIn > 0 ? '169' : '111'},${(cgY - 17).toFixed(1)} ${yIn > 0 ? '160' : '120'},${(cgY - 13).toFixed(1)}" fill="#34d399"/>`
            : ''
        }
      </g>
      <text x="10" y="330" fill="#6ee7b7" font-size="8.5">${tr(`Plan de lacet : β_yaw=${tel.tvcYawDeg.toFixed(1)}° · Fins=${tel.gridFinYawDeg.toFixed(1)}°`, `Yaw plane: β_yaw=${tel.tvcYawDeg.toFixed(1)}° · Fins=${tel.gridFinYawDeg.toFixed(1)}°`)}</text>
    `;

    // --- DESSIN 4 : VUE DE DESSUS (Sommet / Coiffe + 4 Grid Fins + 8 RCS + Vent vu du dessus) ---
    const topWindSvg =
      windDisturb > 0.08
        ? `<g opacity="${Math.min(1, windDisturb + 0.2).toFixed(2)}">
            <line x1="16" y1="${cy}" x2="${(16 + 52 * windDisturb).toFixed(1)}" y2="${cy}" stroke="#f87171" stroke-width="3"/>
            <polygon points="${(16 + 52 * windDisturb).toFixed(1)},${cy - 5} ${(26 + 52 * windDisturb).toFixed(1)},${cy} ${(16 + 52 * windDisturb).toFixed(1)},${cy + 5}" fill="#f87171"/>
            <text x="12" y="${cy - 10}" fill="#fca5a5" font-size="8.5" font-weight="700">${tr('VENT', 'WIND')}</text>
          </g>`
        : '';

    svgTop.innerHTML = `
      ${rollArcSvg}
      ${topWindSvg}
      ${rcsBotSvg}
      ${finsBotSvg}
      <circle cx="${cx}" cy="${cy}" r="${bodyR}" fill="#1e293b" stroke="#94a3b8" stroke-width="2"/>
      ${
        isF9 && activeScenario.gridFinsActive
          ? `<circle cx="${cx}" cy="${cy}" r="${bodyR - 14}" fill="#0f172a" stroke="#475569" stroke-width="1.4"/>
             <text x="${cx}" y="${cy + 3}" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-weight="700">${tr('INTER-ÉTAGE', 'INTERSTAGE')}</text>`
          : `<circle cx="${cx}" cy="${cy}" r="${bodyR - 12}" fill="#e2e8f0" stroke="#64748b" stroke-width="1.2"/>
             <circle cx="${cx}" cy="${cy}" r="9" fill="#cbd5e1" stroke="#475569"/>
             <text x="${cx}" y="${cy + 26}" text-anchor="middle" fill="#334155" font-size="8" font-weight="700">${tr('COIFFE', 'FAIRING')}</text>`
      }
      <text x="10" y="316" fill="#7dd3fc" font-size="8.4">${tr('■ Grid Fins en croix : opposition (tangage/lacet) ou hélice (roulis)', '■ Cross Grid Fins: opposition (Pitch/Yaw) or propeller (Roll)')}</text>
      <text x="10" y="330" fill="#c4b5fd" font-size="8.4">${tr('▸ Paires RCS N₂ : actives dans le vide &amp; secours roulis', '▸ RCS N₂ pairs: active in vacuum &amp; roll backup')}</text>
    `;
  };

  syncButtons();
  renderFrame();

  return () => {
    cancelAnimationFrame(rafId);
  };
}

/**
 * Étape ④ — Guide « Cause → Effet » du tuning + décodeur visuel en français simple des 4 critères de stabilité.
 */
export function renderStep4TuningGuideHtml(opts: {
  readonly regTab: 'ascent' | 'landing';
  readonly ascSummary: AscentEvaluationSummary | null;
  readonly delayBaseMs: number;
  readonly f1Hz: number;
  readonly shortName: string;
}): string {
  const { regTab, ascSummary, delayBaseMs, f1Hz, shortName } = opts;

  if (regTab === 'landing') {
    return `
      <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(52,211,153,0.38);">
        <h3 style="margin:0 0 0.3rem 0;">${tr(`④ Comprendre le tuning — Retour sur Terre &amp; Hoverslam`, `④ Understanding the tuning — Return to Earth &amp; Hoverslam`)}</h3>
        <p class="muted" style="font-size:0.81rem; margin:0 0 0.75rem 0;">
          ${tr(`Lors d’un atterrissage <strong>Hoverslam</strong>, 1 seul Merlin au ralenti (<code>40 %</code>) pousse déjà plus fort que le poids du booster vide (<strong>T/W ≈ 1,25 &gt; 1</strong>) :`, `During a <strong>Hoverslam</strong> landing, a single Merlin at idle (<code>40%</code>) already pushes harder than the weight of the empty booster (<strong>T/W ≈ 1.25 &gt; 1</strong>):`)}
          ${tr(`la fusée ne peut donc <strong>jamais faire de vol stationnaire</strong>. Si elle freine trop tôt, elle repart vers le haut ; trop tard, elle s’écrase !`, `the rocket can therefore <strong>never hover</strong>. If it brakes too early, it climbs back up; too late, it crashes!`)}
          ${tr(`Le régulateur doit annuler l’altitude, la vitesse verticale et la dérive latérale <strong>à la même seconde exacte</strong>.`, `The controller must null the altitude, the vertical velocity and the lateral drift <strong>at the exact same second</strong>.`)}
        </p>

        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(245px, 1fr)); gap:0.7rem; font-size:0.78rem;">
          <div class="card" style="padding:0.75rem; border-left:3px solid #34d399;">
            ${tr(`<strong>1. Choix de la loi de guidage</strong>`, `<strong>1. Choosing the guidance law</strong>`)}
            <ul class="muted" style="margin:0.35rem 0 0 0; padding-left:1rem; line-height:1.45;">
              <li>${tr(`<strong>1D Vertical :</strong> freine seulement en altitude (rate la barge dès qu’il y a du vent ou un déport).`, `<strong>1D Vertical:</strong> brakes in altitude only (misses the barge as soon as there is wind or an offset).`)}</li>
              <li>${tr(`<strong>Forme fermée (ressort ZEM/ZEV) :</strong> ramène latéralement vers la barge comme un ressort amorti.`, `<strong>Closed form (ZEM/ZEV spring):</strong> brings the rocket laterally back toward the barge like a damped spring.`)}</li>
              <li>${tr(`<strong>Convexe temps libre t_f* :</strong> recalcule en direct la durée optimale restante pour poser juste et économiser les ergols.`, `<strong>Convex free-time t_f*:</strong> recomputes live the optimal remaining duration to land accurately and save propellant.`)}</li>
            </ul>
          </div>
          <div class="card" style="padding:0.75rem; border-left:3px solid #38bdf8;">
            ${tr(`<strong>2. Couloir d’allumage &amp; Inclinaison max</strong>`, `<strong>2. Ignition corridor &amp; Max tilt</strong>`)}
            <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">
              ${tr(`<strong>Couloir :</strong> <code>0,2</code> = allumage tardif (économe mais risqué) ; <code>0,8</code> = allumage tôt (sûr mais gourmand en ergols).<br/>`, `<strong>Corridor:</strong> <code>0.2</code> = late ignition (economical but risky); <code>0.8</code> = early ignition (safe but propellant-hungry).<br/>`)}
              ${tr(`<strong>Inclinaison max :</strong> autorise la fusée à se pencher davantage contre un fort vent ou un gros déport (<code>150–225 m</code>), au prix d’un redressement final plus marqué.`, `<strong>Max tilt:</strong> lets the rocket lean further against a strong wind or a large offset (<code>150–225 m</code>), at the cost of a sharper final straightening.`)}
            </p>
          </div>
          <div class="card" style="padding:0.75rem; border-left:3px solid #fbbf24;">
            ${tr(`<strong>3. Porte verticale &amp; Estimateur de masse</strong>`, `<strong>3. Vertical gate &amp; Mass estimator</strong>`)}
            <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">
              ${tr(`<strong>Porte verticale (ex. 70 m) :</strong> altitude sous laquelle le pilote arrête de corriger le latéral pour se redresser droit (<code>&lt; 5°</code>) avant de poser les 4 jambes.<br/>`, `<strong>Vertical gate (e.g. 70 m):</strong> altitude below which the pilot stops correcting laterally to straighten up (<code>&lt; 5°</code>) before touching down on the 4 legs.<br/>`)}
              ${tr(`<strong>Estimateur de masse :</strong> déduit en vol la vraie masse grâce aux accéléromètres pour compenser une erreur de ±10 %.`, `<strong>Mass estimator:</strong> infers the true mass in flight from the accelerometers to compensate for a ±10% error.`)}
            </p>
          </div>
        </div>

        <div class="card" style="margin-top:0.75rem; padding:0.7rem; background:rgba(10,18,34,0.75);">
          <strong style="font-size:0.82rem; display:block; margin-bottom:0.4rem;">${tr(`Les 4 feux verts d’un posé réussi sur la barge`, `The 4 green lights of a successful barge landing`)}</strong>
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:0.45rem; font-size:0.76rem;">
            <div style="padding:0.42rem 0.55rem; border-radius:6px; background:rgba(52,211,153,0.12); border:1px solid rgba(52,211,153,0.35);">${tr(`🎯 <strong>Précision :</strong> <code>|x| ≤ 25 m</code> (sur le pont)`, `🎯 <strong>Accuracy:</strong> <code>|x| ≤ 25 m</code> (on the deck)`)}</div>
            <div style="padding:0.42rem 0.55rem; border-radius:6px; background:rgba(52,211,153,0.12); border:1px solid rgba(52,211,153,0.35);">${tr(`⬇️ <strong>Vitesse verticale :</strong> <code>|v_z| ≤ 3 m/s</code>`, `⬇️ <strong>Vertical velocity:</strong> <code>|v_z| ≤ 3 m/s</code>`)}</div>
            <div style="padding:0.42rem 0.55rem; border-radius:6px; background:rgba(52,211,153,0.12); border:1px solid rgba(52,211,153,0.35);">${tr(`↔️ <strong>Glissement latéral :</strong> <code>|v_x| ≤ 1,5 m/s</code>`, `↔️ <strong>Lateral slip:</strong> <code>|v_x| ≤ 1.5 m/s</code>`)}</div>
            <div style="padding:0.42rem 0.55rem; border-radius:6px; background:rgba(52,211,153,0.12); border:1px solid rgba(52,211,153,0.35);">${tr(`📐 <strong>Verticalité :</strong> <code>|θ| ≤ 5°</code>`, `📐 <strong>Verticality:</strong> <code>|θ| ≤ 5°</code>`)}</div>
          </div>
        </div>
      </div>
    `;
  }

  // Onglet Décollage : tableau Cause -> Effet + Encart Cartographie + Décodeur des 4 feux verts
  const m = ascSummary?.spectrum.margins;
  const dmEff = m ? Math.max(0, m.delayMarginMs - delayBaseMs) : 0;
  const isF9Name = shortName.toLowerCase().includes('falcon');

  const gauge = (title: string, techTag: string, val: number, minOk: number, maxBar: number, unit: string, plain: string) => {
    const ok = Boolean(m?.stable) && val >= minOk;
    const pct = Math.max(4, Math.min(100, (val / maxBar) * 100));
    const thrPct = Math.min(95, (minOk / maxBar) * 100);
    return `
      <div class="card" style="padding:0.65rem; border-left:3px solid ${ok ? '#34d399' : '#f87171'};">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.35rem;">
          <strong style="font-size:0.79rem;">${title}</strong>
          <span class="badge ${ok ? 'ok' : 'err'}">${val.toFixed(unit === 'dB' ? 1 : 0)} ${unit} (≥ ${minOk})</span>
        </div>
        <div class="muted" style="font-size:0.69rem; margin:0.15rem 0 0.35rem 0;">${tr(`Nom automaticien :`, `Control-engineering name:`)} <code>${techTag}</code></div>
        <div style="position:relative; height:8px; background:#1e293b; border-radius:4px; overflow:hidden; margin-bottom:0.35rem;">
          <div style="height:100%; width:${pct.toFixed(0)}%; background:${ok ? '#34d399' : '#f87171'};"></div>
          <div style="position:absolute; top:0; bottom:0; left:${thrPct.toFixed(0)}%; width:2px; background:#fbbf24;" title="${tr(`Seuil minimal ${minOk} ${unit}`, `Minimum threshold ${minOk} ${unit}`)}"></div>
        </div>
        <div class="muted" style="font-size:0.73rem; line-height:1.35;">${plain}</div>
      </div>
    `;
  };

  return `
    <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(56,189,248,0.35);">
      <h3 style="margin:0 0 0.3rem 0;">${tr(`④ Comprendre le tuning — Que fait chaque bouton sur ${shortName} ?`, `④ Understanding the tuning — What does each knob do on ${shortName}?`)}</h3>
      <p class="muted" style="font-size:0.81rem; margin:0 0 0.75rem 0;">
        ${tr(`Régler un pilote automatique, c’est un <strong>jeu de tir à la corde entre deux murs</strong> :`, `Tuning an autopilot is a <strong>tug-of-war between two walls</strong>:`)}
        ${tr(`<strong>trop mou</strong> → la fusée bascule ou dérive vers la tour ;`, `<strong>too soft</strong> → the rocket tips over or drifts toward the tower;`)}
        ${tr(`<strong>trop nerveux</strong> → le pilote réveille la vibration souple ou colle les vérins en butée (<code>±8° / 95 A</code>).`, `<strong>too aggressive</strong> → the pilot wakes up the flexible vibration or pins the actuators against their stops (<code>±8° / 95 A</code>).`)}
        ${tr(`<br/><span style="color:#bae6fd;"><strong>Bon à savoir (symétrie cylindrique) :</strong> une fusée n’a que <strong>4 vraies commandes</strong> (Tangage, Lacet, Roulis, Poussée — le vent est une perturbation externe, pas un 4ᵉ axe !). Comme le fuselage est rond, <strong>un seul jeu de gains <code>(Kp, Kd, Ki, Notch)</code> pilote à l’identique le Tangage et le Lacet</strong>.</span>`, `<br/><span style="color:#bae6fd;"><strong>Good to know (cylindrical symmetry):</strong> a rocket has only <strong>4 real commands</strong> (Pitch, Yaw, Roll, Thrust — wind is an external disturbance, not a 4th axis!). Since the fuselage is round, <strong>a single set of gains <code>(Kp, Kd, Ki, Notch)</code> drives Pitch and Yaw identically</strong>.</span>`)}
      </p>

      <!-- Tableau Cause -> Effet -->
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.65rem; margin-bottom:0.75rem; font-size:0.77rem;">
        <div class="card" style="padding:0.7rem; border-left:3px solid #38bdf8;">
          ${tr(`<strong>K_p — La raideur (« le ressort »)</strong>`, `<strong>K_p — Stiffness (“the spring”)</strong>`)}
          <p class="muted" style="margin:0.3rem 0 0 0; line-height:1.4;">
            ${tr(`• <strong>Trop bas :</strong> la fusée est molle et bascule ou dérive vers la tour.<br/>`, `• <strong>Too low:</strong> the rocket is soft and tips over or drifts toward the tower.<br/>`)}
            ${tr(`• <strong>Trop haut :</strong> coups de volant brutaux, oscillations et saturation TVC.`, `• <strong>Too high:</strong> abrupt steering jerks, oscillations and TVC saturation.`)}
          </p>
        </div>
        <div class="card" style="padding:0.7rem; border-left:3px solid #34d399;">
          ${tr(`<strong>K_d — L’amortisseur (« le frein »)</strong>`, `<strong>K_d — The damper (“the brake”)</strong>`)}
          <p class="muted" style="margin:0.3rem 0 0 0; line-height:1.4;">
            ${tr(`• Freine la vitesse de bascule (comme un amortisseur de voiture).<br/>`, `• Brakes the tipping rate (like a car shock absorber).<br/>`)}
            ${tr(`• <strong>Trop bas :</strong> la fusée « pompe » ; <strong>trop haut :</strong> amplifie le bruit IMU et la flexion.`, `• <strong>Too low:</strong> the rocket “pumps”; <strong>too high:</strong> amplifies IMU noise and bending.`)}
          </p>
        </div>
        <div class="card" style="padding:0.7rem; border-left:3px solid #fbbf24;">
          ${tr(`<strong>K_i — L’anti-dérive (« la mémoire »)</strong>`, `<strong>K_i — The anti-drift (“the memory”)</strong>`)}
          <p class="muted" style="margin:0.3rem 0 0 0; line-height:1.4;">
            ${tr(`• Efface un biais constant (vent latéral au pas de tir ou moteur décentré de 6 cm).<br/>`, `• Erases a constant bias (crosswind on the pad or an engine offset by 6 cm).<br/>`)}
            ${tr(`• Borné (<em>anti-windup</em>) car trop élevé il ajoute du retard.`, `• Bounded (<em>anti-windup</em>) because too high a value adds lag.`)}
          </p>
        </div>
        <div class="card" style="padding:0.7rem; border-left:3px solid #f472b6;">
          ${tr(`<strong>Filtre Notch (« casque anti-bruit »)</strong>`, `<strong>Notch filter (“noise-cancelling headphones”)</strong>`)}
          <p class="muted" style="margin:0.3rem 0 0 0; line-height:1.4;">
            ${tr(`• « Bouche les oreilles » du pilote juste à <code>f₁ = ${f1Hz.toFixed(2)} Hz</code> (flexion).<br/>`, `• “Plugs the pilot’s ears” right at <code>f₁ = ${f1Hz.toFixed(2)} Hz</code> (bending).<br/>`)}
            ${tr(`• <strong>Si coupé :</strong> résonance destructrice ; <strong>si trop large :</strong> ajoute du retard de phase.`, `• <strong>If disabled:</strong> destructive resonance; <strong>if too wide:</strong> adds phase lag.`)}
          </p>
        </div>
      </div>

      <!-- Pourquoi une cartographie 4 points + Gain Scheduling physique par autorité μ_c(t) ? -->
      <div class="card" style="padding:0.72rem 0.82rem; margin-bottom:0.85rem; border:1px solid rgba(56,189,248,0.35); background:rgba(56,189,248,0.06); font-size:0.77rem; line-height:1.45;">
        <strong style="color:#7dd3fc;">${tr(`⚙️ Poussée T ↔ Autorité μ_c(t) = T·l_g / I_yy ↔ PID : pourquoi les gains doivent s’adapter ?`, `⚙️ Thrust T ↔ Authority μ_c(t) = T·l_g / I_yy ↔ PID: why must the gains adapt?`)}</strong><br/>
        <span class="muted">
          ${
            isF9Name
              ? tr(`Au décollage, Falcon 9 pèse <strong>550 t</strong> (<code>T/W = 1,4</code>). Juste avant MECO, elle ne pèse plus que <strong>138 t</strong> avec la même poussée (<code>T/W &gt; 4</code>) et son CG remonte vers le nez (<code>l_g</code> passe de 25 m à 35 m) : <strong>1° de tuyère fait tourner la fusée ~4× plus fort qu’au sol !</strong> Inversement, pendant le <em>creux de poussée Max-Q</em> (72 %), la poussée baisse alors que le vent est au maximum.`, `At liftoff, Falcon 9 weighs <strong>550 t</strong> (<code>T/W = 1.4</code>). Just before MECO, it weighs only <strong>138 t</strong> with the same thrust (<code>T/W &gt; 4</code>) and its CG moves toward the nose (<code>l_g</code> goes from 25 m to 35 m): <strong>1° of nozzle deflection turns the rocket ~4× harder than on the ground!</strong> Conversely, during the <em>Max-Q thrust bucket</em> (72%), thrust drops just when the wind is at its maximum.`)
              : tr(`Au décollage, le Micro-lanceur N2 pèse <strong>18,5 t</strong> (<code>T/W = 1,4</code>). Avant fin de combustion, il ne pèse plus que <strong>~2,4 t</strong> et son CG remonte : <strong>1° de tuyère fait tourner la fusée ~4× plus fort qu’au sol !</strong> Inversement, pendant le <em>creux de poussée Max-Q</em> (60 %), l’autorité chute brièvement.`, `At liftoff, the N2 micro-launcher weighs <strong>18.5 t</strong> (<code>T/W = 1.4</code>). Before burnout, it weighs only <strong>~2.4 t</strong> and its CG moves up: <strong>1° of nozzle deflection turns the rocket ~4× harder than on the ground!</strong> Conversely, during the <em>Max-Q thrust bucket</em> (60%), authority briefly drops.`)
          }
          <br/>
          ${tr(`<strong>Invariance dynamique (Pack B2) :</strong> en normalisant en continu <code>K_p(t) = K_p0 · (μ_c0 / μ_c(t))</code> et <code>K_d(t) = K_d0 · (μ_c0 / μ_c(t))</code>, le produit <code>K_p · μ_c = ω_n²</code> et l’amortissement <code>ζ</code> restent <strong>constants du décollage à MECO</strong> — ce qui réduit la flexion de pointe en N3 couplé de <em>909 mm</em> à <em>4 mm</em> !`, `<strong>Dynamic invariance (Pack B2):</strong> by continuously normalizing <code>K_p(t) = K_p0 · (μ_c0 / μ_c(t))</code> and <code>K_d(t) = K_d0 · (μ_c0 / μ_c(t))</code>, the product <code>K_p · μ_c = ω_n²</code> and the damping <code>ζ</code> remain <strong>constant from liftoff to MECO</strong> — which reduces the peak bending in coupled N3 from <em>909 mm</em> to <em>4 mm</em>!`)}
        </span>
      </div>

      <!-- Décodeur simple des 4 feux verts -->
      <strong style="font-size:0.84rem; display:block; margin-bottom:0.45rem;">${tr(`Comment lire les 4 feux verts de stabilité (sans être automaticien — rappel : <code>6 dB = facteur 2</code>) :`, `How to read the 4 green stability lights (no control-engineering degree needed — reminder: <code>6 dB = factor 2</code>):`)}</strong>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:0.65rem;">
        ${gauge(
          tr('1. Marge anti-décrochage lent', '1. Slow-divergence margin'),
          'LFGM',
          m?.lfgmDb ?? 0,
          6,
          18,
          'dB',
          tr(`6 dB = facteur 2 : même si la poussée moteur était divisée par 2, la fusée ne basculerait toujours pas !`, `6 dB = factor 2: even if engine thrust were halved, the rocket would still not tip over!`),
        )}
        ${gauge(
          tr('2. Marge anti-vibration', '2. Anti-vibration margin'),
          'HFGM',
          m?.hfgmDb ?? 0,
          6,
          18,
          'dB',
          tr(`6 dB = facteur 2 : même si le gain ou la sensibilité de flexion était multiplié par 2, aucune résonance !`, `6 dB = factor 2: even if the gain or the bending sensitivity were doubled, no resonance!`),
        )}
        ${gauge(
          tr('3. Marge d’amortissement', '3. Damping margin'),
          tr('PM (Marge de phase)', 'PM (Phase margin)'),
          m?.phaseMarginDeg ?? 0,
          30,
          70,
          '°',
          tr(`Sous 30° la fusée « pompe » ; à 0° elle oscille sans fin. Plus c’est haut, plus l’arrêt est propre.`, `Below 30° the rocket “pumps”; at 0° it oscillates endlessly. The higher it is, the cleaner the settling.`),
        )}
        ${gauge(
          tr('4. Marge de retard', '4. Delay margin'),
          tr('DM (Marge de délai)', 'DM (Delay margin)'),
          dmEff,
          100,
          250,
          'ms',
          tr(`Nombre de millisecondes de retard imprévu (capteur, bus, vérin) que la fusée peut encaisser sans diverger.`, `Number of milliseconds of unexpected delay (sensor, bus, actuator) the rocket can absorb without diverging.`),
        )}
      </div>
    </div>
  `;
}

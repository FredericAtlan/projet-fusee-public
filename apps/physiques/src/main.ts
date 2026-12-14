import { mountPhysicsExplorer } from '../../shared/physics_explorer.js';
import type { SketchVehicleId } from '../../shared/rocket_sketch.js';
import { mountHeaderMusicPlayer } from '../../shared/music_player.js';

mountHeaderMusicPlayer();

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const auditBadge = el('audit-badge');

const qp = new URLSearchParams(window.location.search);
const initVeh: SketchVehicleId =
  qp.get('vehicle') === 'veh-generique-n2' ? 'veh-generique-n2' : 'veh-falcon9-b5';

mountPhysicsExplorer(el('physics-explorer-root'), {
  mode: 'browse',
  vehicleId: initVeh,
  allowVehicleSwitch: true,
  initialPhenomenonId: qp.get('ph') ?? 'flexion',
  onAuditSummary: (summary) => {
    auditBadge.className = `badge ${summary.ok ? 'ok' : 'err'}`;
    auditBadge.textContent = summary.ok
      ? `COUPLAGE N2 OK (${summary.subsystemsCount} modules, ${summary.signalsCount} signaux)`
      : `COUPLAGE ERREUR (${summary.issuesCount})`;
  },
});

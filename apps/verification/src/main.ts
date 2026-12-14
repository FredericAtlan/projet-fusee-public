import { mountHeaderMusicPlayer } from '../../shared/music_player.js';
import { mountVerificationDashboard } from '../../shared/verification_dashboard.js';

mountVerificationDashboard(document.getElementById('verification-dashboard-root') as HTMLElement, document.getElementById('verif-badge') as HTMLElement);

mountHeaderMusicPlayer();

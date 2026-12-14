import { mountHeaderMusicPlayer } from '../../shared/music_player.js';
import { mountTuningBench } from '../../shared/tuning_bench_ui.js';

mountTuningBench(document.getElementById('reglage-root') as HTMLElement, document.getElementById('bench-badge') as HTMLElement);

mountHeaderMusicPlayer();

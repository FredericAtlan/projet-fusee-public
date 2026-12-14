"""CLI : exécute la campagne Monte Carlo LHS et exporte les enveloppes.

Usage :
  python scripts/run_monte_carlo.py --samples 60 --seed 2026 --out outputs/monte_carlo
"""
from __future__ import annotations

import argparse
from pathlib import Path
import time

from launchsim.analysis.monte_carlo import export_campaign_artifacts, run_monte_carlo_campaign


def main() -> None:
    parser = argparse.ArgumentParser(description="Campagne Monte Carlo LaunchSim")
    parser.add_argument("--samples", type=int, default=60, help="Nombre de tirages LHS (défaut: 60)")
    parser.add_argument("--seed", type=int, default=2026, help="Graine aléatoire reproductible")
    parser.add_argument("--out", type=Path, default=Path("outputs/monte_carlo"), help="Dossier de sortie")
    parser.add_argument("--v6", action="store_true", help="Modèles v6 séparés (sans le socle N2)")
    args = parser.parse_args()

    t0 = time.perf_counter()
    campaign = run_monte_carlo_campaign(n_samples=args.samples, seed=args.seed, socle_n2=not args.v6)
    files = export_campaign_artifacts(campaign, out_dir=args.out)
    elapsed = time.perf_counter() - t0

    s = campaign["summary"]
    m = s["metrics"]
    print(f"Campagne Monte Carlo terminée en {elapsed:.2f} s ({s['n_samples']} tirages LHS, seed={s['seed']})")
    print(f"Taux de conformité global : {s['pass_rate_pct']:.1f} %")
    print(f"Corrélation vent vers tour vs marge : {s['corr_wind_toward_tower_vs_clearance']:+.4f}")
    print(
        f"  Tower clearance min : P05={m['min_tower_clearance_m']['p05']:.2f} m | "
        f"P50={m['min_tower_clearance_m']['p50']:.2f} m | min={m['min_tower_clearance_m']['min']:.2f} m"
    )
    print(
        f"  Charge |q*alpha|    : P50={m['peak_q_alpha_kpa_deg']['p50']:.1f} | "
        f"P95={m['peak_q_alpha_kpa_deg']['p95']:.1f} | max={m['peak_q_alpha_kpa_deg']['max']:.1f} kPa·deg"
    )
    print(
        f"  Pic TVC |beta|      : P50={m['peak_beta_deg']['p50']:.2f}° | "
        f"P95={m['peak_beta_deg']['p95']:.2f}° | max={m['peak_beta_deg']['max']:.2f}°"
    )
    print(
        f"  Side-load crête     : P50={m['peak_side_load_kn']['p50']:.2f} kN | "
        f"P95={m['peak_side_load_kn']['p95']:.2f} kN"
    )
    print(
        f"  Pôle critique (tous): P50={m['worst_closed_loop_pole_re']['p50']:+.4f} | "
        f"max={m['worst_closed_loop_pole_re']['max']:+.4f} s⁻¹"
    )
    print(
        f"  Pôle oscillatoire   : P50={m['worst_oscillatory_pole_re']['p50']:+.4f} | "
        f"max={m['worst_oscillatory_pole_re']['max']:+.4f} s⁻¹"
    )
    print("Fichiers générés :", {k: str(v) for k, v in files.items()})


if __name__ == "__main__":
    main()

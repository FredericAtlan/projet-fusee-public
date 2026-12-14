"""Chargement et interpolation C^2 des contrats JSON (thermo et GNC)."""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
from pathlib import Path

import numpy as np
from scipy.interpolate import RectBivariateSpline

R_UNIVERSAL = 8314.462618  # J / (kmol * K)


def smooth_clamp(x: float, lo: float, hi: float, eps: float = 1e-3) -> float:
    """Clamping C^inf par softplus lissé pour préserver la régularité du Jacobien."""
    span = max(hi - lo, 1e-9)
    k = eps * span
    x_lo = lo + 0.5 * ((x - lo) + math.sqrt((x - lo) ** 2 + k * k))
    x_clamped = hi - 0.5 * ((hi - x_lo) + math.sqrt((hi - x_lo) ** 2 + k * k))
    return float(x_clamped)


@dataclass(frozen=True)
class EngineThermoTable:
    """Interpolateur bicubique C^2 : (Pc [Pa], MR [-]) -> (T_ad, gamma, R_g, cstar)."""

    pc_bar: np.ndarray
    mr: np.ndarray
    tc_spline: RectBivariateSpline
    gamma_spline: RectBivariateSpline
    mw_spline: RectBivariateSpline
    cstar_spline: RectBivariateSpline
    expansion_ratio: float
    rho_ox: float
    rho_fuel: float
    origin: str = "non spécifiée"

    @classmethod
    def from_json(cls, path: Path | str) -> "EngineThermoTable":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        cea = raw["cea"]
        pc = np.asarray(cea["pc_bar"], dtype=float)
        mr = np.asarray(cea["mr"], dtype=float)
        kx = min(3, pc.size - 1)
        ky = min(3, mr.size - 1)
        return cls(
            pc_bar=pc,
            mr=mr,
            tc_spline=RectBivariateSpline(pc, mr, np.asarray(cea["Tc_K"], dtype=float), kx=kx, ky=ky),
            gamma_spline=RectBivariateSpline(pc, mr, np.asarray(cea["gamma_chamber"], dtype=float), kx=kx, ky=ky),
            mw_spline=RectBivariateSpline(pc, mr, np.asarray(cea["mol_wt_g_mol"], dtype=float), kx=kx, ky=ky),
            cstar_spline=RectBivariateSpline(pc, mr, np.asarray(cea["cstar_m_s"], dtype=float), kx=kx, ky=ky),
            expansion_ratio=float(cea["expansion_ratio"]),
            rho_ox=float(raw["feedline_fluids"]["LOX"]["rho_kg_m3"]),
            rho_fuel=float(raw["feedline_fluids"]["LCH4"]["rho_kg_m3"]),
            origin=str(raw.get("origin", "non spécifiée")),
        )

    def query(self, pc_pa: float, mr: float) -> tuple[float, float, float, float]:
        """Retourne (T_ad [K], gamma [-], R_gas [J/(kg*K)], cstar [m/s]) de classe C^2."""
        pc_b = smooth_clamp(pc_pa * 1e-5, float(self.pc_bar[0]), float(self.pc_bar[-1]), eps=0.01)
        mr_c = smooth_clamp(mr, float(self.mr[0]), float(self.mr[-1]), eps=0.01)
        tc = float(self.tc_spline(pc_b, mr_c, grid=False))
        gamma = float(self.gamma_spline(pc_b, mr_c, grid=False))
        mw = float(self.mw_spline(pc_b, mr_c, grid=False))
        cstar = float(self.cstar_spline(pc_b, mr_c, grid=False))
        r_gas = R_UNIVERSAL / mw
        return tc, gamma, r_gas, cstar


@dataclass(frozen=True)
class PadGains:
    """Gains de la phase « pas de tir » (socle N2) : PD + retour de dérive latérale.

    beta = kp·(theta − theta_ref) + kd·theta_dot, avec theta_ref = −(ky·y + kyd·y_dot) borné à ±theta_ref_max.
    """

    kp: float
    kd: float
    ky: float
    kyd: float
    theta_ref_max_deg: float = 4.0


@dataclass(frozen=True)
class FlightGains:
    """Gains de vol réglés sur l'ascension N2 (PD attitude + coupe-bande), section `phases.vol_n2`."""

    kp: float
    kd: float
    notch_f0_hz: float
    notch_zeta_num: float
    notch_zeta_den: float


@dataclass(frozen=True)
class TVCGainsContract:
    """Contrat JSON de synthèse GNC (gains PD + filtre coupe-bande + marges sur 81 cas dispersés)."""

    kp: float
    kd: float
    notch_f0_hz: float
    notch_zeta_num: float
    notch_zeta_den: float
    lfgm_min_dispersed_db: float
    hfgm_min_dispersed_db: float
    phase_margin_min_dispersed_deg: float
    delay_margin_min_dispersed_ms: float
    worst_closed_loop_re_dispersed: float
    pad: PadGains | None = None   # gains par phase (socle N2) ; None = gains Max-Q partout (v6)
    flight_n2: FlightGains | None = None   # gains de vol réglés sur l'ascension N2 ; None = « controller » v6

    @classmethod
    def from_json(cls, path: Path | str) -> "TVCGainsContract":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        ctrl = raw["controller"]
        notch = raw["notch"]
        margins = raw["margins_dispersed_envelope"]
        return cls(
            kp=float(ctrl["kp"]),
            kd=float(ctrl["kd"]),
            notch_f0_hz=float(notch["f0_hz"]),
            notch_zeta_num=float(notch["zeta_num"]),
            notch_zeta_den=float(notch["zeta_den"]),
            lfgm_min_dispersed_db=float(margins["lfgm_min_dB"]),
            hfgm_min_dispersed_db=float(margins["hfgm_min_dB"]),
            phase_margin_min_dispersed_deg=float(margins["phase_margin_min_deg"]),
            delay_margin_min_dispersed_ms=float(margins["delay_margin_min_ms"]),
            worst_closed_loop_re_dispersed=float(margins["worst_closed_loop_re_s_inv"]),
            pad=_pad_gains(raw),
            flight_n2=_flight_gains(raw),
        )


def _pad_gains(raw: dict) -> PadGains | None:
    pad = raw.get("phases", {}).get("pas_de_tir")
    if not pad:
        return None
    return PadGains(
        kp=float(pad["kp"]),
        kd=float(pad["kd"]),
        ky=float(pad["ky_rad_m"]),
        kyd=float(pad["kyd_rad_s_m"]),
        theta_ref_max_deg=float(pad.get("theta_ref_max_deg", 4.0)),
    )


def _flight_gains(raw: dict) -> FlightGains | None:
    f = raw.get("phases", {}).get("vol_n2")
    if not f:
        return None
    n = f["notch"]
    return FlightGains(kp=float(f["kp"]), kd=float(f["kd"]), notch_f0_hz=float(n["f0_hz"]),
                       notch_zeta_num=float(n["zeta_num"]), notch_zeta_den=float(n["zeta_den"]))

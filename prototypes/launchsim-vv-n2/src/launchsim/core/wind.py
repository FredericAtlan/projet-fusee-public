"""Socle N2 : champ de vent utilisable par le propagateur 6-DOF (vent moyen + turbulence de Dryden figée).

Le filtre `DrydenLateralTurbulence` est un générateur pas à pas avec un état interne : on ne peut pas l'appeler
directement depuis le second membre d'un intégrateur adaptatif (DOP853 évalue le second membre à des instants
non monotones). On le déroule donc une fois **en altitude** (hypothèse de turbulence figée de Taylor : le lanceur
traverse un champ qui ne change pas pendant son passage), puis on interpole.

Pour dérouler le filtre en espace, on lui donne une vitesse fictive V et un pas dt = ds / V : la constante de
temps τ = L / V vaut alors L / ds pas d'espace, quel que soit V. Le spectre spatial est celui de Dryden.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from launchsim.core.atmosphere import DrydenLateralTurbulence


@dataclass(frozen=True)
class WindField:
    """Vent horizontal NED : profil moyen en loi puissance + turbulence latérale de Dryden figée en altitude."""

    speed_ref_m_s: float = 0.0        # vent moyen à la hauteur de référence [m/s]
    h_ref_m: float = 10.0             # hauteur de référence [m]
    shear_exponent: float = 1.0 / 7.0 # loi puissance (hypothèse classique de couche limite)
    direction_from_north_rad: float = 0.0   # direction VERS laquelle souffle le vent (0 = vers le nord)
    sigma_turb_m_s: float = 0.0       # écart type de la turbulence latérale [m/s]
    scale_length_m: float = 200.0     # échelle de Dryden [m]
    h_max_m: float = 20_000.0
    ds_m: float = 2.0
    seed: int = 42

    def __post_init__(self) -> None:
        n = int(self.h_max_m / self.ds_m) + 1
        h = np.linspace(0.0, self.h_max_m, n)
        turb_n = np.zeros(n)
        turb_e = np.zeros(n)
        if self.sigma_turb_m_s > 0.0:
            v_fict = 10.0
            dt = self.ds_m / v_fict
            for comp, seed in ((turb_n, self.seed), (turb_e, self.seed + 1)):
                gen = DrydenLateralTurbulence(self.sigma_turb_m_s, self.scale_length_m, seed=seed)
                for _ in range(int(5 * self.scale_length_m / self.ds_m)):   # mise en régime du filtre
                    gen.step(v_fict, dt)
                for i in range(n):
                    comp[i] = gen.step(v_fict, dt)
        object.__setattr__(self, "_h", h)
        object.__setattr__(self, "_turb_n", turb_n)
        object.__setattr__(self, "_turb_e", turb_e)

    def mean_speed(self, alt_m: float) -> float:
        if self.speed_ref_m_s == 0.0:
            return 0.0
        return self.speed_ref_m_s * (max(alt_m, 0.5) / self.h_ref_m) ** self.shear_exponent

    def wind_ned(self, _t: float, alt_m: float) -> np.ndarray:
        u = self.mean_speed(alt_m)
        h = float(np.clip(alt_m, 0.0, self.h_max_m))
        tn = float(np.interp(h, self._h, self._turb_n))
        te = float(np.interp(h, self._h, self._turb_e))
        return np.array([u * math.cos(self.direction_from_north_rad) + tn,
                         u * math.sin(self.direction_from_north_rad) + te, 0.0])

    def __call__(self, t: float, alt_m: float) -> np.ndarray:
        return self.wind_ned(t, alt_m)

    @property
    def turbulence_samples(self) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        return self._h, self._turb_n, self._turb_e

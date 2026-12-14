"""Vérification indépendante des marges (v5, réutilisée pour la v6) : balayage du gain de boucle k (A - k B C) et
Usage : python -I marges_v6.py <dossier v6 décompressé> <scripts/stage1_design_gnc.py de la v5> (linéarisation v5, indépendante de celle de la v6 ; gains lus dans le JSON v6)"""
import sys, math, importlib.util
import numpy as np
from scipy import linalg, optimize
root = sys.argv[1]
sys.path.insert(0, root + "/src")
spec = importlib.util.spec_from_file_location("gnc", sys.argv[2])
g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)
from launchsim.physics.coupled_flex import CoupledFlexibleRocket, FlexibleVehicleParams, BiquadNotchFilter
from launchsim.physics.ema_tvc import EMAActuator5thOrder, EMAParams
import json
J = json.load(open(root + "/data/generated/tvc_gains.json"))
g.KP, g.KD = J["controller"]["kp"], J["controller"]["kd"]
print("Gains lus :", J["controller"], J["notch"])
ema = EMAActuator5thOrder(EMAParams()); notch = BiquadNotchFilter(J["notch"]["f0_hz"], J["notch"]["zeta_num"], J["notch"]["zeta_den"])

def maxre(A,B,C,k):
    ev = linalg.eigvals(A - k*B@C)
    return max(e.real for e in ev if abs(e) > 1e-3)

def marges(A,B,C):
    ks = np.logspace(-2, 1.5, 700); st = np.array([maxre(A,B,C,k) < 0 for k in ks])
    assert st[np.argmin(abs(ks-1))], "instable à k=1"
    i1 = np.argmin(abs(ks-1)); lo = i1; hi = i1
    while lo > 0 and st[lo-1]: lo -= 1
    while hi < len(ks)-1 and st[hi+1]: hi += 1
    klo = optimize.brentq(lambda k: maxre(A,B,C,k), ks[lo-1], ks[lo]) if lo > 0 else 0.0
    khi = optimize.brentq(lambda k: maxre(A,B,C,k), ks[hi], ks[hi+1]) if hi < len(ks)-1 else np.inf
    L = lambda w: (C @ linalg.solve(1j*w*np.eye(17) - A, B))[0,0]
    ws = np.logspace(-2, 3, 20000); m = np.array([abs(L(w)) for w in ws]) - 1
    pm, dm = [], []
    for i in np.where(np.sign(m[:-1]) != np.sign(m[1:]))[0]:
        wc = optimize.brentq(lambda w: abs(L(w)) - 1, ws[i], ws[i+1]); l = L(wc)
        p = (math.degrees(math.atan2(l.imag, l.real)) + 180) % 360   # rotation horaire jusqu'à -1, dans [0, 360)
        pm.append(min(p, 360 - p)); dm.append(math.radians(p)/wc*1000)
    return -20*math.log10(klo) if klo > 0 else np.inf, 20*math.log10(khi), min(pm), min(dm)

print("Points nominaux (LFGM dB, HFGM dB, PM deg, DM ms) :")
for n, q, v in g.FLIGHT_POINTS:
    veh = CoupledFlexibleRocket(params=FlexibleVehicleParams(q_dyn_pa=q, v_air_m_s=v))
    print(f"  {n:13s}", ["%.2f" % x for x in marges(*g.linearize_open_loop(veh, ema, notch, g.KP, g.KD))])
print("Pire cas sur la grille f1 0,8..1,2 x psi 0,75..1,25 x 3 points :")
res = []
for n, q, v in g.FLIGHT_POINTS:
    for f in np.linspace(0.8, 1.2, 9):
        for s in (0.75, 1.0, 1.25):
            p = FlexibleVehicleParams(q_dyn_pa=q, v_air_m_s=v, freq_modes_hz=(3.6*f, 10.2), psi_imu=(0.002*s, 0.001*s))
            res.append((n, round(f,2), s) + marges(*g.linearize_open_loop(CoupledFlexibleRocket(params=p), ema, notch, g.KP, g.KD)))
for j, lab in zip(range(3,7), ["LFGM", "HFGM", "PM", "DM"]):
    r = min(res, key=lambda x: x[j]); print(f"  {lab} min = {r[j]:.2f} à {r[:3]}")
# Ancien réglage v4 pour comparaison
notch_old = BiquadNotchFilter(3.6, 0.02, 0.5)
veh = CoupledFlexibleRocket(params=FlexibleVehicleParams(q_dyn_pa=28000, v_air_m_s=260))
A,B,C = g.linearize_open_loop(veh, ema, notch_old, 2.6, 1.45)
print("Ancien réglage v4 à maxq nominal :", ["%.2f" % x for x in marges(A,B,C)])

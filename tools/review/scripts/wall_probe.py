import sys, pickle, glob
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np
import lidar as lidar_mod
CT = pickle.load(open(sorted(glob.glob('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/ct1m_*.pkl'))[-1], 'rb'))
LID = lidar_mod.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
rng = np.random.default_rng(1)
for k in sorted(CT):
    if not k.startswith(('CON_14', 'CON_15', 'CON_16', 'CON_17', 'CON_20', 'COM_16', 'CON_23', 'CON_08', 'CON_09', 'CON_07', 'VEG_07', 'VEG_10', 'CON_32')):
        continue
    it = CT[k]
    L = np.array([np.hypot(*np.diff(i[1][:, [0, 2]], axis=0).T).sum() for i in it])
    dz, dd = [], []
    for i in rng.choice(len(it), min(300, len(it)), replace=False):
        W = it[i][1]
        for x, y, z in W[::max(1, len(W) // 3)]:
            if not LID.covers(x, z): continue
            ii, jj = int((x - LID.X0) / LID.res), int((z - LID.Z0) / LID.res)
            dtm = LID.dtm[jj - 3:jj + 4, ii - 3:ii + 4]; dsm = LID.dsm[jj - 2:jj + 3, ii - 2:ii + 3]
            if not (np.isfinite(dtm).any() and np.isfinite(dsm).any()): continue
            dz.append(y - np.nanmin(dtm)); dd.append(np.nanmax(dsm) - np.nanmin(dtm))
    dz, dd = np.array(dz), np.array(dd)
    print(f'{k:14s} n={len(it):6d} totlen={L.sum()/1000:7.1f}km  y-dtmmin pct {np.percentile(dz,[10,50,90]).round(2) if len(dz) else None}  dsm-dtm {np.percentile(dd,[10,50,90]).round(2) if len(dd) else None}')

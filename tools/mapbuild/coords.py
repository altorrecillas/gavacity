"""CLI: convert between game world coords and WGS84.
  coords.py ll2w <lat> <lon>      → x z
  coords.py w2ll <x> <z>          → lat lon
"""
import os, sys
_libs = os.environ.get('GAVA_PYLIBS')
if _libs:
    sys.path.insert(0, _libs)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geo
if sys.argv[1] == 'll2w':
    x, z = geo.ll_to_world(float(sys.argv[3]), float(sys.argv[2]))
    print(f'{float(x):.1f} {float(z):.1f}')
else:
    lon, lat = geo.world_to_ll(float(sys.argv[2]), float(sys.argv[3]))
    print(f'{float(lat):.6f} {float(lon):.6f}')

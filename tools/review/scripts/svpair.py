"""Street View reference + same-pose game render, side by side (reference only, never shipped).
  svpair.py <name> <lat> <lon> <heading> [pitch=0] [--norender] [--nosv]
Writes sv/refs/<name>.png, sv/refs/<name>.pose (x z heading tilt fov from the final pano URL),
shot/<name>_game.png and shot/<name>_cmp.jpg."""
import sys, os, re, subprocess, math
sys.path.insert(0, 'pylibs')
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import geo
from PIL import Image
SUN = sys.argv[sys.argv.index('--sun') + 1] if '--sun' in sys.argv else None
args = [a for k, a in enumerate(sys.argv[1:], 1) if not a.startswith('--') and sys.argv[k - 1] != '--sun']
name, lat, lon, hd = args[0], float(args[1]), float(args[2]), float(args[3])
pitch = float(args[4]) if len(args) > 4 else 0.0
ref = f'sv/refs/{name}.png'; posef = f'sv/refs/{name}.pose'
if '--nosv' not in sys.argv or not os.path.exists(posef):
    r = subprocess.run(['node', 'shot/sv.mjs', str(lat), str(lon), str(hd), ref, str(pitch + 90 - 90), '80'], capture_output=True, text=True, timeout=300)
    url = next((l[4:] for l in r.stdout.splitlines() if l.startswith('url ')), '')
    m = re.search(r'@(-?[\d.]+),(-?[\d.]+),[\d.]+a,([\d.]+)y,([\d.]+)h(?:,([\d.]+)t)?', url)
    if not m:
        print('no pano pose in url', url, r.stderr[-500:]); sys.exit(1)
    plat, plon, fov, ph, pt = float(m[1]), float(m[2]), float(m[3]), float(m[4]), float(m[5] or 90)
    x, z = geo.ll_to_world(plon, plat)
    open(posef, 'w').write(f'{float(x):.2f} {float(z):.2f} {ph:.1f} {pt:.1f} {fov:.1f} {plat:.6f} {plon:.6f}\n')
    print('pano', plat, plon, 'heading', ph, 'tilt', pt, 'fov', fov, '→ world', round(float(x), 1), round(float(z), 1),
          'offset from request %.1f m' % math.hypot(*(a - b for a, b in zip(geo.ll_to_world(plon, plat), geo.ll_to_world(lon, lat)))))
x, z, ph, pt, fov = map(float, open(posef).read().split()[:5])
if '--norender' not in sys.argv:
    vfov = float(os.environ.get('VFOV', 2 * math.degrees(math.atan(math.tan(math.radians(fov / 2)) / 1.6))))
    cam = f'{x:.2f},-{os.environ.get("CAMH", "2.5")},{z:.2f},{-math.radians(ph):.4f},{math.radians(pt - 90):.4f}'
    url = f'http://127.0.0.1:8123/index.html?cam={cam}&pr=1&fov={vfov:.1f}'
    # sun of the reference capture (elev,azim estimated from its shadows): --sun e,a, remembered in sv/refs/<name>.sun
    sunf = f'sv/refs/{name}.sun'
    if SUN:
        open(sunf, 'w').write(SUN)
    if os.path.exists(sunf):
        url += '&sun=' + open(sunf).read().strip()
    r = subprocess.run(['node', 'shot.mjs', url, f'{name}_game.png', '600000', '1280', '800'], cwd='shot', capture_output=True, text=True, timeout=1300)
    print(r.stdout.splitlines()[0] if r.stdout else r.stderr[-400:])
if not os.path.exists(f'shot/{name}_game.png'): sys.exit(0)
a = Image.open(f'shot/{name}_game.png').convert('RGB').resize((800, 500)); b = Image.open(ref).convert('RGB').resize((800, 500))
w = Image.new('RGB', (1600, 500)); w.paste(a, (0, 0)); w.paste(b, (800, 0)); w.save(f'shot/{name}_cmp.jpg', quality=88)

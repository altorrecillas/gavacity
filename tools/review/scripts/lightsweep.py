"""Lighting sweep: render the calibration subset (tour/calib_sub.json, 81 poses; POSES=tour/calib_sub261.json for the
larger, more representative one: every 4th pose of the tour) once per configuration and
compare it with Street View (scripts/calib.py medians). usage (from tools/review):
  python3 scripts/lightsweep.py name1='&atmo=skyFill:0.7' name2='&atmo=bounce:2&aet=0.18' ...
Renders go to tour/sweep/<name>/ (kept: re-running a name re-renders it). Masks: tour/mask3 (Vulkan baseline)."""
import sys, os, subprocess, re
env0 = dict(os.environ, FORCE='1', FRAMES='20')
rows = []
for arg in sys.argv[1:]:
    name, extra = arg.split('=', 1)
    out = f'tour/sweep/{name}'
    subprocess.run(['nice', '-n', '5', 'node', 'tour.mjs', '../' + os.environ.get('POSES', 'tour/calib_sub.json'), f'../{out}'], cwd='shot',
                   env=dict(env0, EXTRA=extra), check=True, stdout=subprocess.DEVNULL)
    r = subprocess.run(['python3', 'scripts/calib.py', out, 'tour/mask3'], capture_output=True, text=True,
                       env=dict(os.environ, PYTHONPATH='../pylibs')).stdout
    def grab(lab):
        m = re.search(lab + r'.*?SV\s+([\d.\s]+?)\s+GAME\s+([\d.\s]+)', r)
        return [float(x) for x in m.group(1).split()], [float(x) for x in m.group(2).split()]
    lum, shade, sun, sky = grab('lum p10'), grab('shade chroma'), grab('sun chroma'), grab('sky mean rgb')
    err = sum(abs(a - b) for a, b in zip(*lum)) / 5
    rows.append((name, extra, lum[1], shade[1], sun[1], sky[1], err))
    if len(rows) == 1: print('SV'.ljust(10), 'lum', lum[0], 'shade', shade[0], 'sun', sun[0], 'sky', sky[0])
    print(name.ljust(10), 'lum', lum[1], 'shade', shade[1], 'sun', sun[1], 'sky', sky[1], f'|dlum| {err:.1f}', extra, flush=True)

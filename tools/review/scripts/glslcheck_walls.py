"""Validate the wall / fence shader snippets of streets.js with glslangValidator (GLSL ES 3.00 fragment)."""
import re, subprocess, sys
src = open('/media/alejandro/WDBLACK4T/GavaNite/src/world/streets.js').read()
noise = re.search(r'NOISE_GLSL = /\* glsl \*/`(.*?)`;', open('/media/alejandro/WDBLACK4T/GavaNite/src/render/glsl.js').read(), re.S).group(1)
m = re.search(r"const WALL_F = '(.*?)\\n' \+ NOISE_GLSL \+ /\* glsl \*/`(.*?)`;", src, re.S)
head = m.group(1).replace('flat varying', 'flat in').replace('varying', 'in') + '\n' + noise + m.group(2)
dec = re.search(r'function decodeWall\(\) \{\s*return /\* glsl \*/`(.*?)`;', src, re.S).group(1)
ok = True
for fn in ('makeWallMaterial', 'makeFenceMaterial'):
    i = src.index('function ' + fn)
    body = re.search(r"decodeWall\(\) \+ /\* glsl \*/`(.*?)`\)\.replace", src[i:], re.S).group(1)
    code = ('#version 300 es\nprecision highp float;\nout vec4 fragColor;\n' + head +
            '\nvoid main() {\n vec4 diffuseColor = vec4(1.0);\n' + dec + body + '\n fragColor = vec4(diffuseColor.rgb, 1.0);\n}\n')
    open('/media/alejandro/WDBLACK4T/GavaNite/tools/review/check_w.frag', 'w').write(code)
    r = subprocess.run(['glslangValidator', '/media/alejandro/WDBLACK4T/GavaNite/tools/review/check_w.frag'], capture_output=True, text=True)
    print(fn, 'OK' if r.returncode == 0 else r.stdout.strip()[:3000])
    ok &= r.returncode == 0
sys.exit(0 if ok else 1)

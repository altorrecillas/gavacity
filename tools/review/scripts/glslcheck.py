"""Validate the facade / balcony shader snippets with glslangValidator (GLSL ES 3.00 fragment shader)."""
import re, subprocess, sys
src = open('/media/alejandro/WDBLACK4T/GavaNite/src/world/buildingMaterials.js').read()
noise = re.search(r'NOISE_GLSL = /\* glsl \*/`(.*?)`;', open('/media/alejandro/WDBLACK4T/GavaNite/src/render/glsl.js').read(), re.S).group(1)
def block(name):
    return re.search(name + r' = /\* glsl \*/`(.*?)`;', src, re.S).group(1).replace('${NOISE_GLSL}', noise)
pars = block('FACADE_PARS_F').replace('flat varying', 'flat in').replace('varying', 'in')
ok = True
for body in ('FACADE_MAP_F', 'BALC_MAP_F'):
    code = '#version 300 es\nprecision highp float;\nprecision highp int;\nuniform vec3 cameraPosition;\nout vec4 fragColor;\n' + pars + \
           '\nvoid main() {\n vec4 diffuseColor = vec4(1.0);\n' + block(body) + '\n fragColor = vec4(diffuseColor.rgb * facadeRough + facadeEmis + facadeMetal, 1.0);\n}\n'
    open('/media/alejandro/WDBLACK4T/GavaNite/tools/review/check.frag', 'w').write(code)
    r = subprocess.run(['glslangValidator', '/media/alejandro/WDBLACK4T/GavaNite/tools/review/check.frag'], capture_output=True, text=True)
    out = r.stdout.strip()
    print(body, 'OK' if r.returncode == 0 else out[:3000])
    ok &= r.returncode == 0
sys.exit(0 if ok else 1)

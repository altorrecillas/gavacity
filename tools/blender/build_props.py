"""Generic street furniture for Gavà, built procedurally in Blender.

  blender -b -P tools/blender/build_props.py -- <out.glb>

Objects  prop_<name>_lod<k>  (k = 0, 1). Frame: +X forward (the side facing the street / the front),
+Y left, +Z up, origin on the ground at the footprint centre (wall lamp: origin on the wall at 0 m).
Material slots (mapped to per-vertex PBR in src/world/props.js):
  galv (galvanised steel), darkmetal, paintgrey, plastic (container body), lid (tinted per instance),
  wood, lens, concrete, black, white
"""
import sys, math
import bpy, bmesh
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = argv[0] if argv else '/tmp/props.glb'


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mat(name):
    return bpy.data.materials.get(name) or bpy.data.materials.new(name)


def obj_from_bm(bm, name, mname):
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    me.materials.append(mat(mname))
    return ob


def box(name, mname, c, size, bevel=0.0, segs=1, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=segs, affect='EDGES', profile=0.5)
    if rot is not None:
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=rot)
    bmesh.ops.translate(bm, vec=c, verts=bm.verts)
    return obj_from_bm(bm, name, mname)


def tube(name, mname, p0, p1, r0, r1, segs, cap=True):
    """Tapered cylinder from p0 to p1."""
    p0, p1 = Vector(p0), Vector(p1)
    ax = (p1 - p0)
    L = ax.length
    bm = bmesh.new()
    ring0, ring1 = [], []
    for k in range(segs):
        t = 2 * math.pi * k / segs
        ring0.append(bm.verts.new((math.cos(t) * r0, math.sin(t) * r0, 0)))
        ring1.append(bm.verts.new((math.cos(t) * r1, math.sin(t) * r1, L)))
    for k in range(segs):
        bm.faces.new((ring0[k], ring0[(k + 1) % segs], ring1[(k + 1) % segs], ring1[k]))
    if cap:
        bm.faces.new(list(reversed(ring0)))
        bm.faces.new(ring1)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    q = Vector((0, 0, 1)).rotation_difference(ax.normalized())
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=q.to_matrix())
    bmesh.ops.translate(bm, vec=p0, verts=bm.verts)
    ob = obj_from_bm(bm, name, mname)
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def arc_tube(name, mname, pts, r, segs):
    """Polyline tube through pts (bent arm)."""
    obs = []
    for a, b in zip(pts, pts[1:]):
        obs.append(tube(name, mname, a, b, r, r, segs))
    return obs


def join(parts, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name; ob.data.name = name
    return ob


# ---------------------------------------------------------------------------------------------
def lamp_pole(lod):
    """Galvanised street-light column (10 m) with a single arm and a flat LED head, Gavà avenues."""
    s = [16, 8][lod]
    P = [tube('pole', 'galv', (0, 0, 0), (0, 0, 10.0), 0.085, 0.05, s)]
    P.append(tube('base', 'galv', (0, 0, 0), (0, 0, 0.6), 0.11, 0.1, s))
    # arm: short rise, then out over the road (+X), slightly tilted up
    P += arc_tube('arm', 'galv', [(0, 0, 9.7), (0.35, 0, 10.05), (1.45, 0, 10.15)], 0.035, [10, 6][lod])
    P.append(box('head', 'darkmetal', (1.75, 0, 10.12), (0.68, 0.30, 0.10), bevel=0.03 if lod == 0 else 0, segs=2))
    P.append(box('lens', 'lens', (1.75, 0, 10.065), (0.56, 0.22, 0.01)))
    if lod == 0:
        P.append(box('door', 'galv', (0.09, 0, 1.0), (0.01, 0.07, 0.25)))
    return P


def lamp_rambla(lod):
    """Rambla column: thick grey 6 m column with a top LED disc."""
    s = [16, 8][lod]
    P = [tube('pole', 'paintgrey', (0, 0, 0), (0, 0, 6.0), 0.12, 0.10, s)]
    P.append(tube('top', 'darkmetal', (0, 0, 6.0), (0, 0, 6.18), 0.32, 0.30, s))
    P.append(tube('lens', 'lens', (0, 0, 5.995), (0, 0, 6.0), 0.27, 0.27, s))
    return P


def lamp_wall(lod):
    """Wall-mounted arm (brazo mural) for narrow old-town streets; origin on the wall face at ground level,
    mounted at 6 m, reaching out 0.95 m over the street (+X)."""
    s = [10, 6][lod]
    P = [box('plate', 'darkmetal', (0.02, 0, 6.0), (0.04, 0.16, 0.30))]
    P += arc_tube('arm', 'darkmetal', [(0.03, 0, 6.08), (0.45, 0, 6.18), (0.85, 0, 6.15)], 0.025, s)
    P += arc_tube('stay', 'darkmetal', [(0.03, 0, 5.88), (0.45, 0, 6.17)], 0.012, 6)
    P.append(box('head', 'darkmetal', (1.0, 0, 6.12), (0.48, 0.24, 0.10), bevel=0.025 if lod == 0 else 0, segs=2))
    P.append(box('lens', 'lens', (1.0, 0, 6.065), (0.40, 0.18, 0.01)))
    return P


def rrect(cx, cy, hx, hy, r, n):
    """Rounded rectangle outline (CCW), half sizes hx, hy, corner radius r, n segments per corner."""
    pts = []
    for k, (sx, sy, a0) in enumerate(((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270))):
        ox, oy = cx + sx * (hx - r), cy + sy * (hy - r)
        for q in range(n + 1):
            t = math.radians(a0 + 90 * q / n)
            pts.append((ox + r * math.cos(t), oy + r * math.sin(t)))
    return pts


def loft(name, mname, rings, cap_bottom=True, cap_top=True):
    """Skin through rings [(z, [(x, y)...])], all with the same vertex count."""
    bm = bmesh.new()
    vr = [[bm.verts.new((x, y, z)) for x, y in pts] for z, pts in rings]
    n = len(vr[0])
    for a_, b_ in zip(vr[:-1], vr[1:]):
        for k in range(n):
            bm.faces.new((a_[k], a_[(k + 1) % n], b_[(k + 1) % n], b_[k]))
    if cap_bottom:
        bm.faces.new(list(reversed(vr[0])))
    if cap_top:
        bm.faces.new(vr[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from_bm(bm, name, mname)


def container(lod):
    """Side-loading 3.2 m3 container as in Gavà (AMB): a dark grey body that widens upwards, with rounded
    corners, a domed lid in the colour of its fraction overhanging it, a pedal and a recessed front panel.
    Front (+X: pedal, opening) faces the pavement, the plain back the traffic (Street View; the map build turns
    each unit so); Y runs along the curb."""
    n = 3 if lod == 0 else 1
    W0, D0, W1, D1, zb, zt = 1.70, 1.16, 1.80, 1.32, 0.09, 1.50
    P = [loft('body', 'plastic', [(zb, rrect(0, 0, D0 / 2, W0 / 2, 0.12, n)),
                                    (zt, rrect(0, 0, D1 / 2, W1 / 2, 0.14, n))])]
    # lid: a skirt band 9 cm deep overhanging the body by 3 cm, then a low dome to 1.68 m
    LW, LD = W1 / 2 + 0.03, D1 / 2 + 0.03
    rings = [(zt - 0.06, rrect(0, 0, LD, LW, 0.16, n)), (zt + 0.03, rrect(0, 0, LD, LW, 0.16, n))]
    dome = ((0.09, 0.97), (0.14, 0.88), (0.17, 0.70), (0.18, 0.45)) if lod == 0 else ((0.13, 0.90), (0.18, 0.5))
    for dz, f in dome:
        rings.append((zt + 0.03 + dz, rrect(0, 0, LD * (0.55 + 0.45 * f), LW * (0.75 + 0.25 * f), 0.16 * f + 0.02, n)))
    P.append(loft('lid', 'lid', rings))
    # wheels / skids under the body, barely visible
    for y in (-W0 / 2 + 0.2, W0 / 2 - 0.2):
        P.append(box('skid', 'black', (0, y, 0.05), (D0 - 0.2, 0.12, 0.10)))
    if lod == 0:
        # foot pedal that opens the lid, a recessed panel on the front, the lifting pin on the side
        P.append(box('pedal', 'black', (D0 / 2 + 0.08, 0, 0.24), (0.16, 0.36, 0.05)))
        P.append(box('pedalarm', 'black', (D0 / 2 + 0.01, 0, 0.36), (0.04, 0.08, 0.26)))
        P.append(box('panel', 'paintgrey', (D0 / 2 + 0.035, 0, 0.92), (0.02, W0 * 0.78, 0.62), bevel=0.02))
        P.append(box('rib', 'plastic', (D1 / 2 + 0.005, 0, zt - 0.14), (0.03, W1 * 0.9, 0.05)))
        P.append(box('pin', 'darkmetal', (0, -W1 / 2 - 0.04, zt - 0.25), (0.5, 0.08, 0.10)))
        P.append(box('reflector', 'white', (D0 / 2 + 0.045, -W0 * 0.3, 1.18), (0.01, 0.22, 0.06)))
    return P


def bench(lod):
    """Barcelona 'banc romàntic': curved wooden slats on cast-iron legs. Front (+X) = where you sit facing."""
    P = []
    L = 1.9
    for y in (-0.75, 0.75):
        P.append(box('leg', 'darkmetal', (0, y, 0.22), (0.55, 0.06, 0.44)))
        P.append(box('back', 'darkmetal', (-0.30, y, 0.62), (0.06, 0.06, 0.55), rot=Matrix.Rotation(-0.25, 3, 'Y')))
    n = 5 if lod == 0 else 2
    for k in range(n):
        x = 0.22 - k * (0.46 / max(n - 1, 1))
        P.append(box('seat', 'wood', (x, 0, 0.45), (0.46 / n * 0.8, L, 0.035)))
    nb = 3 if lod == 0 else 1
    for k in range(nb):
        z = 0.62 + k * 0.13
        P.append(box('backslat', 'wood', (-0.30 - (z - 0.62) * 0.25, 0, z), (0.035, L, 0.09 if lod == 0 else 0.35), rot=Matrix.Rotation(-0.25, 3, 'Y')))
    return P


def bollard(lod):
    s = [12, 6][lod]
    P = [tube('b', 'darkmetal', (0, 0, 0), (0, 0, 0.85), 0.07, 0.06, s)]
    P.append(tube('cap', 'darkmetal', (0, 0, 0.85), (0, 0, 0.92), 0.075, 0.03, s))
    if lod == 0:
        P.append(tube('ring', 'white', (0, 0, 0.70), (0, 0, 0.76), 0.071, 0.071, s, cap=False))
    return P


def bin_(lod):
    """Waste basket on a post."""
    s = [12, 6][lod]
    P = [tube('post', 'darkmetal', (0, 0, 0), (0, 0, 1.0), 0.03, 0.03, 6)]
    P.append(tube('basket', 'paintgrey', (0.2, 0, 0.55), (0.2, 0, 1.05), 0.17, 0.19, s))
    return P


PROPS = {'lamp_pole': lamp_pole, 'lamp_rambla': lamp_rambla, 'lamp_wall': lamp_wall,
         'container': container, 'bench': bench, 'bollard': bollard, 'bin': bin_}

clear()
row = 0
for name, fn in PROPS.items():
    for lod in range(2):
        parts = fn(lod)
        ob = join(parts, f'prop_{name}_lod{lod}')
        ob.location = (lod * 5.0, row * 5.0, 0)
        print(name, lod, len(ob.data.polygons), 'faces')
    row += 1
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True, export_apply=True,
                          export_yup=True, export_normals=True, export_texcoords=False, export_materials='EXPORT')
print('written', OUT)

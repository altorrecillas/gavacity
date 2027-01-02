"""Generic (unbranded) parked-car models for Gavà streets, built procedurally in Blender.

  blender -b -P tools/blender/build_cars.py -- <out.glb>

The game loads it compressed:  node ../gavacircuit/tools/modelos/comprime.mjs <out.glb> assets/models/cars.min.glb

Five body types, three LODs each. Objects are named  car_<type>_lod<k>  and carry these material
slots, which the game replaces with its own values (src/world/carMaterials.js):
  paint, glass, trim (black plastic), chrome, tyre, rim, headlight, taillight, plate, plateblue, platetext
Car frame: +X forward, +Y left, +Z up, origin on the ground at the centre of the wheelbase.
(glTF export converts to Y-up: forward stays +X, left becomes -Z.)

The body is lofted directly at the density each LOD needs (no subdivision), with a crisp shoulder
line, tumblehome greenhouse and ends rounded in plan and elevation. Glass, frames, lamps, grille,
plates and panel gaps are separate thin shells laid onto the body by ray casting, so their outlines
are clean whatever the body tessellation.
"""
import sys, math
import bpy, bmesh
from mathutils import Vector, Euler
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = argv[0] if argv else '/tmp/cars.glb'

# L, W, H, wheelbase, wheel radius, front overhang share, ground clearance, greenhouse top width (x half width)
# profile: (x fraction 0=rear .. 1=front, top z, belt z, glass 0/1)
# Modern (2015-2025) proportions, as parked in Gavà: high beltline and short glasshouse, high flat bonnet ending
# in a blunt nose, windscreen raked ~60 deg from vertical, wheels filling their arches.
TYPES = {
    'city': dict(L=3.70, W=1.70, H=1.50, wb=2.42, r=0.300, ov=0.53, zb=0.15, tum=0.76, prof=[
        (0.00, 1.24, 0.97, 1), (0.05, 1.43, 1.00, 1), (0.14, 1.49, 1.01, 1), (0.45, 1.50, 1.01, 1), (0.56, 1.44, 1.01, 1),
        (0.72, 1.04, 0.99, 0), (0.85, 0.97, 0.95, 0), (0.955, 0.89, 0.86, 0), (1.00, 0.66, 0.62, 0)]),
    'hatch': dict(L=4.28, W=1.79, H=1.46, wb=2.63, r=0.318, ov=0.54, zb=0.14, tum=0.75, prof=[
        (0.00, 1.20, 0.96, 1), (0.05, 1.39, 0.99, 1), (0.14, 1.45, 1.00, 1), (0.42, 1.465, 1.00, 1), (0.53, 1.42, 1.00, 1),
        (0.70, 1.02, 0.99, 0), (0.84, 0.96, 0.95, 0), (0.955, 0.88, 0.85, 0), (1.00, 0.66, 0.62, 0)]),
    'sedan': dict(L=4.65, W=1.81, H=1.45, wb=2.72, r=0.325, ov=0.53, zb=0.14, tum=0.74, prof=[
        (0.00, 0.96, 0.90, 0), (0.03, 1.05, 1.00, 0), (0.15, 1.09, 1.02, 0), (0.34, 1.42, 1.02, 1), (0.47, 1.455, 1.02, 1),
        (0.58, 1.42, 1.02, 1), (0.72, 1.03, 1.00, 0), (0.85, 0.97, 0.96, 0), (0.955, 0.88, 0.86, 0), (1.00, 0.66, 0.62, 0)]),
    'suv': dict(L=4.42, W=1.84, H=1.64, wb=2.65, r=0.355, ov=0.52, zb=0.19, tum=0.78, prof=[
        (0.00, 1.38, 1.08, 1), (0.04, 1.56, 1.11, 1), (0.12, 1.62, 1.12, 1), (0.45, 1.64, 1.12, 1), (0.56, 1.59, 1.12, 1),
        (0.71, 1.16, 1.11, 0), (0.85, 1.09, 1.07, 0), (0.955, 1.00, 0.97, 0), (1.00, 0.78, 0.74, 0)]),
    'van': dict(L=4.40, W=1.85, H=1.84, wb=2.78, r=0.330, ov=0.55, zb=0.17, tum=0.86, prof=[
        (0.00, 1.74, 1.06, 1), (0.03, 1.82, 1.08, 1), (0.40, 1.84, 1.10, 1), (0.66, 1.81, 1.10, 1),
        (0.77, 1.22, 1.07, 0), (0.88, 1.10, 1.04, 0), (0.965, 0.96, 0.92, 0), (1.00, 0.74, 0.70, 0)]),
}
MATS = ['paint', 'glass', 'trim', 'chrome', 'tyre', 'rim', 'headlight', 'taillight', 'plate', 'plateblue', 'platetext']
# ring points kept per LOD (of the 16-point half cross-section)
RING = [list(range(16)), [0, 2, 3, 5, 7, 8, 9, 11, 12, 14, 15], [0, 3, 5, 7, 9, 11, 13, 15]]
NST = [34, 16, 8]
ENDS = [[0.0, 0.015, 0.05, 0.10, 0.17, 0.26], [0.0, 0.05, 0.15], [0.0, 0.12]]
RN = 0.17          # end rounding radius (m)


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mat(name):
    return bpy.data.materials.get(name) or bpy.data.materials.new(name)


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def smooth(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


def interp(prof, f, k):
    f = min(max(f, 0.0), 1.0)
    for a, b in zip(prof, prof[1:]):
        if a[0] <= f <= b[0]:
            t = (f - a[0]) / max(b[0] - a[0], 1e-6)
            return a[k] + (b[k] - a[k]) * (smooth(t) if k in (1, 3) else t)
    return prof[-1][k]


class Car:
    def __init__(self, T):
        self.T = T
        self.L, self.W, self.wb, self.r = T['L'], T['W'], T['wb'], T['r']
        self.hw = self.W / 2
        self.xr = -self.wb / 2 - (self.L - self.wb) * (1 - T['ov'])
        self.xf = self.xr + self.L

    def f(self, x):
        return (x - self.xr) / self.L

    def top(self, x):
        return interp(self.T['prof'], self.f(x), 1)

    def belt(self, x):
        return interp(self.T['prof'], self.f(x), 2)

    def g(self, x):
        return interp(self.T['prof'], self.f(x), 3)

    def zb(self, x):
        d = min(x - self.xr, self.xf - x)
        return self.T['zb'] + 0.10 * (1 - smooth(d / 0.45))

    def ring(self, x):
        """Half cross-section (y >= 0) at station x: 16 points (y, z)."""
        hw, top, belt, g, zb = self.hw, self.top(x), self.belt(x), self.g(x), self.zb(x)
        hb = hw * 0.95
        low = [(0.0, zb), (0.55 * hb, zb), (0.90 * hb, zb + 0.005), (hb, zb + 0.05),
               (hw * 0.995, zb + 0.30 * (belt - zb)), (hw, zb + 0.62 * (belt - zb)), (hw * 0.99, belt - 0.05), (hw * 0.975, belt)]
        gwb, gwt = hw * 0.90, hw * self.T['tum']
        gm = 0.5 * (belt + 0.05 + top - 0.075)
        G = [(hw * 0.955, belt + 0.02), (gwb, belt + 0.05), (0.5 * (gwb + gwt) + 0.012, gm), (gwt, top - 0.075),
             (gwt - 0.035, top - 0.03), (gwt * 0.70, top - 0.003), (gwt * 0.35, top + 0.008), (0.0, top + 0.01)]
        H = [(hw * 0.955, belt + 0.01), (hw * 0.92, belt + 0.45 * (top - belt)), (hw * 0.86, belt + 0.8 * (top - belt)), (hw * 0.78, top - 0.004),
             (hw * 0.62, top), (hw * 0.42, top + 0.006), (hw * 0.2, top + 0.01), (0.0, top + 0.012)]
        up = [(h[0] + (gg[0] - h[0]) * g, h[1] + (gg[1] - h[1]) * g) for h, gg in zip(H, G)]
        return low + up

    def stations(self, lod):
        xs = [self.xr + self.L * k / NST[lod] for k in range(NST[lod] + 1)]
        for d in ENDS[lod]:
            xs += [self.xr + d, self.xf - d]
        if lod < 2:
            xs += [self.xr + p[0] * self.L for p in self.T['prof']]
        xs = sorted(xs)
        out = []
        for x in xs:
            if not out or x - out[-1] > 0.008:
                out.append(x)
        return out

    def body(self, lod):
        idx = RING[lod]
        bm = bmesh.new()
        rings = []
        for x in self.stations(lod):
            pts = [self.ring(x)[k] for k in idx]
            d = min(x - self.xr, self.xf - x)
            end = 1 if x > (self.xr + self.xf) / 2 else -1
            inset = RN - math.sqrt(max(0.0, RN * RN - (RN - d) ** 2)) if d < RN else 0.0
            zc = 0.5 * (pts[0][1] + pts[-1][1]); hz = 0.5 * (pts[-1][1] - pts[0][1])
            bow = (0.10 if end > 0 else 0.07) * max(0.0, 1 - d / 0.6)
            ring = []
            fl = max(max(0.0, 1 - abs(x - wx) / (self.r + 0.32)) for wx in (-self.wb / 2, self.wb / 2))
            fl = 0.022 * fl * fl * (3 - 2 * fl)                     # fender flare (fraction of half width)
            for y, z in pts:
                y2 = y * (1 - inset / self.hw) * (1 + fl * (1 - smooth((z - (self.belt(x) - 0.16)) / 0.12)))
                z2 = zc + (z - zc) * (1 - 0.7 * inset / max(hz, 0.1))
                x2 = x - end * bow * (y / self.hw) ** 2
                ring.append(bm.verts.new((x2, y2, z2)))
            rings.append((x, ring))
        for (xa, a), (xb, b) in zip(rings, rings[1:]):
            for k in range(len(a) - 1):
                bm.faces.new((a[k], b[k], b[k + 1], a[k + 1]))
        for (x, ring), sgn in ((rings[0], -1), (rings[-1], 1)):
            zc = 0.5 * (ring[0].co.z + ring[-1].co.z)
            c = bm.verts.new((x, 0.0, zc))
            for k in range(len(ring) - 1):
                bm.faces.new((c, ring[k + 1], ring[k]) if sgn > 0 else (c, ring[k], ring[k + 1]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        me = bpy.data.meshes.new('body'); bm.to_mesh(me); bm.free()
        ob = link(bpy.data.objects.new('body', me))
        mir = ob.modifiers.new('mir', 'MIRROR'); mir.use_axis[0] = False; mir.use_axis[1] = True; mir.use_clip = True; mir.use_mirror_merge = True
        apply_all(ob)
        return ob


def apply_all(ob):
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    for m in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    ob.select_set(False)


def set_materials(ob, default):
    ob.data.materials.clear()
    for n in MATS:
        ob.data.materials.append(mat(n))
    for p in ob.data.polygons:
        p.material_index = MATS.index(default)


def sharpen(ob, angle_deg):
    """Smooth shading with hard edges above angle (kept by the glTF exporter as split normals)."""
    bm = bmesh.new(); bm.from_mesh(ob.data)
    lim = math.cos(math.radians(angle_deg))
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        lf = e.link_faces
        e.smooth = not (len(lf) == 2 and lf[0].normal.dot(lf[1].normal) < lim)
    bm.to_mesh(ob.data); bm.free()


def bvh_of(ob):
    me = ob.data
    return BVHTree.FromPolygons([v.co.copy() for v in me.vertices], [tuple(p.vertices) for p in me.polygons])


def patch(bvh, name, mname, rays, off, jump=0.25):
    """Quad grid laid on the body: rays[i][j] = (origin, direction) or None."""
    bm = bmesh.new()
    V = [[None] * len(row) for row in rays]
    N = [[None] * len(row) for row in rays]
    for i, row in enumerate(rays):
        for j, rd in enumerate(row):
            if rd is None:
                continue
            o, d = rd
            loc, nrm, _, _ = bvh.ray_cast(Vector(o), Vector(d).normalized(), 12.0)
            if loc is None:
                continue
            if nrm.dot(Vector(d)) > 0:
                nrm = -nrm
            V[i][j] = bm.verts.new(loc + nrm * off)
            N[i][j] = nrm
    for i in range(len(rays) - 1):
        for j in range(min(len(rays[i]), len(rays[i + 1])) - 1):
            q = [V[i][j], V[i][j + 1], V[i + 1][j + 1], V[i + 1][j]]
            if any(v is None for v in q):
                continue
            if max((q[k].co - q[(k + 1) % 4].co).length for k in range(4)) > jump:
                continue
            nq = (q[1].co - q[0].co).cross(q[3].co - q[0].co) + (q[3].co - q[2].co).cross(q[1].co - q[2].co)
            na = N[i][j] + N[i][j + 1] + N[i + 1][j + 1] + N[i + 1][j]
            if nq.dot(na) < 0:
                q.reverse()
            try:
                bm.faces.new(q)
            except ValueError:
                pass
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    if not bm.faces:
        bm.free(); return None
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = link(bpy.data.objects.new(name, me))
    me.materials.append(mat(mname))
    for p in me.polygons:
        p.use_smooth = True
    return ob


def lin(a, b, n):
    return [a + (b - a) * k / n for k in range(n + 1)]


def box(name, mname, c, size, bevel=0.0, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=2, affect='EDGES', profile=0.5)
    if rot is not None:
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Euler(rot).to_matrix())
    bmesh.ops.translate(bm, vec=c, verts=bm.verts)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = link(bpy.data.objects.new(name, me))
    me.materials.append(mat(mname))
    return ob


def annulus(name, mname, x, y, z, r0, r1, segs, side):
    """Flat ring in the XZ plane at y, facing +Y*side."""
    bm = bmesh.new()
    a = [bm.verts.new((x + math.cos(t) * r0, y, z + math.sin(t) * r0)) for t in (2 * math.pi * k / segs for k in range(segs))]
    b = [bm.verts.new((x + math.cos(t) * r1, y, z + math.sin(t) * r1)) for t in (2 * math.pi * k / segs for k in range(segs))]
    for k in range(segs):
        q = (a[k], a[(k + 1) % segs], b[(k + 1) % segs], b[k])
        bm.faces.new(q if side < 0 else tuple(reversed(q)))
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = link(bpy.data.objects.new(name, me)); me.materials.append(mat(mname))
    return ob


def wheel(name, x, y, r, w, segs, lod):
    objs = []
    side = 1 if y > 0 else -1
    # tyre: solid of revolution with an open centre so the rim shows
    h = w / 2
    if lod == 0:
        prof = [(0.71, h - 0.03), (0.82, h - 0.006), (0.94, h), (None, h - 0.02), (1.0, h - 0.06),
                (1.0, -(h - 0.06)), (None, -(h - 0.02)), (0.94, -h), (0.82, -(h - 0.006)), (0.71, -(h - 0.03))]
    elif lod == 1:
        prof = [(0.71, h - 0.02), (0.93, h), (1.0, h - 0.05), (1.0, -(h - 0.05)), (0.93, -h), (0.71, -(h - 0.02))]
    else:
        prof = [(0.71, h), (1.0, h - 0.03), (1.0, -(h - 0.03)), (0.71, -h)]
    prof = [((r - 0.02) if a is None else a * r, b) for a, b in prof]
    bm = bmesh.new()
    rings = []
    for k in range(segs):
        t = 2 * math.pi * k / segs
        rings.append([bm.verts.new((x + math.cos(t) * rad, y + b, r + math.sin(t) * rad)) for rad, b in prof])
    for k in range(segs):
        a, c = rings[k], rings[(k + 1) % segs]
        for i in range(len(prof)):
            j = (i + 1) % len(prof)
            bm.faces.new((a[i], a[j], c[j], c[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name + '_tyre'); bm.to_mesh(me); bm.free()
    t = link(bpy.data.objects.new(name + '_tyre', me)); me.materials.append(mat('tyre'))
    for p in me.polygons:
        p.use_smooth = True
    objs.append(t)
    face = y + side * (w / 2 - 0.012)
    if lod == 0:
        # dark recess, outer lip, five spokes and a hub
        bpy.ops.mesh.primitive_cylinder_add(vertices=segs, radius=r * 0.72, depth=0.01, location=(x, face - side * 0.04, r), rotation=(math.pi / 2, 0, 0))
        d = bpy.context.active_object; d.data.materials.append(mat('trim')); objs.append(d)
        objs.append(annulus(name + '_lip', 'rim', x, face - side * 0.006, r, r * 0.63, r * 0.72, segs, side))
        for k in range(5):          # five double spokes
            for da in (-0.13, 0.13):
                a = k / 5 * math.pi * 2 + 0.3 + da
                c = (x + math.cos(a) * r * 0.37, face - side * 0.008, r + math.sin(a) * r * 0.37)
                objs.append(box(name + f'_sp{k}{da:+.2f}', 'rim', c, (r * 0.54, 0.02, r * 0.075), rot=(0, -a, 0)))
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=r * 0.12, depth=0.03, location=(x, face, r), rotation=(math.pi / 2, 0, 0))
        h = bpy.context.active_object; h.data.materials.append(mat('chrome')); objs.append(h)
    else:
        bpy.ops.mesh.primitive_cylinder_add(vertices=segs, radius=r * 0.72, depth=0.012, location=(x, face - side * 0.01, r), rotation=(math.pi / 2, 0, 0))
        d = bpy.context.active_object; d.data.materials.append(mat('rim')); objs.append(d)
    for o in objs:
        apply_all(o)
    return objs


def build(tname, T, lod):
    C = Car(T)
    hw, r, wb = C.hw, C.r, C.wb
    ob = C.body(lod)
    # wheel arches: cut, then line them with an open dark tube so the inside never shows
    liners = []
    for wx in (-wb / 2, wb / 2):
        bpy.ops.mesh.primitive_cylinder_add(vertices=32 if lod == 0 else 16, radius=r + 0.042, depth=C.W + 0.4, location=(wx, 0, r + 0.01), rotation=(math.pi / 2, 0, 0))
        cut = bpy.context.active_object
        bo = ob.modifiers.new('arch', 'BOOLEAN'); bo.operation = 'DIFFERENCE'; bo.object = cut; bo.solver = 'EXACT'
        apply_all(ob)
        bpy.data.objects.remove(cut, do_unlink=True)
        bpy.ops.mesh.primitive_cylinder_add(vertices=24 if lod == 0 else 12, radius=r + 0.038, depth=C.W - 0.06,
                                            end_fill_type='NOTHING', location=(wx, 0, r + 0.01), rotation=(math.pi / 2, 0, 0))
        ln = bpy.context.active_object; ln.name = 'liner'
        bmx = bmesh.new(); bmx.from_mesh(ln.data); bmesh.ops.reverse_faces(bmx, faces=bmx.faces); bmx.to_mesh(ln.data); bmx.free()
        ln.data.materials.append(mat('trim'))
        liners.append(ln)
    set_materials(ob, 'paint')
    for p in ob.data.polygons:
        c = p.center
        if p.normal.z < -0.5 or (abs(p.normal.y) < 0.5 and any(abs(math.hypot(c.x - wx, c.z - r - 0.01) - (r + 0.042)) < 0.02 for wx in (-wb / 2, wb / 2))):
            p.material_index = MATS.index('trim')
    sharpen(ob, 38)
    bvh = bvh_of(ob)
    parts = [ob] + liners
    q = [1.6, 0.7, 0.35][lod]          # patch density
    ko = [1.0, 2.0, 3.5][lod]          # patch offset scale

    def n(k):
        return max(1, int(round(k * q)))

    def add(o):
        if o is not None:
            parts.append(o)

    def P(name, mname, rows, off, jump=0.25):
        return patch(bvh, name, mname, rows, off * ko, jump)

    # ---- glass -------------------------------------------------------------------------
    # side windows: where the greenhouse is taller than 14 cm
    xs = [C.xr + C.L * k / 400 for k in range(401)]
    gl = [x for x in xs if C.top(x) - C.belt(x) > 0.24 and C.g(x) > 0.02]
    if gl:
        xg0, xg1 = max(gl[0] + 0.05, C.xr + 0.30), gl[-1] - 0.02      # D pillar: side glass stops short of the tail
        xb = xg0 + 0.56 * (xg1 - xg0)
        for s in (1, -1):
            for mname, grow, off in (('trim', 0.025, 0.003), ('glass', 0.0, 0.006)):
                cols = lin(xg0 - grow, xg1 + grow, n(14))
                rows = []
                for t in lin(0, 1, n(5)):
                    row = []
                    for x in cols:
                        zlo, zhi = C.belt(x) + 0.06 - grow, C.top(x) - 0.08 + grow
                        if zhi - zlo < 0.01:
                            zhi = zlo + 0.01
                        row.append(((x, s * 3.0, zlo + t * (zhi - zlo)), (0, -s, 0)))
                    rows.append(row)
                add(P(f'side_{mname}', mname, rows, off))
            # B pillar (black) over the glass
            rows = [[((x, s * 3.0, C.belt(xb) + 0.03 + t * (C.top(xb) - C.belt(xb) - 0.07)), (0, -s, 0)) for x in (xb - 0.045, xb + 0.045)] for t in lin(0, 1, n(4))]
            add(P('bpillar', 'trim', rows, 0.009))
    # windshield and rear window: horizontal rays through (y, z)
    prof = T['prof']
    lastg = max(i for i, p in enumerate(prof) if p[3] == 1)
    firstg = min(i for i, p in enumerate(prof) if p[3] == 1)
    for which in ('front', 'rear'):
        if which == 'front':
            zlo, zhi, dirx, ox = prof[lastg + 1][1] + 0.05, prof[lastg][1] - 0.05, -1.0, C.xf + 2
        elif firstg == 0:          # upright tailgate: glass from just above the belt to the roof edge
            zlo, zhi, dirx, ox = prof[0][2] + 0.07, max(prof[0][1], prof[1][1]) - 0.07, 1.0, C.xr - 2   # raked tailgate glass up to the roof edge
        else:
            zlo, zhi, dirx, ox = max(prof[firstg - 1][1], prof[firstg - 1][2]) + 0.05, prof[firstg][1] - 0.05, 1.0, C.xr - 2
        for mname, grow, off in (('trim', 0.025, 0.003), ('glass', 0.0, 0.006)):
            rows = []
            for z in lin(zlo - grow, zhi + grow, n(6)):
                loc, _, _, _ = bvh.ray_cast(Vector((ox, 0, z)), Vector((dirx, 0, 0)), 12.0)
                if loc is None:
                    continue
                side, _, _, _ = bvh.ray_cast(Vector((loc.x + dirx * 0.06, 3.0, z)), Vector((0, -1, 0)), 12.0)
                yw = (side.y if side is not None else hw * 0.8) - 0.075 + grow
                rows.append([((ox, y, z), (dirx, 0, 0)) for y in lin(-yw, yw, n(10))])
            add(P(f'{which}_{mname}', mname, rows, off, jump=0.4))

    # ---- lamps, grille, plates ---------------------------------------------------------
    bf = interp(prof, 0.955, 2)
    br = interp(prof, 0.02, 2)
    tall_rear = tname in ('suv', 'van')
    for s in (1, -1):
        # headlight: wedge, taller at the outside
        rows = []
        for t in lin(0, 1, n(3)):
            row = []
            for u in lin(0, 1, n(6)):
                y = hw * (0.46 + 0.52 * u)
                z0, z1 = bf - 0.085 - 0.015 * u, bf - 0.015 + 0.012 * u
                row.append(((C.xf + 2, s * y, z0 + t * (z1 - z0)), (-1, 0, 0)))
            rows.append(row)
        add(P('headlight', 'headlight', rows, 0.006))
        # taillight
        rows = []
        if tall_rear:
            y0, y1, z0, z1 = 0.70, 0.985, br - 0.14, br + 0.22
        else:
            y0, y1, z0, z1 = 0.50, 0.985, br - 0.17, br - 0.02
        for t in lin(0, 1, n(4)):
            rows.append([((C.xr - 2, s * hw * u, z0 + t * (z1 - z0)), (1, 0, 0)) for u in lin(y0, y1, n(6))])
        add(P('taillight', 'taillight', rows, 0.006))
    # grille and lower intake (front), diffuser strip (rear)
    zpf = max(r * 1.05, C.zb(C.xf) + 0.17)          # front plate centre
    # slim upper grille between the headlights, wide lower intake behind the plate
    for (y1, z0, z1, ox, dx, nm) in ((0.34, bf - 0.10, bf - 0.035, C.xf + 2, -1, 'grille'), (0.58, zpf - 0.09, zpf + 0.10, C.xf + 2, -1, 'intake'),
                                     (0.70, C.zb(C.xf) + 0.03, C.zb(C.xf) + 0.09, C.xf + 2, -1, 'lowstrip'),
                                     (0.86, C.zb(C.xr) + 0.01, C.zb(C.xr) + 0.10, C.xr - 2, 1, 'diffuser')):
        if z1 - z0 < 0.04:
            continue
        rows = [[((ox, y, z), (dx, 0, 0)) for y in lin(-hw * y1, hw * y1, n(8))] for z in lin(z0, z1, n(3))]
        add(P(nm, 'trim', rows, 0.005))
    if lod < 2:
        for (zc, ox, dx, blue_y) in ((zpf, C.xf + 2, -1, -1), (br - 0.30, C.xr - 2, 1, 1)):
            # plates are flat, standing just proud of the most protruding body point behind them
            hx = []
            for y in (-0.26, 0.0, 0.26):
                for z in (zc - 0.055, zc + 0.055):
                    loc, _, _, _ = bvh.ray_cast(Vector((ox, y, z)), Vector((dx, 0, 0)), 12.0)
                    if loc is not None:
                        hx.append(loc.x)
            if not hx:
                continue
            xp = (max(hx) if dx < 0 else min(hx)) - dx * 0.008
            for (mname, y0, y1, z0, z1, dd) in (('plate', -0.26, 0.26, -0.055, 0.055, 0.0), ('plateblue', 0.215, 0.255, -0.05, 0.05, 0.002),
                                                ('platetext', -0.19, 0.20, -0.03, 0.03, 0.002)):
                if mname != 'plate' and lod > 0:
                    continue
                ya, yb = (y0, y1) if mname != 'plateblue' else (blue_y * y0, blue_y * y1)
                ya, yb = min(ya, yb), max(ya, yb)
                xq = xp - dx * dd
                bmp = bmesh.new()
                vs = [bmp.verts.new((xq, yy, zc + zz)) for yy, zz in ((ya, z0), (yb, z0), (yb, z1), (ya, z1))]
                bmp.faces.new(vs if dx < 0 else list(reversed(vs)))
                me = bpy.data.meshes.new(mname); bmp.to_mesh(me); bmp.free()
                po = link(bpy.data.objects.new(mname, me)); me.materials.append(mat(mname))
                parts.append(po)

    # ---- body details (LOD0): panel gaps, handles, SUV cladding ------------------------------
    if lod == 0 and gl:
        xa = gl[-1] + 0.06
        for s in (1, -1):
            for xl in (xa, xb, xg0 + 0.10):
                rows = [[((x, s * 3.0, z), (0, -s, 0)) for x in (xl - 0.005, xl + 0.005)] for z in lin(C.zb(xl) + 0.12, C.belt(xl) - 0.005, 6)]
                add(P('gap', 'trim', rows, 0.0015, jump=0.3))
            for xh in (xb - 0.20, xg0 + 0.30):
                zh = C.belt(xh) - 0.09
                rows = [[((x, s * 3.0, z), (0, -s, 0)) for x in (xh - 0.09, xh + 0.09)] for z in (zh - 0.015, zh + 0.015)]
                add(P('handle', 'chrome' if tname == 'sedan' else 'paint', rows, 0.012))
    if tname == 'suv':
        for s in (1, -1):
            for wx in (-wb / 2, wb / 2):
                rows = [[((wx + math.cos(a) * rr, s * 3.0, r + 0.01 + math.sin(a) * rr), (0, -s, 0)) for a in lin(0.05, math.pi - 0.05, n(12))]
                        for rr in (r + 0.065, r + 0.13)]
                add(P('clad', 'trim', rows, 0.003))
            rows = [[((x, s * 3.0, z), (0, -s, 0)) for x in lin(-wb / 2 + r + 0.13, wb / 2 - r - 0.13, n(6))] for z in (T['zb'] + 0.01, T['zb'] + 0.12)]
            add(P('sill', 'trim', rows, 0.003))

    # ---- mirrors ----------------------------------------------------------------------
    if lod < 2 and gl:
        xm = gl[-1] - 0.05
        zm = C.belt(xm) + 0.10
        for s in (1, -1):
            hit, _, _, _ = bvh.ray_cast(Vector((xm, s * 3.0, zm - 0.05)), Vector((0, -s, 0)), 12.0)
            ys = hit.y if hit is not None else s * hw * 0.9
            parts.append(box('mirror', 'paint', (xm, ys + s * 0.13, zm), (0.11, 0.21, 0.13), bevel=0.03 if lod == 0 else 0.0))
            parts.append(box('mirror_arm', 'trim', (xm + 0.02, ys + s * 0.03, zm - 0.04), (0.06, 0.08, 0.04)))
            parts.append(box('mirror_glass', 'chrome', (xm - 0.056, ys + s * 0.13, zm), (0.004, 0.18, 0.10)))

    # ---- wheels -------------------------------------------------------------------------
    segs = [28, 14, 8][lod]
    tw = 0.225 if tname in ('suv', 'van') else 0.205
    for wx in (-wb / 2, wb / 2):
        for s in (1, -1):
            parts += wheel(f'w{wx:+.1f}{s}', wx, s * (hw - 0.03 - tw / 2), r, tw, segs, lod)

    bpy.ops.object.select_all(action='DESELECT')
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.join()
    ob.name = f'car_{tname}_lod{lod}'
    ob.data.name = ob.name
    return ob


clear()
for tname, T in TYPES.items():
    for lod in range(3):
        o = build(tname, T, lod)
        o.location.y = list(TYPES).index(tname) * 3.0      # spread out (irrelevant for the game)
        o.location.x = lod * 6.0
        print(tname, lod, len(o.data.polygons), 'faces', sum(len(p.vertices) - 2 for p in o.data.polygons), 'tris')
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True, export_apply=True,
                          export_yup=True, export_normals=True, export_texcoords=False, export_materials='EXPORT')
print('written', OUT)

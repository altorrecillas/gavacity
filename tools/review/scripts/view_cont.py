import bpy, math, sys
from mathutils import Vector
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=sys.argv[sys.argv.index('--') + 1])
root = [o for o in bpy.data.objects if o.name.startswith('prop_container_lod0')][0]
tree = set([root] + list(root.children_recursive))
for o in bpy.data.objects:
    o.hide_render = o not in tree
bpy.context.view_layer.update()
pts = [o.matrix_world @ Vector(c) for o in tree if o.type == 'MESH' for c in o.bound_box]
ctr = sum(pts, Vector()) / len(pts)
print('CENTER', ctr, 'N', len(pts))
cols = {'plastic': (0.11, 0.12, 0.13, 1), 'lid': (0.75, 0.6, 0.05, 1), 'black': (0.02, 0.02, 0.02, 1), 'paintgrey': (0.2, 0.21, 0.22, 1), 'white': (0.9, 0.9, 0.9, 1), 'darkmetal': (0.05, 0.05, 0.05, 1)}
for m in bpy.data.materials:
    for k, c in cols.items():
        if m.name.startswith(k) and m.node_tree:
            b = m.node_tree.nodes.get('Principled BSDF')
            if b: b.inputs['Base Color'].default_value = c
sc = bpy.context.scene
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); sc.collection.objects.link(cam)
cam.location = ctr + Vector((3.0, -2.4, 0.9))
tgt = bpy.data.objects.new('tgt', None); sc.collection.objects.link(tgt); tgt.location = ctr
con = cam.constraints.new('TRACK_TO'); con.target = tgt; con.track_axis = 'TRACK_NEGATIVE_Z'; con.up_axis = 'UP_Y'
sc.camera = cam
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); sun.rotation_euler = (0.6, 0.3, 0.8); sc.collection.objects.link(sun)
sc.render.engine = 'BLENDER_EEVEE' if 'BLENDER_EEVEE' in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else 'BLENDER_WORKBENCH'
sc.render.resolution_x, sc.render.resolution_y = 640, 480
sc.world = bpy.data.worlds.new('w'); sc.world.color = (0.6, 0.65, 0.7)
sc.render.filepath = '/media/alejandro/WDBLACK4T/GavaNite/tools/review/props_build/cont.png'
bpy.ops.render.render(write_still=True)

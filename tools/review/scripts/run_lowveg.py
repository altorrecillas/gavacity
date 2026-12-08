import sys, os
sys.argv = ['build_map.py', '/media/alejandro/WDBLACK4T/GavaNite/cache/raw', '/media/alejandro/WDBLACK4T/GavaNite/assets/map', 'lowveg']
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
exec(open('/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild/build_map.py').read())
m = get_lowveg()

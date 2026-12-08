import sys, os
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.path.dirname(__file__))
import tifffile
from httpfile import HTTPFile
f = HTTPFile(sys.argv[1], block=1 << 18)
t = tifffile.TiffFile(f)
print('bigtiff', t.is_bigtiff, 'pages', len(t.pages), 'req', f.nreq, 'bytes', f.nbytes)
p = t.pages[0]
print(p.shape, p.dtype, 'tile', p.tilewidth, p.tilelength, 'compression', p.compression, 'predictor', p.predictor)
for tag in p.tags.values():
    if tag.name in ('ModelPixelScaleTag', 'ModelTiepointTag', 'GDAL_NODATA', 'GeoKeyDirectoryTag'):
        print(tag.name, tag.value if tag.name != 'GeoKeyDirectoryTag' else tag.value[:40])
for k, pg in enumerate(t.pages[:8]):
    print(k, pg.shape, pg.tilewidth)
print('req', f.nreq, 'bytes', f.nbytes)

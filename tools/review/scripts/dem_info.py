import tifffile, numpy as np, sys
with tifffile.TiffFile(sys.argv[1]) as t:
    p = t.pages[0]
    for tag in p.tags.values():
        if tag.name in ('ModelPixelScaleTag','ModelTiepointTag','GeoKeyDirectoryTag','GDAL_NODATA','SampleFormat','BitsPerSample'):
            print(tag.name, tag.value)
    a = p.asarray()
print(a.dtype, a.shape, a.min(), a.max(), np.percentile(a,[1,25,50,75,99]))

import json, sys, collections
d = json.load(open(sys.argv[1]))
els = d['elements']
c = collections.Counter(e['type'] for e in els)
print(c)
tagc = collections.Counter()
bl = collections.Counter(); bh = 0; bparts=0; nb=0
hw = collections.Counter(); lu = collections.Counter(); nat = collections.Counter(); leis=collections.Counter(); amen=collections.Counter(); places=[]
rail=collections.Counter(); water=collections.Counter(); btypes=collections.Counter(); trees=0; roofs=collections.Counter(); bmat=collections.Counter(); bcol=collections.Counter()
names=collections.Counter()
for e in els:
    t = e.get('tags')
    if not t: continue
    if 'building' in t:
        nb+=1; btypes[t['building']]+=1
        if 'building:levels' in t: bl[t['building:levels']]+=1
        if 'height' in t: bh+=1
        if 'roof:shape' in t: roofs[t['roof:shape']]+=1
        if 'building:colour' in t: bcol[t['building:colour']]+=1
        if 'building:material' in t: bmat[t['building:material']]+=1
    if 'building:part' in t: bparts+=1
    if 'highway' in t: hw[t['highway']]+=1
    if 'landuse' in t: lu[t['landuse']]+=1
    if 'natural' in t: nat[t['natural']]+=1
    if t.get('natural')=='tree': trees+=1
    if 'leisure' in t: leis[t['leisure']]+=1
    if 'amenity' in t: amen[t['amenity']]+=1
    if 'railway' in t: rail[t['railway']]+=1
    if 'waterway' in t: water[t['waterway']]+=1
    if 'place' in t: places.append((t['place'], t.get('name'), e['type'], e.get('lat'), e.get('lon')))
print('buildings', nb, 'with levels', sum(bl.values()), 'with height', bh, 'parts', bparts)
print('levels dist', sorted(bl.items(), key=lambda x:-x[1])[:20])
print('btypes', btypes.most_common(25))
print('roofs', roofs.most_common(10)); print('bcol', bcol.most_common(10)); print('bmat', bmat.most_common(10))
print('highway', hw.most_common(40))
print('landuse', lu.most_common(30))
print('natural', nat.most_common(30))
print('leisure', leis.most_common(30))
print('amenity', amen.most_common(40))
print('railway', rail.most_common(), 'waterway', water.most_common())
print('places', places)

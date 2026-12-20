// What each tree model costs and measures: triangles of trunk and crown, leaf cards, height, crown radius and crown
// base per species and LOD, and how long it takes to grow them.
//   node --import ./three-hook.mjs modelos.mjs [antes]     (antes: the generator as it was before 2026-12-20)
const { SPECIES, buildTree } = await import(process.argv[2] === 'antes' ? './antes/treeGen.js' : '../../../src/world/treeGen.js');
const t0 = performance.now();
for (let sp = 0; sp < SPECIES.length; sp++) {
  const row = [];
  for (let lod = 0; lod < 3; lod++) {
    const g = buildTree(sp, lod, 1);
    const tt = (g.trunk.index?.count || 0) / 3, tc = (g.crown.index?.count || 0) / 3;
    row.push(`L${lod} tronco ${String(tt).padStart(5)} copa ${String(tc).padStart(5)} (${tc / 2} hojas)`);
    if (lod === 0 && g.dims) row.unshift(`h ${g.dims.h.toFixed(1)} rc ${g.dims.rc.toFixed(1)} y0 ${g.dims.y0.toFixed(1)}`);
  }
  console.log(SPECIES[sp].padEnd(13), row.join(' | '));
}
console.log('tiempo', (performance.now() - t0).toFixed(0), 'ms');

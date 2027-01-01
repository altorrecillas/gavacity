// Do all trunk triangles face outwards? The winding of each triangle against the normals of its own vertices, per species
// and LOD. Until 2027-01-01 tube() wound them the other way: the engine culls back faces, so every trunk and branch was
// drawn as the inside of its far wall, lit from the wrong side. Ends with an error if any triangle faces inwards.
//   node --import ./three-hook.mjs caras.mjs [treeGen.js]     (another copy of the generator, such as the one in a game)
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { SPECIES, buildTree } = await import(process.argv[2] ? pathToFileURL(path.resolve(process.argv[2])).href : '../../../src/world/treeGen.js');
let bad = 0;
SPECIES.forEach((name, sp) => {
  const row = [];
  for (let lod = 0; lod < 3; lod++) {
    const g = buildTree(sp, lod, 1).trunk;
    if (!g?.index?.count) { row.push(`L${lod} sin tronco`); continue; }
    const P = g.attributes.position.array, N = g.attributes.normal.array, I = g.index.array;
    let out = 0, inw = 0;
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      if (Math.hypot(x, y, z) < 1e-12) continue;             // (the tip of a branch: a triangle with no area)
      if (x * (N[a] + N[b] + N[c]) + y * (N[a + 1] + N[b + 1] + N[c + 1]) + z * (N[a + 2] + N[b + 2] + N[c + 2]) > 0) out++; else inw++;
    }
    bad += inw; row.push(`L${lod} fuera ${String(out).padStart(5)} dentro ${String(inw).padStart(5)}`);
  }
  console.log(name.padEnd(14), row.join('  '));
});
console.log(bad ? `FALLA: ${bad} triángulos hacia dentro` : 'todos hacia fuera');
process.exit(bad ? 1 : 0);

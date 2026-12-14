// QA of src/world/bridges.js on the real map, without a browser: the bridge decks it finds (where, how long, how
// deep the gap under them is) so that each can be checked against the real bridge.
//   node tools/review/cruces/puentes.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { parsePack } = await import(path.join(ROOT, 'src/core/gpack.js'));
const { HeightField } = await import(path.join(ROOT, 'src/world/heightfield.js'));
const { findDecks, Decks } = await import(path.join(ROOT, 'src/world/bridges.js'));
const gz = (f) => { const b = zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'assets/map', f))); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const tmeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/map/terrain.json'), 'utf8'));
const near = new HeightField(tmeta.near, new Uint16Array(gz('height_near.bin.gz')), tmeta.offset, tmeta.scale);
const far = new HeightField(tmeta.far, new Uint16Array(gz('height_far.bin.gz')), tmeta.offset, tmeta.scale);
const heightAt = (x, z) => (near.contains(x, z) ? near.sample(x, z) : far.sample(x, z));
const vpack = parsePack(gz('vectors.bin.gz'));
const t0 = performance.now();
const list = findDecks(vpack, heightAt), decks = new Decks(list);
console.log(`${list.length} decks in ${(performance.now() - t0).toFixed(0)} ms`);
const classes = vpack.meta.roadClasses || [];
for (const d of list.sort((a, b) => b.drop - a.drop)) {
  const a = d.pts[0], b = d.pts[d.pts.length - 1];
  console.log(`  (${a[0].toFixed(0)}, ${a[1].toFixed(0)}) → (${b[0].toFixed(0)}, ${b[1].toFixed(0)})  ${d.length.toFixed(0)} m long · ${(d.half * 2).toFixed(1)} m wide · gap ${d.drop.toFixed(1)} m · ${d.ha.toFixed(1)} → ${d.hb.toFixed(1)} m · class ${classes[d.cls] ?? d.cls}`);
}

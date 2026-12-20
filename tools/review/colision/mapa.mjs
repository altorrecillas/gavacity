// The map loaded in Node (no browser): heightfield + what is solid (src/world/collision.js) + the ground
// (src/world/ground.js). For collision tests here and for the tools of the games built on the map.
//   import { loadMap } from './mapa.mjs';  const { terrain, statics, ground } = loadMap();
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePack } from '../../../src/core/gpack.js';
import { HeightField } from '../../../src/world/heightfield.js';
import { extractStatics } from '../../../src/world/collision.js';
import { Ground } from '../../../src/world/ground.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
// heights: a folder with another terrain (terrain.json, height_near.bin.gz, height_far.bin.gz, feet.bin.gz), to try a
// terrain build before it replaces the one in assets/map (tools/review/terreno/saltos.mjs)
export function loadMap(root = ROOT, heights = null) {
  const TERR = new Set(['height_near.bin.gz', 'height_far.bin.gz', 'feet.bin.gz']);
  const dir = (f) => (heights && TERR.has(f) ? heights : path.join(root, 'assets/map'));
  const gz = (f) => { const b = zlib.gunzipSync(fs.readFileSync(path.join(dir(f), f))); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const pack = (f) => parsePack(gz(f));
  const tmeta = JSON.parse(fs.readFileSync(path.join(heights || path.join(root, 'assets/map'), 'terrain.json'), 'utf8'));
  const near = new HeightField(tmeta.near, new Uint16Array(gz('height_near.bin.gz')), tmeta.offset, tmeta.scale);
  const far = new HeightField(tmeta.far, new Uint16Array(gz('height_far.bin.gz')), tmeta.offset, tmeta.scale);
  if (tmeta.feet && near.setFeet) near.setFeet(new Float32Array(gz('feet.bin.gz')));
  const terrain = { near, far, heightAt: (x, z) => (near.contains(x, z) ? near.sample(x, z) : far.sample(x, z)) };
  const packs = { bpack: pack('buildings.bin.gz'), wpack: pack('walls.bin.gz'), cpack: pack('cars.bin.gz'), ppack: pack('props.bin.gz'), tpack: pack('trees.bin.gz'), vpack: pack('vectors.bin.gz'), spack: pack('sidewalks.bin.gz') };
  const t0 = performance.now();
  const statics = extractStatics(packs, terrain.heightAt);
  const ms = performance.now() - t0;
  return { terrain, statics, ground: new Ground(terrain, statics), packs, ms };
}

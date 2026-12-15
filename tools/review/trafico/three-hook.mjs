// Node tests: resolve «three» to the project's copy (the browser does it with the importmap).
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: new URL('../../../vendor/three/build/three.module.js', ${JSON.stringify(import.meta.url)}).href, shortCircuit: true };
  if (spec.startsWith('three/addons/')) return { url: new URL('../../../vendor/three/jsm/' + spec.slice(13), ${JSON.stringify(import.meta.url)}).href, shortCircuit: true };
  return next(spec, ctx);
}`), import.meta.url);

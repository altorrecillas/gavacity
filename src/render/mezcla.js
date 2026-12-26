// Additive blending that leaves the alpha of what is behind alone. three's AdditiveBlending also adds the alphas, and in
// a game with an HDR buffer the alpha is a mark (Gava Circuit: 0 the car's own cabin, 1 the world, 2.5 to 3 wet ground
// that mirrors the lights): two lamp halos over a dry wall summed 3 and were taken for a puddle. Spread it into the
// material's parameters: new ShaderMaterial({ ..., ...ADITIVO }). On the canvas it looks exactly the same.
import * as THREE from 'three';

export const ADITIVO = {
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
};

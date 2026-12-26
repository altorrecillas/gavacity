// No material may write a pixel that is not a number, or one so bright that a half-float buffer cannot hold it.
//
// The sun mirrored at a grazing angle on varnish or glass goes over 65504, where half precision ends and infinity
// begins (about 84000 on the sloped back of a car driven towards an afternoon sun, computed from three's own
// formulas), and an operation some GPU leaves undefined gives NaN. On the canvas (8 bits) neither matters. In a game
// that draws into an HDR buffer they do: bloom, speed blur and MSAA smear one bad pixel over its neighbours, and
// anything fed by its own output keeps it forever (Gava Circuit, 2026-12-26: the reflections of the race cars, all of
// them black for the rest of the race on a OnePlus 12).
// The bits are tested instead of isnan() or a comparison: a shader compiler may assume there are no NaNs and drop those.
// Imported by ssao.js, so every page that wraps its materials there has it. Our own ShaderMaterials (sky, halos) do not
// go through this chunk: keep their maths defined (no pow() of a negative number).
import * as THREE from 'three';

export const BRILLO_MAX = 16000;        // far over anything the camera curve still tells apart from white

THREE.ShaderChunk.opaque_fragment += `
{
  highp vec4 pxC = gl_FragColor;
  bvec4 pxM = greaterThan( floatBitsToUint( pxC ) & uvec4( 0x7fffffffu ), uvec4( 0x7f800000u ) );
  if ( any( pxM ) ) pxC = vec4( 0.0, 0.0, 0.0, pxM.a ? 0.0 : pxC.a );      // (the alpha too: glass multiplies the colour by it later)
  gl_FragColor = vec4( min( pxC.rgb, vec3( ${BRILLO_MAX.toFixed(1)} ) ), pxC.a );
}`;

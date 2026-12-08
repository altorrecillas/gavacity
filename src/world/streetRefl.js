// Street reflection occlusion for env-mapped (IBL) specular, spliced after three's <lights_fragment_maps>.
// The env map is the sky over a flat ground (sky.js _updateEnv): no buildings. Down in a street, a reflection aimed
// at the horizon sees facades, parked cars and asphalt, several times darker than the hazy horizon sky. Without
// this, car clearcoat and window glass mirrored that white band: black, blue and red cars all read as white from
// the pavement, and windows and shop glass came out pale where Street View shows them dark (2026-12-08).
// Reflections keep the full sky only when aimed well above the roofs.
export const STREET_REFL = /* glsl */`
#if defined( RE_IndirectSpecular )
  {
    vec3 rv = inverseTransformDirection( reflect( - geometryViewDir, geometryNormal ), viewMatrix );
    radiance *= mix( 0.08, 1.0, smoothstep( -0.15, 0.7, rv.y ) );
  #ifdef USE_CLEARCOAT
    vec3 rc = inverseTransformDirection( reflect( - geometryViewDir, geometryClearcoatNormal ), viewMatrix );
    clearcoatRadiance *= mix( 0.08, 1.0, smoothstep( -0.15, 0.7, rc.y ) );
  #endif
  }
#endif`;

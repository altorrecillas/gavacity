// The loader for the .glb models. The cars' ones travel compressed (EXT_meshopt_compression: 10.7 MB became 3.4), and
// three needs the decoder handed to it; an uncompressed file loads the same.
// The compressor is Gavà Circuit's tools/modelos/comprime.mjs. What comes out of the decoder are plain floats in metres,
// as before (no quantized integers with the scale in a node): the code that reads the vertices does not notice.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export const loadGLB = (url) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);

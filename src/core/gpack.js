// Binary asset helpers: gzip inflate (DecompressionStream) and the 'GPK1' pack format
// written by tools/mapbuild/pack.py.

export async function fetchBuffer(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  let buf;
  const total = +res.headers.get('content-length') || 0;
  if (onProgress && res.body && total) {
    const reader = res.body.getReader();
    const parts = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length; onProgress(got / total);
    }
    const out = new Uint8Array(got); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    buf = out.buffer;
  } else {
    buf = await res.arrayBuffer();
  }
  return buf;
}

export async function inflateIfGz(buf) {
  const u8 = new Uint8Array(buf, 0, 2);
  if (u8[0] === 0x1f && u8[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  }
  return buf; // the server already inflated it (Content-Encoding)
}

export async function fetchGz(url, onProgress) {
  return inflateIfGz(await fetchBuffer(url, onProgress));
}

const CTOR = { f32: Float32Array, i16: Int16Array, u16: Uint16Array, i32: Int32Array, u32: Uint32Array, u8: Uint8Array, i8: Int8Array };

export function parsePack(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'GPK1') throw new Error('bad pack magic ' + magic);
  const jlen = dv.getUint32(4, true);
  const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, jlen)));
  let start = 8 + jlen; start += (8 - (start % 8)) % 8;
  const arrays = {};
  for (const [name, [t, off, n]] of Object.entries(hdr.arrays)) {
    arrays[name] = new CTOR[t](buf, start + off, n);
  }
  return { meta: hdr.meta, arrays };
}

export async function loadPack(url, onProgress) {
  return parsePack(await fetchGz(url, onProgress));
}

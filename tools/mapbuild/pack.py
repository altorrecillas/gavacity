"""'gpack' container: u32 magic 'GPK1', u32 json_len, JSON header, pad to 8, then raw arrays.
Header: {"meta": {...}, "arrays": {name: [dtype, offset, count]}} (offsets from data start).
Gzipped on disk; the browser inflates with DecompressionStream."""
import json, gzip, struct
import numpy as np

DT = {np.dtype('float32'): 'f32', np.dtype('int16'): 'i16', np.dtype('uint16'): 'u16',
      np.dtype('int32'): 'i32', np.dtype('uint32'): 'u32', np.dtype('uint8'): 'u8', np.dtype('int8'): 'i8'}


def write(path, arrays: dict, meta: dict):
    hdr = {'meta': meta, 'arrays': {}}
    blobs = []
    off = 0
    for name, a in arrays.items():
        a = np.ascontiguousarray(a)
        if a.dtype == np.float64:
            a = a.astype(np.float32)
        if a.dtype == np.int64:
            a = a.astype(np.int32)
        if a.dtype.byteorder == '>':
            a = a.byteswap().view(a.dtype.newbyteorder('<'))
        pad = (-off) % 8
        if pad:
            blobs.append(b'\0' * pad); off += pad
        b = a.tobytes()
        hdr['arrays'][name] = [DT[np.dtype(a.dtype.str.replace('>', '<').replace('=', '<'))] if a.dtype in DT else DT[np.dtype(a.dtype.name)], off, int(a.size)]
        blobs.append(b); off += len(b)
    hj = json.dumps(hdr, separators=(',', ':')).encode()
    head = b'GPK1' + struct.pack('<I', len(hj)) + hj
    head += b'\0' * ((-len(head)) % 8)
    data = head + b''.join(blobs)
    with gzip.open(path, 'wb', compresslevel=9) as f:
        f.write(data)
    return len(data)


def load(path):
    """Read a GPK1 file back: {'meta': ..., 'arrays': {name: ndarray}}."""
    with gzip.open(path, 'rb') as f:
        data = f.read()
    assert data[:4] == b'GPK1'
    hl = struct.unpack('<I', data[4:8])[0]
    hdr = json.loads(data[8:8 + hl])
    start = 8 + hl + ((-(8 + hl)) % 8)
    inv = {v: k for k, v in DT.items()}
    arrays = {}
    for name, (dt, off, cnt) in hdr['arrays'].items():
        arrays[name] = np.frombuffer(data, inv[dt], cnt, start + off)
    return {'meta': hdr['meta'], 'arrays': arrays}

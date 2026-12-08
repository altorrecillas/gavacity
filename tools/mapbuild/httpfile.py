"""Seekable read-only file over HTTP Range requests with a block cache."""
import urllib.request, io

class HTTPFile(io.RawIOBase):
    def __init__(self, url, block=1 << 20):
        self.url, self.block, self.pos, self.cache = url, block, 0, {}
        req = urllib.request.Request(url, method='HEAD')
        with urllib.request.urlopen(req, timeout=120) as r:
            self.size = int(r.headers['Content-Length'])
        self.nreq = 0; self.nbytes = 0
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos
    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos
    def _blk(self, i):
        b = self.cache.get(i)
        if b is None:
            a = i * self.block; e = min(self.size, a + self.block) - 1
            req = urllib.request.Request(self.url, headers={'Range': f'bytes={a}-{e}'})
            for attempt in range(5):
                try:
                    with urllib.request.urlopen(req, timeout=180) as r:
                        b = r.read()
                    break
                except Exception:
                    if attempt == 4: raise
            self.nreq += 1; self.nbytes += len(b)
            if len(self.cache) > 512: self.cache.clear()
            self.cache[i] = b
        return b
    def read(self, n=-1):
        if n is None or n < 0: n = self.size - self.pos
        n = max(0, min(n, self.size - self.pos))
        out = bytearray()
        while n > 0:
            i = self.pos // self.block; o = self.pos - i * self.block
            b = self._blk(i)
            chunk = b[o:o + n]
            out += chunk; self.pos += len(chunk); n -= len(chunk)
            if not chunk: break
        return bytes(out)
    def readinto(self, buf):
        d = self.read(len(buf)); buf[:len(d)] = d; return len(d)

"""Serve the game to other devices on the local network (phone, tablet, another PC) for testing.

usage (from the project root): python3 tools/serve_lan.py [port=8124]
then open http://<this machine's LAN IP>:<port>/ on the other device (the address is printed at start).

Only the files the game loads are served (index.html, css/, src/, assets/, vendor/): the reference captures,
caches and tools stay private. Stop with Ctrl+C (or kill the process)."""
import http.server, os, socket, sys, functools

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
ALLOW = ('/index.html', '/css/', '/src/', '/assets/', '/vendor/', '/favicon.ico')


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript',
                      '.glb': 'model/gltf-binary', '.wasm': 'application/wasm', '.webp': 'image/webp', '.ktx2': 'image/ktx2'}

    def _allowed(self):
        p = self.path.split('?', 1)[0].split('#', 1)[0]
        if p == '/':
            return True
        return '..' not in p and p.startswith(ALLOW)

    def do_GET(self):
        if not self._allowed():
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self):
        if not self._allowed():
            self.send_error(404)
            return
        super().do_HEAD()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')     # testing: always the latest build
        super().end_headers()


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('192.168.0.1', 9))     # no packet is sent: picks the interface of the local network
        return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        s.close()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8124
    srv = http.server.ThreadingHTTPServer(('0.0.0.0', port), functools.partial(Handler, directory=ROOT))
    print(f'Gavá City on the local network: http://{lan_ip()}:{port}/  (only the game files; Ctrl+C to stop)', flush=True)
    srv.serve_forever()

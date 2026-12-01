import http.client
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from socketserver import ThreadingMixIn
from urllib.parse import parse_qs, urlsplit
from local_pose import LocalPose
from board_refresh import refresh

ROOT = Path(__file__).resolve().parent
ORIGIN = 'http://127.0.0.1:8060'
STATIC = {
    '/': ('board.html', 'text/html; charset=utf-8'),
    '/board.js': ('board.js', 'application/javascript; charset=utf-8'),
    '/style.css': ('style.css', 'text/css; charset=utf-8'),
    '/board-ui.css': ('board-ui.css', 'text/css; charset=utf-8'),
    '/board-v3.css': ('board-v3.css', 'text/css; charset=utf-8'),
    '/brand.svg': ('brand.svg', 'image/svg+xml'),
    '/idle.webm': ('idle.webm', 'video/webm'),
}
POST = {'/api/learning-session', '/api/image', '/api/image/source', '/api/image/answer',
        '/api/observe', '/api/observation'}
GET = {'/api/state'}
POSE = LocalPose()
POSE_ACTIONS = {'/api/pose/start': POSE.start, '/api/pose/stop': POSE.stop,
                '/api/pose/calibrate': POSE.calibrate}


def close_application():
    # Release the native camera and close only this app's dedicated Chromium.
    POSE.stop()
    refresh()


class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path
        if path == '/api/health':
            self.reply(200, 'application/json', b'{"ok":true}')
        elif path == '/api/pose' and self.headers.get('Host') == '127.0.0.1:8060':
            self.reply(200, 'application/json', json.dumps(POSE.status()).encode())
        elif path == '/api/pose/preview' and self.headers.get('Host') == '127.0.0.1:8060':
            token = parse_qs(url.query).get('stream', [''])[0]
            self.pose_preview(token)
        elif path == '/api/pose/raw' and self.headers.get('Host') == '127.0.0.1:8060':
            token = parse_qs(url.query).get('stream', [''])[0]
            frame = POSE.raw_frame(token)
            if frame is None:
                self.reply(409, 'application/json', '{"error":"原始画面尚未就绪，请确认已更新本地模型程序"}'.encode())
            else:
                self.reply(200, 'image/jpeg', frame)
        elif path in STATIC:
            name, mime = STATIC[path]
            self.reply(200, mime, (ROOT / 'web' / name).read_bytes())
        elif path in GET:
            self.forward(path)
        else:
            self.reply(404, 'text/plain', b'Not found')

    def pose_preview(self, token):
        frames = POSE.preview(token)
        if frames is None:
            self.reply(404, 'text/plain', b'Preview unavailable')
            return
        self.send_response(200)
        self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=frame')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.end_headers()
        self.connection.settimeout(3)
        try:
            for jpeg in frames:
                header = b'--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n' % len(jpeg)
                self.wfile.write(header + jpeg + b'\r\n')
        except OSError:
            pass

    def do_POST(self):
        path = urlsplit(self.path).path
        if self.headers.get('Origin') != ORIGIN or self.headers.get('Host') != '127.0.0.1:8060':
            self.reply(403, 'text/plain', b'Forbidden')
            return
        if path == '/api/app/close':
            self.reply(200, 'application/json', b'{"ok":true}')
            # Let the browser receive the acknowledgement and stop its session.
            closer = threading.Timer(0.25, close_application)
            closer.daemon = True
            closer.start()
        elif path in POSE_ACTIONS:
            try:
                POSE_ACTIONS[path]()
                self.reply(200, 'application/json', json.dumps(POSE.status()).encode())
            except RuntimeError as error:
                self.reply(409, 'application/json', json.dumps({'error': str(error)}).encode())
        elif path in POST:
            self.forward(path)
        else:
            self.reply(404, 'text/plain', b'Not found')

    def forward(self, path):
        if self.headers.get('Host') != '127.0.0.1:8060':
            self.reply(403, 'text/plain', b'Forbidden')
            return
        connection = None
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if self.command == 'POST' and not 0 < length <= 8 * 1024 * 1024:
                self.reply(413, 'text/plain', b'Invalid content length')
                return
            settings = json.loads((ROOT / 'board-config.json').read_text())
            connection = http.client.HTTPConnection('127.0.0.1', settings['port'], timeout=32)
            headers = {'Authorization': 'Bearer ' + settings['token']}
            for key in ('Content-Type', 'X-Task-Version', 'X-Sample-Mode', 'X-Observation-Session'):
                if self.headers.get(key):
                    headers[key] = self.headers[key]
            self.connection.settimeout(15)
            connection.request(self.command, path, self.rfile.read(length) if length else None, headers)
            response = connection.getresponse()
            self.reply(response.status, response.getheader('Content-Type'), response.read())
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (OSError, KeyError, ValueError, http.client.HTTPException):
            self.reply(503, 'application/json', '{"error":"笔记本服务未连接"}'.encode())
        finally:
            if connection:
                connection.close()

    def reply(self, status, mime, body):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    Server(('127.0.0.1', 8060), Handler).serve_forever()


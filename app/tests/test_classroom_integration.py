"""Exercise the classroom through the real Paper Companion HTTP handler."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

import server


class ClassroomIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        db = Path(cls.temp.name) / 'classroom.sqlite3'
        server.initialize_database(db)
        cls.http = ThreadingHTTPServer(('127.0.0.1', 0), partial(
            server.Handler, database=db,
            tokens={'desktop': 'isolated-desktop-token', 'board': 'b', 'mobile': 'm'}))
        cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = 'http://127.0.0.1:' + str(cls.http.server_port)
        cls.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.thread.join(timeout=3)
        cls.temp.cleanup()

    def get(self, path):
        try:
            response = self.opener.open(self.base + path, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.status, response.headers, response.read()

    def test_same_origin_embedding_only_for_classroom(self):
        status, headers, body = self.get('/classroom/?embedded=1')
        self.assertEqual(status, 200)
        self.assertIn("frame-ancestors 'self'", headers['Content-Security-Policy'])
        self.assertNotIn(b'isolated-desktop-token', body)
        _, headers, _ = self.get('/desktop?page=classroom')
        self.assertIn("frame-ancestors 'none'", headers['Content-Security-Policy'])

    def test_redirect_resolves_local_module_paths(self):
        status, headers, body = self.get('/classroom')
        self.assertEqual(status, 200)
        self.assertIn(b'./src/boot.js', body)
        self.assertIn('text/html', headers['Content-Type'])

    def test_offline_modules_and_license_served_with_correct_mime(self):
        for path, mime in [('/classroom-workspace.js', 'text/javascript'),
                           ('/classroom/src/main.js', 'text/javascript'),
                           ('/classroom/vendor/three.module.js', 'text/javascript'),
                           ('/classroom/vendor/three.core.js', 'text/javascript'),
                           ('/classroom/styles/app.css', 'text/css'),
                           ('/classroom/favicon.svg', 'image/svg+xml'),
                           ('/classroom/vendor/THREE-LICENSE.txt', 'text/plain')]:
            with self.subTest(path=path):
                status, headers, body = self.get(path)
                self.assertEqual(status, 200)
                self.assertTrue(body)
                self.assertIn(mime, headers['Content-Type'])

    def test_traversal_and_non_static_files_rejected(self):
        for path in ['/classroom/../app.js', '/classroom/%2e%2e/server.py',
                     '/classroom/%2e%2e%5c%2e%2e%5cserver.py',
                     '/classroom/vendor/', '/classroom/not-found.js',
                     '/classroom/../../companion.sqlite3']:
            with self.subTest(path=path):
                self.assertEqual(self.get(path)[0], 404)

    def test_workspace_keeps_authentication(self):
        self.assertEqual(self.get('/api/state')[0], 401)
        self.assertEqual(self.get('/api/model-config')[0], 401)


if __name__ == '__main__':
    unittest.main()

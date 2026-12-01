import io
import json
from contextlib import closing
from functools import partial
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import model
import server
from local_pose import LocalPose
from board_refresh import is_kiosk_browser


class ObservationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.database = Path(self.temp.name) / 'test.sqlite3'
        server.initialize_database(self.database)
        self.key = patch.object(model, 'KEY', 'test-only-key')
        self.key.start()
        self.status = patch.object(model, 'STATUS', {'verified': False, 'checked_at': None, 'error': ''})
        self.status.start()
        self.model = patch.object(model, 'query', return_value=(
            {'posture': 'ok', 'activity': 'writing', 'cue': 'none'}, {'model': 'test', 'tokens': 1}))
        self.query = self.model.start()
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), partial(
            server.Handler, database=self.database, tokens={'desktop': 'desktop-test', 'board': 'board-test'}))
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.base = 'http://127.0.0.1:' + str(self.http.server_port)
        output = io.BytesIO()
        Image.new('RGB', (64, 48), 'white').save(output, 'JPEG')
        self.image = output.getvalue()

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        self.model.stop()
        self.status.stop()
        self.key.stop()
        self.temp.cleanup()

    def request(self, path, data=None, role='board', headers=None):
        extra = {'Authorization': 'Bearer ' + role + '-test', 'Origin': self.base}
        extra.update(headers or {})
        if isinstance(data, dict):
            data = json.dumps(data).encode()
            extra['Content-Type'] = 'application/json'
        req = Request(self.base + path, data=data, headers=extra)
        try:
            with urlopen(req, timeout=4) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def session(self, identity='a' * 32, mode='normal', action='start', role='board'):
        return self.request('/api/learning-session', {'id': identity, 'mode': mode, 'action': action}, role)

    def observe(self, identity='a' * 32, mode='normal'):
        return self.request('/api/observe', self.image, headers={
            'Content-Type': 'image/jpeg', 'X-Sample-Mode': mode, 'X-Observation-Session': identity})

    def test_both_modes_upload_without_task_or_timer_and_show_history(self):
        for identity, mode in [('a' * 32, 'normal'), ('b' * 32, 'posture')]:
            self.assertEqual(self.session(identity, mode)[0], 200)
            code, result = self.observe(identity, mode)
            self.assertEqual(code, 200)
            self.assertEqual(result['activity'], 'writing')
            code, _ = self.request('/api/observation', {'id': result['id'], 'session': identity})
            self.assertEqual(code, 200)
            self.session(identity, mode, 'stop')
            with closing(sqlite3.connect(self.database)) as db, db:
                db.execute('UPDATE calls SET at=at-60')
        _, state = self.request('/api/state', role='desktop')
        self.assertFalse(state['id'])
        self.assertNotIn('started', state)
        self.assertEqual(state['learning']['samples'], 2)
        self.assertEqual(state['learning']['counts']['ok'], 2)
        self.assertEqual({row['mode'] for row in state['observations']}, {'normal', 'posture'})
        self.assertGreater(state['learning']['seconds'], 0)

    def test_camera_session_is_independent_of_key_and_task_version(self):
        model.KEY = None
        _, before = self.request('/api/state')
        self.assertEqual(self.session()[0], 200)
        self.assertEqual(self.session(action='heartbeat')[0], 200)
        self.assertEqual(self.observe()[0], 503)
        _, after = self.request('/api/state')
        self.assertEqual(before['version'], after['version'])
        self.assertTrue(after['learning']['active'])

    def test_rejects_wrong_mode_missing_or_closed_sessions(self):
        self.assertEqual(self.observe()[0], 409)
        self.session()
        self.assertEqual(self.observe(mode='posture')[0], 409)
        self.session(action='stop')
        self.assertEqual(self.observe()[0], 409)
        self.assertEqual(self.query.call_count, 0)

    def test_mode_switch_invalidates_inflight_result(self):
        self.session()
        _, result = self.observe()
        self.session('b' * 32, 'posture')
        self.assertEqual(self.request('/api/observation', {'id': result['id'], 'session': 'a' * 32})[0], 409)
        _, state = self.request('/api/state')
        self.assertEqual(state['learning']['samples'], 0)

    def test_stop_during_cloud_request_never_stores_result(self):
        self.session()
        entered, release = threading.Event(), threading.Event()

        def delayed(*args):
            entered.set()
            release.wait(3)
            return {'posture': 'ok'}, {}

        self.query.side_effect = delayed
        results = []
        worker = threading.Thread(target=lambda: results.append(self.observe()))
        worker.start()
        self.assertTrue(entered.wait(2))
        self.session(action='stop')
        release.set()
        worker.join(3)
        self.assertEqual(results[0][0], 409)
        with closing(sqlite3.connect(self.database)) as db, db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM pending_observations').fetchone()[0], 0)

    def test_lost_heartbeat_caps_duration_and_cannot_revive_session(self):
        self.session()
        now = time.time()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute('UPDATE learning_sessions SET started=?,heartbeat=?', (now - 100, now - 100))
        self.assertEqual(self.session(action='heartbeat')[0], 409)
        _, state = self.request('/api/state')
        self.assertFalse(state['learning']['active'])
        self.assertAlmostEqual(state['learning']['seconds'], 15, delta=.1)

    def test_stop_before_delayed_start_leaves_tombstone(self):
        self.session(action='stop')
        self.assertEqual(self.session()[0], 409)

    def test_observation_commit_is_one_time_and_bound_to_session(self):
        self.session()
        _, result = self.observe()
        self.assertEqual(self.request('/api/observation', {'id': result['id'], 'session': 'b' * 32})[0], 409)
        body = {'id': result['id'], 'session': 'a' * 32}
        self.assertEqual(self.request('/api/observation', body)[0], 200)
        self.assertEqual(self.request('/api/observation', body)[0], 409)

    def test_auth_limits_and_removed_manual_timer(self):
        self.assertEqual(self.session(role='desktop')[0], 403)
        self.assertEqual(self.request('/api/timer', {'action': 'start', 'version': 0})[0], 404)
        self.session()
        self.assertEqual(self.observe()[0], 200)
        self.assertEqual(self.observe()[0], 429)

    def test_model_check_distinguishes_saved_and_failed_credentials(self):
        _, state = self.request('/api/state')
        self.assertTrue(state['ai_enabled'])
        self.assertFalse(state['model_status']['verified'])
        self.query.side_effect = model.ModelError('test connection failed')
        self.assertEqual(self.request('/api/model-check', {}, role='desktop')[0], 502)
        _, state = self.request('/api/state')
        self.assertFalse(state['model_status']['verified'])
        self.assertEqual(state['model_status']['error'], 'test connection failed')

    def test_task_save_still_requires_confirmed_text_and_version(self):
        _, state = self.request('/api/state')
        code, state = self.request('/api/task', {'version': state['version'], 'action': 'create',
                                               'title': 'test translation', 'direction': '英译汉'}, role='desktop')
        self.assertEqual(code, 200)
        self.assertEqual(self.request('/api/review', {'version': state['version']}, role='desktop')[0], 409)
        body = dict(version=state['version'], action='save', source='Hello', answer='你好', reference='', revision='')
        code, saved = self.request('/api/task', body, role='desktop')
        self.assertEqual(code, 200)
        self.assertTrue(saved['confirmed'])
        self.assertEqual(self.request('/api/task', body, role='desktop')[0], 409)

    def test_database_upgrade_preserves_existing_task(self):
        legacy = Path(self.temp.name) / 'legacy.sqlite3'
        with closing(sqlite3.connect(legacy)) as db, db:
            db.execute('CREATE TABLE task(data TEXT NOT NULL)')
            value = dict(server.initial_state(), title='preserved', source='original material')
            db.execute('INSERT INTO task VALUES (?)', (json.dumps(value),))
            db.execute('CREATE TABLE pending_observations(id TEXT PRIMARY KEY,started REAL,at REAL,data TEXT)')
        server.initialize_database(legacy)
        with closing(sqlite3.connect(legacy)) as db, db:
            self.assertEqual(json.loads(db.execute('SELECT data FROM task').fetchone()[0])['source'], 'original material')
            self.assertIn('session', [row[1] for row in db.execute('PRAGMA table_info(pending_observations)')])


class RawFrameTests(unittest.TestCase):
    def test_deviation_duration_resets_when_pose_is_unclear_or_recovers(self):
        pose = LocalPose()
        pose.process = object()
        pose.baseline = [1, 0, 0]
        with patch('local_pose.time.monotonic', return_value=100):
            pose.track([0.5, 0, 0])
            self.assertEqual(pose.status()['deviation_seconds'], 0)
        with patch('local_pose.time.monotonic', return_value=103):
            pose.track([0.5, 0, 0])
            self.assertTrue(pose.status()['adjust'])
            self.assertEqual(pose.status()['deviation_seconds'], 3)
        with patch('local_pose.time.monotonic', return_value=111):
            self.assertEqual(pose.status()['deviation_seconds'], 11)
            pose.track(None)
            self.assertFalse(pose.status()['adjust'])
            self.assertEqual(pose.status()['deviation_seconds'], 0)
            pose.track([1, 0, 0])
            self.assertEqual(pose.status()['deviations'], [])

    def test_pipe_reader_separates_raw_and_skeleton_bytes_and_clears_on_exit(self):
        pose = LocalPose()
        snapshots = []

        class Stream(io.BytesIO):
            def __exit__(self, *args):
                snapshots.append((pose.raw_jpeg, pose.preview_jpeg))
                return super().__exit__(*args)

        class Process:
            stdout = Stream(b'RAWJPEG 8\noriginalJPEG 8\nskeleton')

            def terminate(self):
                pass

            def wait(self, timeout=None):
                return 0

        process = Process()
        pose.process = process
        pose.preview_token = 'test-stream'
        pose.read(process)
        self.assertEqual(snapshots, [(b'original', b'skeleton')])
        self.assertIsNone(pose.raw_jpeg)
        self.assertIsNone(pose.preview_jpeg)
        self.assertIsNone(pose.preview_token)

    def test_pipe_reader_accepts_large_hd_preview_without_truncating_raw_channel(self):
        pose = LocalPose()
        seen = []
        preview = b'h' * (300 * 1024)

        class Stream(io.BytesIO):
            def __exit__(self, *args):
                seen.append((pose.raw_jpeg, pose.preview_jpeg))
                return super().__exit__(*args)

        class Process:
            stdout = Stream(b'RAWJPEG 8\noriginalJPEG ' + str(len(preview)).encode() + b'\n' + preview)

            def terminate(self):
                pass

            def wait(self, timeout=None):
                return 0

        process = Process()
        pose.process = process
        pose.read(process)
        self.assertEqual(seen, [(b'original', preview)])

    def test_raw_frame_never_falls_back_to_annotated_preview(self):
        pose = LocalPose()
        pose.process = object()
        pose.preview_token = 'test-stream'
        pose.preview_jpeg = b'annotated-preview'
        self.assertIsNone(pose.raw_frame('test-stream'))
        pose.raw_jpeg, pose.raw_at = b'camera-original', time.monotonic()
        self.assertEqual(pose.raw_frame('test-stream'), b'camera-original')
        self.assertIsNone(pose.raw_frame('wrong-stream'))
        pose.raw_at -= 4
        self.assertIsNone(pose.raw_frame('test-stream'))
        pose.process = None
        self.assertIsNone(pose.raw_frame('test-stream'))


class ModelRequestTests(unittest.TestCase):
    def test_connection_check_disables_thinking_without_changing_observation_requests(self):
        for prompt, expected in ((model.CHECK, False), (model.OBSERVE, None)):
            result = {'choices': [{'message': {'content': 'OK' if prompt == model.CHECK else '{"ok":true}'}}]}
            with patch.object(model, 'KEY', 'test-only-key'), patch.object(model, 'STATUS', {}), patch.object(
                    model, 'URL', 'https://legacy.example/compatible-mode/v1/chat/completions'), patch.object(
                    model, 'urlopen', return_value=io.BytesIO(json.dumps(result).encode())) as send:
                value, _ = model.query(prompt, 'test')
                self.assertTrue(value['ok'])
                payload = json.loads(send.call_args.args[0].data)
                self.assertEqual(payload.get('enable_thinking'), expected)
                if prompt == model.CHECK:
                    self.assertEqual(payload['max_tokens'], 16)
                    self.assertEqual(payload['messages'], [{'role': 'user', 'content': 'Reply exactly OK.'}])

    def test_deepseek_text_and_image_requests_use_documented_non_thinking_json_format(self):
        for prompt in (model.CHECK, model.OBSERVE, model.TRANSCRIBE, model.REVIEW):
            result = {'choices': [{'message': {'content': 'OK' if prompt == model.CHECK else '{"ok":true}'}}]}
            image = ('image/jpeg', b'test-image') if prompt in (model.OBSERVE, model.TRANSCRIBE) else None
            with patch.object(model, 'KEY', 'test-only-key'), patch.object(model, 'STATUS', {}), patch.object(
                    model, 'URL', 'https://api.deepseek.com/chat/completions'), patch.object(
                    model, 'urlopen', return_value=io.BytesIO(json.dumps(result).encode())) as send:
                value, _ = model.query(prompt, 'test', image)
                self.assertTrue(value['ok'])
                request = send.call_args.args[0]
                self.assertEqual(request.full_url, 'https://api.deepseek.com/chat/completions')
                payload = json.loads(request.data)
                self.assertEqual(payload['thinking'], {'type': 'disabled'})
                self.assertNotIn('enable_thinking', payload)
                if prompt != model.CHECK:
                    self.assertEqual(payload['response_format'], {'type': 'json_object'})
                if image:
                    self.assertEqual(payload['messages'][1]['content'][0]['type'], 'image_url')
                    self.assertEqual(payload['messages'][1]['content'][0]['image_url']['url'], 'data:image/jpeg;base64,dGVzdC1pbWFnZQ==')


class KioskReloadTests(unittest.TestCase):
    def test_matches_normal_and_board_rewritten_argv_only_for_dedicated_browser(self):
        args = [b'/usr/lib/chromium-browser/chromium-browser',
                b'--user-data-dir=/home/pi/.config/paper-companion-v2-browser', b'--kiosk']
        executable = '/usr/lib/chromium-browser/chromium-browser'
        for separator in (b'\0', b' '):
            command = separator.join(args)
            self.assertTrue(is_kiosk_browser(command, executable))
            self.assertFalse(is_kiosk_browser(command, '/bin/bash'))
            self.assertFalse(is_kiosk_browser(command + separator + b'--type=renderer', executable))
        self.assertFalse(is_kiosk_browser(b'chromium --user-data-dir=/home/pi/.config/another-browser', executable))


if __name__ == '__main__':
    unittest.main()

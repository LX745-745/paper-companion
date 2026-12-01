"""Exercise the real close endpoint without terminating any actual browser."""
import json
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch,call,Mock
from urllib.request import Request,urlopen,build_opener,ProxyHandler
from urllib.error import HTTPError

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import board_server


class BoardCloseTests(unittest.TestCase):
    def setUp(self):
        self.server=board_server.Server(('127.0.0.1',0),board_server.Handler)
        self.worker=threading.Thread(target=self.server.serve_forever,daemon=True)
        self.worker.start()
        self.base='http://127.0.0.1:'+str(self.server.server_port)
        self.opener=build_opener(ProxyHandler({}))

    def tearDown(self):
        self.server.shutdown();self.server.server_close();self.worker.join()

    def request(self,origin='http://127.0.0.1:8060',host='127.0.0.1:8060',method='POST'):
        headers={'Host':host}
        if origin is not None:headers['Origin']=origin
        request=Request(self.base+'/api/app/close',data=b'' if method=='POST' else None,headers=headers,method=method)
        try:
            with self.opener.open(request,timeout=3) as r:return r.status,r.read()
        except HTTPError as e:return e.code,e.read()

    def test_close_acknowledged_then_executed(self):
        event=threading.Event()
        with patch.object(board_server,'close_application',side_effect=event.set) as close:
            code,body=self.request()
            self.assertEqual(code,200);self.assertEqual(json.loads(body),{'ok':True})
            self.assertTrue(event.wait(2));close.assert_called_once_with()

    def test_other_origins_hosts_and_get_cannot_close(self):
        with patch.object(board_server,'close_application') as close:
            for origin,host in [(None,'127.0.0.1:8060'),('null','127.0.0.1:8060'),('https://example.com','127.0.0.1:8060'),('http://127.0.0.1:8060','example.com')]:
                self.assertEqual(self.request(origin,host)[0],403)
            self.assertEqual(self.request(method='GET')[0],404)
            close.assert_not_called()

    def test_camera_released_before_dedicated_browser_exit(self):
        actions=Mock()
        with patch.object(board_server.POSE,'stop',actions.stop),patch.object(board_server,'refresh',actions.refresh):
            board_server.close_application()
        self.assertEqual(actions.mock_calls,[call.stop(),call.refresh()])


if __name__=='__main__':unittest.main()

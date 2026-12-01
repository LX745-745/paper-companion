"""桌面审批 -> 手机接续 -> 撤销。所有测试使用临时库与本地服务。"""
from contextlib import closing
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import io
import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch
from PIL import Image
import server
from pairing import DeviceRegistry, PairingError


class MobileWorkflow(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Path(self.temp.name)/'isolated.sqlite3'
        server.initialize_database(self.db)
        self.registry = DeviceRegistry()
        self.tokens = {'desktop':'desktop-token','board':'board-token','mobile':'legacy-mobile-token'}
        self.desktop = ThreadingHTTPServer(('127.0.0.1',0), partial(server.Handler,database=self.db,tokens=self.tokens,registry=self.registry))
        self.mobile = ThreadingHTTPServer(('127.0.0.1',0), partial(server.Handler,database=self.db,tokens=self.tokens,registry=self.registry,mobile_only=True))
        for s in (self.desktop,self.mobile):
            threading.Thread(target=s.serve_forever,daemon=True).start()
        self.opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.key=patch.object(server.model,'KEY','').start()

    def tearDown(self):
        patch.stopall()
        for s in (self.desktop,self.mobile):
            s.shutdown();s.server_close()
        self.temp.cleanup()

    def request(self,path,data=None,token='desktop-token',mobile=False,raw=None,headers=None):
        s=self.mobile if mobile else self.desktop
        base='http://127.0.0.1:'+str(s.server_port)
        h={'Origin':base}
        if token:h['Authorization']='Bearer '+token
        if data is not None:h['Content-Type']='application/json'
        h.update(headers or {})
        req=urllib.request.Request(base+path,data=raw if raw is not None else json.dumps(data).encode() if data is not None else None,headers=h)
        try:
            r=self.opener.open(req,timeout=5)
        except urllib.error.HTTPError as e:r=e
        body=r.read()
        return r.status,json.loads(body) if 'application/json' in r.headers.get('Content-Type','') else body

    def pair(self):
        status,r=self.request('/api/pairing',{'action':'issue'})
        self.assertEqual(status,200)
        code=r['code']['value']
        status,p=self.request('/api/pair/request',{'code':code,'name':'My phone'},token=None,mobile=True)
        self.assertEqual(status,200)
        self.assertEqual(self.request('/api/pair/poll',{'id':p['id'],'secret':p['secret']},token=None,mobile=True)[1]['status'],'pending')
        self.request('/api/pairing',{'action':'approve','id':p['id']})
        status,poll=self.request('/api/pair/poll',{'id':p['id'],'secret':p['secret']},token=None,mobile=True)
        self.assertEqual(status,200)
        return poll['token'],poll['device_id']

    def test_full_pair_upload_edit_and_revoke_without_cloud(self):
        token,device=self.pair()
        self.assertEqual(self.request('/api/state',token=token,mobile=True)[0],200)
        s=self.request('/api/state')[1]
        self.assertEqual(self.request('/api/task',{'action':'create','title':'A task','direction':'英译汉','version':s['version']},token=token,mobile=True)[0],403)
        s=self.request('/api/task',{'action':'create','title':'A task','direction':'英译汉','version':s['version']})[1]
        image=io.BytesIO();Image.new('RGB',(32,32),'white').save(image,'JPEG')
        status,s=self.request('/api/image',token=token,mobile=True,raw=image.getvalue(),headers={'Content-Type':'image/jpeg','X-Task-Version':str(s['version'])})
        self.assertEqual(status,200);self.assertEqual(len(s['images']),1)
        self.assertEqual(self.request('/api/image/'+s['images'][0],token=token,mobile=True)[0],200)
        save={'action':'save','version':s['version'],'source':'A short reflection.','answer':'一点反思。','reference':'','revision':''}
        status,s=self.request('/api/task',save,token=token,mobile=True)
        self.assertEqual(status,200);self.assertTrue(s['confirmed'])
        self.assertEqual(self.request('/api/task',save,token=token,mobile=True)[0],409)
        self.assertEqual(self.request('/api/task',{'action':'delete','version':s['version']},token=token,mobile=True)[0],403)
        self.assertEqual(self.request('/api/model-key',{'key':'x'},token=token,mobile=True)[0],403)
        self.assertEqual(self.request('/api/model-config',token=token,mobile=True)[0],403)
        self.assertEqual(self.request('/api/pairing',token=token,mobile=True)[0],403)
        self.assertEqual(self.request('/api/learning-session',{},token=token,mobile=True)[0],403)
        self.request('/api/pairing',{'action':'revoke','id':device})
        self.assertEqual(self.request('/api/state',token=token,mobile=True)[0],401)
        self.assertEqual(self.request('/api/state')[1]['title'],'A task')

    def test_gateway_rejects_desktop_and_legacy_credentials_and_never_embeds_them(self):
        for token in self.tokens.values():
            self.assertNotEqual(self.request('/api/state',token=token,mobile=True)[0],200)
        self.assertEqual(self.request('/desktop',mobile=True)[0],403)
        body=self.request('/mobile',mobile=True,token=None)[1]
        self.assertNotIn(b'paper-desktop-session',body)
        for token in self.tokens.values():self.assertNotIn(token.encode(),body)
        self.assertEqual(self.request('/api/pairing',{'action':'issue'},headers={'Origin':'https://unrelated.example'})[0],403)

    def test_mobile_can_only_review_confirmed_saved_text(self):
        token,_=self.pair()
        state=self.request('/api/task',{'action':'create','title':'Review','direction':'英译汉','version':0})[1]
        self.assertEqual(self.request('/api/review',{'version':state['version']},token=token,mobile=True)[0],409)
        state=self.request('/api/task',{'action':'save','version':state['version'],'source':'reflection','answer':'⟦?⟧','reference':'','revision':''},token=token,mobile=True)[1]
        self.assertFalse(state['confirmed'])
        self.assertEqual(self.request('/api/review',{'version':state['version']},token=token,mobile=True)[0],409)

    def test_decline_expiry_wrong_poll_secret_and_code_rate_limit(self):
        code=self.registry.issue()['code']
        p=self.registry.request(code,'Phone','one-address')
        with self.assertRaises(PairingError):self.registry.poll(p['id'],'wrong')
        self.registry.decide(p['id'],False)
        self.assertEqual(self.registry.poll(p['id'],p['secret'])['status'],'rejected')
        with self.assertRaises(PairingError):self.registry.request(code,'Phone','one-address')
        for i in range(5):
            with self.assertRaises(PairingError):self.registry.request('wrong','Phone','bad-address')
        with self.assertRaises(PairingError) as caught:self.registry.request('wrong','Phone','bad-address')
        self.assertEqual(caught.exception.status,429)
        with patch('pairing.time.time',return_value=10**12):
            with self.assertRaises(PairingError):self.registry.poll(p['id'],p['secret'])

    def test_all_client_assets_serve_from_expected_routes(self):
        for route in ('/desktop','/workspace.css','/workspace.js','/ui-kit.js'):
            self.assertEqual(self.request(route)[0],200,route)
        for route in ('/mobile','/mobile.js','/workspace.css','/ui-kit.js'):
            self.assertEqual(self.request(route,mobile=True,token=None)[0],200,route)


if __name__=='__main__':unittest.main()

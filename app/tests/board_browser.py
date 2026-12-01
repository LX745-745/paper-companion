"""Pinned-SSH access to the dedicated board browser; no camera frames fetched."""
from contextlib import contextmanager
from pathlib import Path
import json,select,shlex,socket,sys,threading
import websocket
sys.path.insert(0,str(Path(__file__).resolve().parents[4]))
from board_ssh import connect

@contextmanager
def browser():
    with connect() as client:
        code="import json,urllib.request;print(json.dumps(json.load(urllib.request.urlopen('http://127.0.0.1:9234/json'))))"
        _,out,err=client.exec_command('python3 -c '+shlex.quote(code),timeout=10)
        tabs=json.loads(out.read().decode())
        if out.channel.recv_exit_status():raise RuntimeError(err.read().decode())
        target=next(t for t in tabs if t.get('type')=='page' and t.get('url','').startswith('http://127.0.0.1:8060'))
        channel=client.get_transport().open_channel('direct-tcpip',('127.0.0.1',9234),('127.0.0.1',0))
        a,b=socket.socketpair();running=[True]
        def relay():
            try:
                while running[0]:
                    ready,_,_=select.select([b,channel],[],[],1)
                    for source in ready:
                        data=source.recv(65536)
                        if not data:return
                        (channel if source is b else b).sendall(data)
            finally:b.close();channel.close()
        worker=threading.Thread(target=relay,daemon=True);worker.start()
        ws=websocket.create_connection(target['webSocketDebuggerUrl'],socket=a,suppress_origin=True,timeout=15)
        ws.settimeout(15)
        seq=[0]
        def call(method,params=None):
            seq[0]+=1;ws.send(json.dumps({'id':seq[0],'method':method,'params':params or {}}))
            while True:
                r=json.loads(ws.recv())
                if r.get('id')==seq[0]:
                    if 'error' in r:raise RuntimeError(r['error'])
                    return r.get('result',{})
        def evaluate(code):
            r=call('Runtime.evaluate',{'expression':code,'returnByValue':True,'awaitPromise':True})
            if 'exceptionDetails' in r:raise RuntimeError(r['exceptionDetails'])
            return r.get('result',{}).get('value')
        try:yield client,call,evaluate
        finally:ws.close();a.close();running[0]=False;worker.join(timeout=2)

GEOMETRY="""(()=>{const page=document.querySelector('.camera-page:not([hidden])'),v=page.querySelector('video:not([hidden]),img:not([hidden])'),f=page.querySelector('.viewfinder');const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {viewport:[innerWidth,innerHeight],document:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],mode:document.body.dataset.mode,framing:document.body.dataset.framing,header:box(document.querySelector('header')),tabs:box(document.querySelector('.mode-tabs')),frame:box(f),feed:v?{id:v.id,width:v.videoWidth||v.naturalWidth,height:v.videoHeight||v.naturalHeight,box:box(v),fit:getComputedStyle(v).objectFit}:null}})()"""

if __name__=='__main__':
    with browser() as (_,_,evaluate):
        result=evaluate(GEOMETRY)
        print(json.dumps(result,ensure_ascii=False,indent=2))

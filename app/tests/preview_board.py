"""Local-only UI preview with a synthetic camera; never calls a real model/camera."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

WEB = Path(__file__).resolve().parents[1] / 'web'
SVG = '''<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 640 360">
<rect width="640" height="480" fill="#4a5058"/><path d="M0 360H640M100 0V480M540 0V480" stroke="#616872"/>
<path d="M100 415H540L490 480H150Z" fill="#aeaa9f"/><circle cx="320" cy="160" r="45" fill="#b6b9bf"/>
<path d="M230 345V255Q320 210 410 255V345Z" fill="#858c96"/>
<g stroke="#66ec98" stroke-width="4" fill="#ffe477"><path d="M320 160V250M260 250H380M260 250L215 325M380 250L425 325M260 250L270 345M380 250L370 345"/>
<circle cx="320" cy="160" r="5"/><circle cx="260" cy="250" r="5"/><circle cx="380" cy="250" r="5"/><circle cx="215" cy="325" r="5"/><circle cx="425" cy="325" r="5"/></g>
<text x="320" y="40" text-anchor="middle" fill="#dce5db" font-size="12">模拟相机 · 界面联调</text></svg>'''
FIXTURE = r'''
(function () {
  const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle='#4a5058'; ctx.fillRect(0,0,640,480);
  ctx.fillStyle='#aeaa9f'; ctx.fillRect(75,365,490,115);
  ctx.fillStyle='#b6b9bf'; ctx.beginPath(); ctx.arc(320,160,45,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#858c96'; ctx.fillRect(235,230,170,120);
  ctx.fillStyle='#dce5db'; ctx.font='12px sans-serif'; ctx.textAlign='center';
  ctx.fillText('模拟相机 · 界面联调',320,28);
  Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{
    const stream=canvas.captureStream(5);
    const refresh=setInterval(()=>ctx.fillRect(0,0,1,1),200);
    stream.getVideoTracks()[0].addEventListener('ended',()=>clearInterval(refresh));
    return stream;
  }}});
  const level=new URLSearchParams(location.search).get('level') || 'warning';
  let running=false;
  const pose=()=>({running,preview_token:running?'demo':null,frames:8,detected:8,usable:8,pose:[1,0,0],calibrated:true,
    deviations:['头部偏低'],adjust:level!=='gentle',deviation_seconds:level==='urgent'?12:level==='gentle'?1:4});
  const response=x=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}});
  const original=window.fetch.bind(window);
  window.fetch=async(url,options={})=>{
    if(url==='/api/state')return response({version:0,id:'demo',title:'英语翻译练习',direction:'英译汉',stage:'待采集',ai_enabled:true,call_usage:{used:0,limit:20}});
    if(url==='/api/pose/start'){running=true;return response(pose());}
    if(url==='/api/pose/stop'){running=false;return response(pose());}
    if(url==='/api/pose')return response(pose());
    if(url==='/api/observe')return response({id:'demo',posture:'adjust',activity:'writing'});
    if(url.indexOf('/api/')===0)return response({ok:true});
    return original(url,options);
  };
  const timeout=window.setTimeout;
  window.setTimeout=(callback,delay,...args)=>timeout(callback,delay===180000?1200:delay,...args);
}());
'''


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/':
            content = (WEB / 'board.html').read_text(encoding='utf-8').replace(
                '<script src="/board.js"', '<script src="/fixture.js"></script><script src="/board.js"')
            body, mime = content.encode(), 'text/html; charset=utf-8'
        elif path == '/fixture.js':
            body, mime = FIXTURE.encode(), 'application/javascript; charset=utf-8'
        elif path == '/api/pose/preview':
            body, mime = SVG.encode(), 'image/svg+xml'
        elif path in ('/board.js', '/style.css', '/board-ui.css', '/board-v3.css', '/brand.svg'):
            body = (WEB / path[1:]).read_bytes()
            mime = 'text/css' if path.endswith('.css') else 'image/svg+xml' if path.endswith('.svg') else 'application/javascript; charset=utf-8'
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', 8772), Handler).serve_forever()

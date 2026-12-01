"""Read-only real-board checks; screenshots use a generated, opaque placeholder."""
from pathlib import Path
import base64,hashlib,json,time
from board_browser import browser,GEOMETRY

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification';OUT.mkdir(exist_ok=True)
REMOTE='/home/pi/paper-companion-v2/'

def verify(client,call,evaluate):
    _,out,err=client.exec_command('systemctl --user is-active paper-companion-v2',timeout=10)
    report={'service':out.read().decode().strip(),'assets':[]}
    assert out.channel.recv_exit_status()==0,err.read().decode()
    with client.open_sftp() as ftp:
        for name in ['board_server.py','web/board.html','web/board.js','web/board-v3.css','web/brand.svg']:
            with ftp.open(REMOTE+name,'rb') as f:actual=hashlib.sha256(f.read()).hexdigest()
            report['assets'].append({'file':name,'sha256_match':hashlib.sha256((ROOT/name).read_bytes()).hexdigest()==actual})
    assert all(a['sha256_match'] for a in report['assets'])
    geometry=evaluate(GEOMETRY);report['browser']=geometry
    report['camera_error_visible']=evaluate('!document.getElementById("camera-error").hidden')
    report['layout']=evaluate('document.body.dataset.layout')
    assert geometry['viewport']==[800,1280],geometry
    assert geometry['document']==[800,1280],geometry
    assert not report['camera_error_visible'],report
    assert report['layout']=='proportional'
    feed=geometry['feed'];assert feed and feed['width']>0 and feed['height']>0,geometry
    assert feed['fit']=='contain',geometry
    assert abs(feed['box']['width']/feed['box']['height']-feed['width']/feed['height'])<.002,geometry
    assert abs(geometry['frame']['height']-feed['box']['height'])<1,geometry
    report['display_scale']=round(feed['box']['width']/feed['width'],4)
    report['added_vertical_bands_px']=round(geometry['frame']['height']-feed['box']['height'],3)
    try:
        # A fresh canvas preserves geometry. Never draw or read a camera frame.
        masked=evaluate("""(async()=>{const page=document.querySelector('.camera-page:not([hidden])'),frame=page.querySelector('.viewfinder');
        const feed=page.querySelector('video:not([hidden]),img:not([hidden])');
        const width=feed.videoWidth||feed.naturalWidth,height=feed.videoHeight||feed.naturalHeight;
        window.__paperUiMask=Array.from(document.querySelectorAll('.viewfinder video,.viewfinder img')).map(node=>({node,hidden:node.hidden}));
        window.__paperUiMask.forEach(r=>r.node.hidden=true);
        const canvas=document.createElement('canvas');canvas.id='paper-validation-mask';canvas.className='privacy-placeholder';canvas.width=width;canvas.height=height;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#eef0f3';ctx.fillRect(0,0,width,height);
        ctx.strokeStyle='#d9dde3';ctx.lineWidth=1;ctx.beginPath();for(let x=0;x<width;x+=80){ctx.moveTo(x,0);ctx.lineTo(x,height)}for(let y=0;y<height;y+=80){ctx.moveTo(0,y);ctx.lineTo(width,y)}ctx.stroke();
        ctx.fillStyle='#596170';ctx.textAlign='center';ctx.font=Math.round(width/36)+'px sans-serif';
        ctx.fillText('实机布局核验 · 相机画面已隐藏',width/2,height/2);ctx.font=Math.round(width/46)+'px sans-serif';ctx.fillText(width+' × '+height+' · 完整比例',width/2,height/2+width/20);
        frame.appendChild(canvas);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        return window.__paperUiMask.every(r=>getComputedStyle(r.node).display==='none')&&getComputedStyle(canvas).display!=='none'&&Math.abs(frame.getBoundingClientRect().height-canvas.getBoundingClientRect().height)<1})()""")
        assert masked,'Camera layers were not hidden; screenshot prohibited'
        time.sleep(.2)
        assert evaluate("window.__paperUiMask.every(r=>getComputedStyle(r.node).display==='none')")
        shot=call('Page.captureScreenshot',{'format':'png'})
        (OUT/'board-live-privacy-masked.png').write_bytes(base64.b64decode(shot['data']))
        report['camera_hidden_verified']=True
        report['screenshot']='Generated opaque placeholder; all video/img layers asserted display:none; original feed restored.'
    finally:
        evaluate("(()=>{const c=document.getElementById('paper-validation-mask');if(c)c.remove();(window.__paperUiMask||[]).forEach(r=>r.node.hidden=r.hidden);delete window.__paperUiMask;return true})()")
    (OUT/'board-install.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    return report

if __name__=='__main__':
    with browser() as (client,call,evaluate):
        print(json.dumps(verify(client,call,evaluate),ensure_ascii=False,indent=2))

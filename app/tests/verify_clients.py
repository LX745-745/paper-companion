"""真实浏览器驱动本地三端联调；临时数据库、替身模型、模拟板卡相机。"""
from pathlib import Path
from functools import partial
from http.server import ThreadingHTTPServer
import base64, json, os, secrets, subprocess, sys, tempfile, threading, time, urllib.request
import websocket
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import server, model
from pairing import DeviceRegistry
from preview_board import Handler as PreviewHandler

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification';OUT.mkdir(exist_ok=True)
tmp=tempfile.TemporaryDirectory(prefix='paper-clients-')
db=Path(tmp.name)/'test.sqlite3';server.initialize_database(db)
registry=DeviceRegistry();tokens={r:secrets.token_urlsafe(24) for r in ('desktop','board','mobile')}
old_key,old_query=model.KEY,model.query
SOURCE='Learning becomes more meaningful when we connect new ideas with everyday experience.'
ANSWER='当我们把新知识与日常经验联系起来时，学习会变得更有意义。'
def fake_query(system,*args):
    if system==model.TRANSCRIBE:r={'source':SOURCE,'answer':ANSWER,'note':'隔离联调中的模拟识别。'}
    elif system==model.REVIEW:r={'summary':'整体表达清晰，留意词语的具体含义。','items':[{'issue':'词义理解','original':'new ideas','student':'新知识','explain':'这里也可理解为新的想法，请结合语境判断。','suggested':'新想法','uncertain':True}]}
    else:r={'posture':'ok','activity':'writing','cue':'none'}
    return r,{'model':'local-test-double','tokens':1}
model.KEY='local-test-key';model.query=fake_query
servers=[]
for mobile in (False,True):
    s=ThreadingHTTPServer(('127.0.0.1',0),partial(server.Handler,database=db,tokens=tokens,registry=registry,mobile_only=mobile))
    servers.append(s)
servers.append(ThreadingHTTPServer(('127.0.0.1',0),PreviewHandler))
for s in servers:threading.Thread(target=s.serve_forever,daemon=True).start()
desktop,mobile,board=['http://127.0.0.1:'+str(s.server_port) for s in servers]
photo=Path(tmp.name)/'paper.jpg'
im=Image.new('RGB',(1000,1300),'#fffdf2');d=ImageDraw.Draw(im);f=ImageFont.truetype(r'C:\Windows\Fonts\msyh.ttc',26)
d.text((60,70),'PAPER COMPANION / 英语翻译练习',font=f,fill='#203c33')
for i,line in enumerate(['Learning becomes more meaningful','when we connect new ideas','with everyday experience.','','当我们把新知识与日常经验联系起来时，','学习会变得更有意义。']):d.text((60,180+i*70),line,font=f,fill='#203c33')
im.save(photo)
profile=Path(tmp.name)/'chrome'
PORT=9252
proc=subprocess.Popen([r'C:\Program Files\Google\Chrome\Application\chrome.exe','--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--autoplay-policy=no-user-gesture-required','--remote-debugging-address=127.0.0.1','--remote-debugging-port='+str(PORT),'--user-data-dir='+str(profile),'about:blank'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));ws=None;seq=0;errors=[];checks=[];shots=[]
def call(method,params=None):
    global seq
    seq+=1;ws.send(json.dumps({'id':seq,'method':method,'params':params or {}}))
    while True:
        r=json.loads(ws.recv())
        if r.get('method')=='Runtime.exceptionThrown':errors.append(r['params']['exceptionDetails'])
        if r.get('id')==seq:
            if 'error' in r:raise RuntimeError(r['error'])
            return r.get('result',{})
def js(code):
    r=call('Runtime.evaluate',{'expression':code,'awaitPromise':True,'returnByValue':True})
    if 'exceptionDetails' in r:raise RuntimeError(r['exceptionDetails'])
    return r.get('result',{}).get('value')
def until(code,timeout=10):
    end=time.time()+timeout
    while time.time()<end:
        if js(code):return
        time.sleep(.1)
    details=js("({page:document.body.dataset.page,message:document.getElementById('message')&&document.getElementById('message').textContent,edit:document.getElementById('edit-state')&&document.getElementById('edit-state').textContent,connection:document.getElementById('connection')&&document.getElementById('connection').textContent,actions:[...document.querySelectorAll('[data-action]')].map(e=>({action:e.dataset.action,disabled:e.disabled}))})")
    print('TIMEOUT DETAILS',json.dumps(details,ensure_ascii=False),flush=True)
    (OUT/'browser-failure.png').write_bytes(base64.b64decode(call('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})['data']))
    raise AssertionError('Timed out: '+code)
def go(url,width=1440,height=1000):
    call('Emulation.setDeviceMetricsOverride',{'width':width,'height':height,'deviceScaleFactor':1,'mobile':False})
    call('Page.navigate',{'url':url});until('document.readyState==="complete"');time.sleep(.2)
def click(selector):js('document.querySelector('+json.dumps(selector)+').click()')
def fill(selector,value):js('(()=>{const e=document.querySelector('+json.dumps(selector)+');e.value='+json.dumps(value)+';e.dispatchEvent(new Event("input",{bubbles:true}));})()')
def capture(name):
    js('(async()=>{await document.fonts.ready;return true})()')
    metrics=js('({viewport:[innerWidth,innerHeight],documentWidth:document.documentElement.scrollWidth,broken:[...document.images].filter(e=>e.getBoundingClientRect().width&&(!e.complete||!e.naturalWidth)).map(e=>e.alt)})')
    assert metrics['documentWidth']<=metrics['viewport'][0],(name,metrics)
    assert not metrics['broken'],(name,metrics)
    (OUT/(name+'.png')).write_bytes(base64.b64decode(call('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})['data']))
    shots.append({'name':name,**metrics})
def check(name,condition=True):
    checks.append({'name':name,'passed':bool(condition)});assert condition,name;print('PASS',name,flush=True)
def proportional_feed(id):
    return js("""(()=>{const v=document.getElementById(%s),f=v.parentNode,r=v.getBoundingClientRect(),b=f.getBoundingClientRect();
    const w=v.videoWidth||v.naturalWidth,h=v.videoHeight||v.naturalHeight;
    return w>0&&h>0&&getComputedStyle(v).objectFit==='contain'&&Math.abs(r.width/r.height-w/h)<.002&&Math.abs(b.height-r.height)<1&&r.width<=w*1.25+1})()"""%json.dumps(id))
try:
    for _ in range(40):
        if proc.poll() is not None:raise RuntimeError('Renderer exited')
        try:tabs=json.loads(opener.open(f'http://127.0.0.1:{PORT}/json',timeout=1).read());break
        except Exception:time.sleep(.1)
    else:raise RuntimeError('Renderer unavailable')
    ws=websocket.create_connection(next(t for t in tabs if t.get('type')=='page')['webSocketDebuggerUrl'],timeout=20,suppress_origin=True)
    call('Page.enable');call('Runtime.enable')
    go(desktop+'/desktop?page=create');until('!!document.getElementById("connection")&&document.getElementById("connection").textContent.includes("在线")')
    fill('#taskname','跨端联调 · 日常经验与学习');click('#create button')
    until('document.body.dataset.page==="photos"&&document.getElementById("title").textContent.includes("跨端")')
    check('电脑真实创建任务并进入纸面采集')
    doc=call('DOM.getDocument')['root']['nodeId'];file=call('DOM.querySelector',{'nodeId':doc,'selector':'#photo'})['nodeId']
    call('DOM.setFileInputFiles',{'nodeId':file,'files':[str(photo)]})
    until('!document.getElementById("upload").disabled');click('#upload')
    until('document.getElementById("images").textContent.includes("题面")')
    check('照片上传、替身识别、保存并展示照片')
    js('PaperWorkspace.show("transcript",true)');until('document.getElementById("source").value.length>0')
    fill('#answer',ANSWER);click('#edit [data-panel=transcript] .bottom-actions .primary')
    until('!document.getElementById("grade").disabled')
    check('人工校对保存后允许批改')
    capture('web-01-转录核对')
    click('#grade');until('document.getElementById("findings").textContent.includes("待人工核查")')
    check('批改建议保留输入引用与待人工核查')
    capture('web-02-批改建议')
    js('PaperWorkspace.show("revision",true)');fill('#revision','联调订正：'+ANSWER);click('#edit [data-panel=revision] button.primary')
    until('document.getElementById("summary").textContent.includes("已订正")')
    check('电脑保存本人订正')
    js('PaperWorkspace.show("home",true)');capture('web-03-学习工作台')
    js('PaperWorkspace.show("settings",true)');click('#pair-issue');until('!!document.querySelector(".pair-number")')
    code=js('document.querySelector(".pair-number").textContent');capture('web-04-设备与模型')
    go(mobile+'/mobile',390,844);until('!!document.getElementById("pair-form")');capture('mobile-01-配对')
    fill('#code',code);fill('#device','隔离联调手机');js('document.getElementById("pair-form").requestSubmit()')
    until('document.getElementById("pair-status").textContent.includes("已发出")')
    pending=registry.status()['pending'];assert len(pending)==1;registry.decide(pending[0]['id'],True)
    until('!!document.querySelector(".mobile-task")')
    check('手机申请配对，电脑确认后进入同一任务')
    capture('mobile-02-今日')
    click('[data-page=task]');click('[data-page=transcript]');until('!!document.getElementById("answer")')
    fill('#answer','手机核对：'+ANSWER);click('[data-action=save]')
    until('document.getElementById("edit-state").textContent.includes("已保存")')
    check('手机编辑同步并保持任务版本保护')
    capture('mobile-03-文字核对')
    go(desktop+'/desktop?page=transcript');until('document.getElementById("answer")&&document.getElementById("answer").value.includes("手机核对")')
    check('电脑读取手机保存的同一份译文')
    fill('#answer','未保存编辑');
    # 直接用手机会话再次写入，模拟另一端并发；不把凭证输出到报告。
    token_hash=next(iter(registry.devices));device_id=registry.devices[token_hash]['id']
    with server.closing(server.sqlite3.connect(db)) as conn:
        data=json.loads(conn.execute('SELECT data FROM task').fetchone()[0]);data['version']+=1;data['answer']='服务端并发更新';conn.execute('UPDATE task SET data=?',(json.dumps(data),));conn.commit()
    time.sleep(2.2)
    check('轮询没有覆盖未保存输入',js('document.getElementById("answer").value==="未保存编辑"'))
    js('setTimeout(()=>document.getElementById("reload").click(),0);true')
    time.sleep(.15);call('Page.handleJavaScriptDialog',{'accept':True})
    until('document.getElementById("answer").value==="服务端并发更新"')
    check('用户确认后可载入服务端新稿')
    go(desktop+'/desktop?page=records');until('!!document.getElementById("records-empty")&&!document.getElementById("records-empty").hidden')
    capture('web-05-今日记录')
    go(board+'/',800,1280);until('!!document.getElementById("person-camera")&&!document.getElementById("person-camera").hidden')
    until('document.getElementById("person-camera").videoWidth>0')
    check('板卡4:3预览按原始比例收缩面板，无黑色留边',proportional_feed('person-camera'))
    # Simulate the old layout, then migrate without replacing a camera or handler.
    js("""(()=>{window.__priorFeed=document.getElementById('person-camera');window.__priorStream=__priorFeed.srcObject;
    window.__priorCalibrate=document.getElementById('pose-calibrate').onclick;
    [['normal-notice','vision'],['pose-calibrate','pose-panel'],['posture-notice','pose-panel'],['paper-task-empty','paper'],['paper-notice','paper']].forEach(pair=>document.querySelector('#'+pair[1]+' .viewfinder').appendChild(document.getElementById(pair[0])));
    ['normal-details','posture-details','paper-details','board-task-summary'].forEach(id=>document.getElementById(id).remove());
    const s=document.createElement('script');s.src='/board.js?hot-layout-test';document.head.appendChild(s);return true})()""")
    until('!!document.getElementById("board-task-summary")')
    check('在线布局迁移保留原相机对象、媒体流与基准回调',js('document.getElementById("person-camera")===__priorFeed&&__priorFeed.srcObject===__priorStream&&__priorStream.active&&document.getElementById("pose-calibrate").onclick===__priorCalibrate') and proportional_feed('person-camera'))
    capture('board-01-正常模式')
    click('#posture');until('!!document.getElementById("pose-preview")&&!document.getElementById("pose-preview").hidden')
    until('document.getElementById("posture-message").textContent.includes("调整")')
    check('坐姿画面完整，基准与提醒均在画面外',proportional_feed('pose-preview') and js('document.getElementById("pose-calibrate").getBoundingClientRect().top>=document.getElementById("pose-preview").getBoundingClientRect().bottom && document.getElementById("posture-notice").getBoundingClientRect().top>=document.getElementById("pose-preview").getBoundingClientRect().bottom'))
    capture('board-02-坐姿纠正')
    js('document.getElementById("cloud-status").hidden=false;document.getElementById("cloud-status-message").textContent="电脑未连接，云端观察已暂停。本地坐姿仍可使用。";true')
    check('离线提示不会产生边距折叠与多余滚动条',js('document.documentElement.scrollWidth===800&&document.documentElement.scrollHeight===1280'))
    js('document.getElementById("cloud-status").hidden=true;true')
    click('#settings-toggle');capture('board-03-设置')
    click('#review');until('!document.getElementById("snap").disabled&&document.getElementById("camera").videoWidth>0&&document.getElementById("camera").readyState>=2');capture('board-04-拍照批改')
    click('#snap');until('!document.getElementById("preview").hidden');capture('board-05-确认照片')
    until('document.getElementById("preview").naturalWidth>0')
    check('确认照片完整显示，尺寸保持相机原图',proportional_feed('preview') and js('document.getElementById("preview").naturalWidth===document.getElementById("camera").videoWidth && document.getElementById("preview").naturalHeight===document.getElementById("camera").videoHeight'))
    check('板卡三模式与纸面重拍界面无脚本错误')
    check('所有页面无未处理 JavaScript 异常',not errors)
    failure=OUT/'browser-failure.png'
    if failure.exists():failure.unlink()
    print('BROWSER COMPLETE',len(checks),'checks,',len(shots),'screenshots',flush=True)
except Exception:
    raise
finally:
    # 保存部分进度，出错时仍可定位具体检查。
    (OUT/'browser-checks.json').write_text(json.dumps({'checks':checks,'screenshots':shots,'runtime_errors':errors},ensure_ascii=False,indent=2),encoding='utf-8')
    if ws:
        try:call('Page.handleJavaScriptDialog',{'accept':True})
        except Exception:pass
        try:call('Browser.close')
        except Exception:pass
        ws.close()
    try:proc.wait(timeout=5)
    except subprocess.TimeoutExpired:proc.terminate()
    for s in servers:s.shutdown();s.server_close()
    model.KEY,model.query=old_key,old_query
    try:tmp.cleanup()
    except PermissionError:pass

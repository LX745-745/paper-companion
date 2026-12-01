"""Hot-update static board UI without restarting the camera, service, or page."""
from pathlib import Path
import hashlib,json,time
from board_browser import browser,GEOMETRY
from verify_board_install import verify

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification';OUT.mkdir(exist_ok=True)
REMOTE='/home/pi/paper-companion-v2'
FILES=['web/board.html','web/board.js','web/board-v3.css']

def pose_state(evaluate):
    result=evaluate('(async()=>{const r=await fetch("/api/pose");if(!r.ok)throw Error("Pose state unavailable");return r.json()})()')
    return {'running':bool(result.get('running')),'calibrated':bool(result.get('calibrated')),
        'calibrating':bool(result.get('calibrating')),'frames':result.get('frames',0),
        'stream_hash':hashlib.sha256(str(result.get('preview_token')).encode()).hexdigest()}

def service_pid(client):
    _,out,err=client.exec_command('systemctl --user show paper-companion-v2 --property=MainPID --value',timeout=10)
    value=out.read().decode().strip()
    assert out.channel.recv_exit_status()==0,err.read().decode()
    return value

if __name__=='__main__':
    stamp=time.strftime('%Y%m%d-%H%M%S')
    with browser() as (client,call,evaluate):
        print('Pinned SSH and board browser connected',flush=True)
        before=evaluate(GEOMETRY);pose_before=pose_state(evaluate);pid_before=service_pid(client)
        evaluate("(()=>{const p=document.querySelector('.camera-page:not([hidden])'),f=p.querySelector('video:not([hidden]),img:not([hidden])');window.__paperLayoutBefore={feed:f,source:f.srcObject||f.getAttribute('src'),calibrate:document.getElementById('pose-calibrate').onclick};return true})()")
        backup=REMOTE+'/ui-backup-proportional-'+stamp
        with client.open_sftp() as ftp:
            ftp.mkdir(backup,mode=0o700);ftp.mkdir(backup+'/web',mode=0o700)
            for name in FILES:
                with ftp.open(REMOTE+'/'+name,'rb') as source:previous=source.read()
                with ftp.open(backup+'/'+name,'wb') as dest:dest.write(previous)
                temporary=REMOTE+'/'+name+'.layout-new'
                ftp.put(str(ROOT/name),temporary)
                with ftp.open(temporary,'rb') as check:assert hashlib.sha256(check.read()).digest()==hashlib.sha256((ROOT/name).read_bytes()).digest(),name
                ftp.posix_rename(temporary,REMOTE+'/'+name)
        print('Three UI assets updated; camera controller retained',flush=True)
        # Older controllers predate this marker; keep the existing one running.
        evaluate('window.__paperBoardControllerStarted=true;true')
        loaded=evaluate("""(async()=>{const link=document.querySelector('link[rel=stylesheet]');
        link.href='/board-v3.css?layout=%s';
        await new Promise((resolve,reject)=>{const deadline=Date.now()+8000;function ready(){if(link.sheet&&link.sheet.href===link.href)return resolve();if(Date.now()>deadline)return reject(Error('Stylesheet failed'));setTimeout(ready,50)}ready()});
        await new Promise((resolve,reject)=>{const s=document.createElement('script');s.onload=resolve;s.onerror=()=>reject(Error('Layout script failed'));s.src='/board.js?layout=%s';document.head.appendChild(s)});
        return !!window.PaperBoardLayout&&document.body.dataset.layout==='proportional'})()"""%(stamp,stamp))
        assert loaded
        time.sleep(.6)
        preserved=evaluate("(()=>{const prior=window.__paperLayoutBefore,f=document.getElementById(prior.feed.id);return {sameFeed:f===prior.feed,sameSource:(f.srcObject||f.getAttribute('src'))===prior.source,sameCalibrateHandler:document.getElementById('pose-calibrate').onclick===prior.calibrate}})()")
        after=evaluate(GEOMETRY);pose_after=pose_state(evaluate);pid_after=service_pid(client)
        assert all(preserved.values()),preserved
        assert before['mode']==after['mode'],(before['mode'],after['mode'])
        assert pid_before==pid_after
        assert pose_before['stream_hash']==pose_after['stream_hash']
        assert pose_before['running']==pose_after['running']
        if pose_before['calibrated']:assert pose_after['calibrated']
        if pose_before['running']:assert pose_after['frames']>=pose_before['frames']
        previous=OUT/'proportional-deployment.json'
        initial=json.loads(previous.read_text(encoding='utf-8')) if previous.exists() else {}
        report={'updated_files':FILES,'remote_backup':backup,'initial_before':initial.get('initial_before',initial.get('before',before)),
            'before':before,'after':after,'preserved':preserved,
            'same_service_pid':True,'same_pose_stream':True,'pose_before':pose_before,'pose_after':pose_after,
            'service_restarted':False,'page_reloaded':False,'camera_restarted':False}
        (OUT/'proportional-deployment.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(report,ensure_ascii=False,indent=2))
        installed=verify(client,call,evaluate)
        print(json.dumps(installed,ensure_ascii=False,indent=2))

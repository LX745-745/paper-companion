"""Deploy and exercise the close button on the dedicated board kiosk."""
from pathlib import Path
import argparse,hashlib,json,os,shlex,socket,sys,time
from paramiko import SSHException
import board_browser
from board_browser import browser,GEOMETRY
from verify_board_install import verify
sys.path.insert(0,str(Path(__file__).resolve().parents[4]))
from board_ssh import connect as ssh_connect

ROOT=Path(__file__).resolve().parents[1]
REMOTE='/home/pi/paper-companion-v2'
FILES=['board_server.py','board_refresh.py','web/board.html','web/board.js','web/board-v3.css']

def connect():
    for attempt in range(3):
        try:
            client=ssh_connect()
            # Reuse this verified peer across reconnects; mDNS is intermittent.
            os.environ['BOARD_HOST']=client.get_transport().getpeername()[0]
            return client
        except (socket.gaierror,ConnectionResetError,TimeoutError):
            if attempt==2:raise
            time.sleep(1)
        except SSHException as error:
            if 'Error reading SSH protocol banner' not in str(error) or attempt==2:raise
            time.sleep(1)

board_browser.connect=connect

def run(client,command):
    _,out,err=client.exec_command(command,timeout=20)
    value=out.read().decode();error=err.read().decode()
    if out.channel.recv_exit_status():raise RuntimeError(error or value)
    return value.strip()

def tabs(client):
    code="import json,urllib.request;from urllib.error import URLError;\ntry: print(json.dumps(json.load(urllib.request.urlopen('http://127.0.0.1:9234/json',timeout=2))))\nexcept URLError:print('[]')"
    return json.loads(run(client,'python3 -c '+shlex.quote(code)))

def wait_kiosk(client,open):
    for _ in range(30):
        found=any(t.get('type')=='page' and t.get('url','').startswith('http://127.0.0.1:8060') for t in tabs(client))
        if found==open:return
        time.sleep(.3)
    raise RuntimeError('Dedicated kiosk state did not change as expected')

def launch(client):
    run(client,'nohup '+REMOTE+'/board-launch.sh </dev/null >'+REMOTE+'/kiosk.log 2>&1 &')
    wait_kiosk(client,True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--verify-only',action='store_true')
    args=parser.parse_args()
    report={'date':'2026-11-13','files':FILES,'cloud_model_started':False}
    with connect() as client:
        if not args.verify_only:
            backup=REMOTE+'/ui-backup-close-'+time.strftime('%Y%m%d-%H%M%S')
            with client.open_sftp() as ftp:
                ftp.mkdir(backup,mode=0o700);ftp.mkdir(backup+'/web',mode=0o700)
                for name in FILES:
                    with ftp.open(REMOTE+'/'+name,'rb') as f:previous=f.read()
                    with ftp.open(backup+'/'+name,'wb') as f:f.write(previous)
                    temporary=REMOTE+'/'+name+'.close-new'
                    ftp.put(str(ROOT/name),temporary)
                    with ftp.open(temporary,'rb') as f:assert hashlib.sha256(f.read()).digest()==hashlib.sha256((ROOT/name).read_bytes()).digest()
                    ftp.posix_rename(temporary,REMOTE+'/'+name)
            report['remote_backup']=backup
            print('UI and close endpoint deployed',flush=True)
            run(client,'python3 '+REMOTE+'/board_refresh.py')
            run(client,'systemctl --user restart paper-companion-v2')
        else:
            report['remote_backup']=run(client,'ls -dt '+REMOTE+'/ui-backup-close-*').splitlines()[0]
        launch(client)
    with browser() as (client,_,evaluate):
        for _ in range(40):
            ready=evaluate("document.readyState==='complete'&&!!document.getElementById('app-close')&&document.getElementById('person-camera').videoWidth>0")
            if ready:break
            time.sleep(.25)
        assert ready,'Kiosk or camera not ready'
        report['button']=evaluate("(()=>{const b=document.getElementById('app-close'),r=b.getBoundingClientRect();return {text:b.textContent,label:b.getAttribute('aria-label'),box:[r.x,r.y,r.width,r.height],visible:r.width>0&&r.height>=60}})()")
        assert report['button']['visible']
        report['geometry_before_close']=evaluate(GEOMETRY)
        evaluate("document.getElementById('app-close').click();true")
        wait_kiosk(client,False)
        report['close_returned_to_desktop']=True
        code="import json,urllib.request;r=json.load(urllib.request.urlopen('http://127.0.0.1:8060/api/pose'));print(json.dumps({'running':r.get('running')}))"
        report['after_close_pose']=json.loads(run(client,'python3 -c '+shlex.quote(code)))
        assert not report['after_close_pose']['running']
        report['service_after_close']=run(client,'systemctl --user is-active paper-companion-v2')
        # Restore the previously open UI after the real close interaction check.
        launch(client)
    with browser() as (client,call,evaluate):
        for _ in range(40):
            ready=evaluate("document.readyState==='complete'&&document.getElementById('person-camera').videoWidth>0")
            if ready:break
            time.sleep(.25)
        assert ready
        report['restored_ui']=True
        verify(client,call,evaluate)
    target=ROOT/'verification'/'board-close-2026-11-13.json'
    target.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False,indent=2),flush=True)

if __name__=='__main__':main()

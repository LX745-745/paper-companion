"""只更新板卡 UI 与静态路由，沿用现有隧道、模型和设备配置。"""
from pathlib import Path
import hashlib,json,sys,time
sys.path.insert(0,str(Path(__file__).resolve().parents[4]))
from board_ssh import connect

root=Path(__file__).resolve().parents[1]
remote='/home/pi/paper-companion-v2'
files=['board_server.py','web/board.html','web/board.js','web/board-v3.css']
evidence=root/'verification'
old=evidence/'board-install.json'
if old.exists() and not (evidence/'before-neutral-board.json').exists():
    (evidence/'before-neutral-board.json').write_bytes(old.read_bytes())
oldshot=evidence/'board-live-privacy-masked.png'
if oldshot.exists() and not (evidence/'board-before-neutral-masked.png').exists():
    (evidence/'board-before-neutral-masked.png').write_bytes(oldshot.read_bytes())
with connect() as client:
    backup=remote+'/ui-backup-'+time.strftime('%Y%m%d-%H%M%S')
    with client.open_sftp() as ftp:
        ftp.mkdir(backup,mode=0o700)
        ftp.mkdir(backup+'/web',mode=0o700)
        for name in files:
            source=root/name
            try:
                with ftp.open(remote+'/'+name,'rb') as current:
                    previous=current.read()
                with ftp.open(backup+'/'+name,'wb') as dest:dest.write(previous)
            except FileNotFoundError:pass
            temporary=remote+'/'+name+'.ui-new'
            ftp.put(str(source),temporary)
            with ftp.open(temporary,'rb') as check:
                assert hashlib.sha256(check.read()).digest()==hashlib.sha256(source.read_bytes()).digest(),name
            ftp.posix_rename(temporary,remote+'/'+name)
    for command in ['systemctl --user restart paper-companion-v2',
                    'python3 '+remote+'/board_refresh.py',
                    'nohup '+remote+'/board-launch.sh </dev/null >'+remote+'/ui-refresh.log 2>&1 &']:
        _,out,err=client.exec_command(command,timeout=30)
        text=out.read().decode();error=err.read().decode()
        if out.channel.recv_exit_status():raise RuntimeError(error or text)
    report={'updated_files':files,'remote_backup':backup,'model_rebuilt':False,'tunnel_replaced':False,'desktop_restarted':False}
    (evidence/'ui-deployment.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False,indent=2))

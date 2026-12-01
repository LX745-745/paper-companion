"""启动本机工作台，可显式启用独立手机入口；不打开相机、不调用模型。"""
from pathlib import Path
import argparse, json, os, secrets, socket, sqlite3, subprocess, sys, time, urllib.request

ROOT=Path(__file__).resolve().parent
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def health(port):
    try:
        with opener.open('http://127.0.0.1:{}/api/health'.format(port),timeout=1) as r:
            return json.load(r)
    except OSError:return None
def occupied(port):
    try:
        with socket.create_connection(('127.0.0.1',port),timeout=.3):return True
    except OSError:return False
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--mobile',action='store_true',help='启用局域网手机入口 8771')
    args=parser.parse_args()
    running=health(8770)
    if running and running.get('version')=='three-client-ui-2026-11-08':
        print('电脑服务已经运行：http://127.0.0.1:8770/desktop')
        if args.mobile and not health(8771):
            raise SystemExit('现有电脑服务没有开启手机入口。请在原终端停止后，用本启动脚本重新启动；不会自动终止已有进程。')
        return
    if occupied(8770) or args.mobile and occupied(8771):
        raise SystemExit('8770 或 8771 已被其他进程占用，请先确认占用来源。不会终止未知进程。')
    runtime=ROOT/'runtime';runtime.mkdir(exist_ok=True)
    database=ROOT/'companion.sqlite3'
    if database.exists():
        backups=ROOT/'backups';backups.mkdir(exist_ok=True)
        target=backups/('before-runtime-'+time.strftime('%Y%m%d-%H%M%S')+'.sqlite3')
        with sqlite3.connect(database.as_uri()+'?mode=ro',uri=True) as source,sqlite3.connect(target) as dest:source.backup(dest)
    cmd=[sys.executable,str(ROOT/'server.py'),'--port','8770']
    if args.mobile:cmd+=['--mobile-bind','0.0.0.0','--mobile-port','8771']
    env=os.environ.copy();env['PAPER_DESKTOP_TOKEN']=secrets.token_urlsafe(24)
    # 只使用正常应用支持的 Key 环境变量，不寻找其他应用凭证。
    log=runtime/('desktop-'+time.strftime('%Y%m%d-%H%M%S')+'.log')
    with log.open('ab') as output:
        flags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0
        worker=subprocess.Popen(cmd,cwd=ROOT,env=env,stdin=subprocess.DEVNULL,stdout=output,stderr=output,creationflags=flags)
    for _ in range(60):
        if worker.poll() is not None:raise SystemExit('服务启动失败，请检查 '+str(log))
        if health(8770) and (not args.mobile or health(8771)):break
        time.sleep(.1)
    else:raise SystemExit('服务未在预期时间内就绪，请检查 '+str(log))
    (runtime/'service.json').write_text(json.dumps({'pid':worker.pid,'port':8770,'mobile':args.mobile,'log':str(log)},ensure_ascii=False,indent=2),encoding='utf-8')
    print('电脑工作台：http://127.0.0.1:8770/desktop')
    if args.mobile:
        addresses=sorted({ip for ip in socket.gethostbyname_ex(socket.gethostname())[2] if not ip.startswith('127.')})
        for address in addresses:print('手机浏览器：http://{}:8771/mobile'.format(address))
        print('小程序填入同一服务地址；正式版使用已配置的 HTTPS 合法域名。')
    print('相机未开启，云端未调用。板卡接续请在终端运行：python run_board.py --attach')
if __name__=='__main__':main()

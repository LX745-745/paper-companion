"""Start the laptop service and connect the board over pinned SSH."""
import argparse
import getpass
import json
import os
from pathlib import Path
import re
import secrets
import select
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from urllib.request import Request, urlopen, build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parents[2]))
from board_ssh import connect

LAPTOP = 8770
REMOTE = '/home/pi/paper-companion-v2'
SERVICE = 'paper-companion-v2'


def run(client, command, timeout=20):
    _, out, err = client.exec_command(command, timeout=timeout)
    output = out.read().decode()
    error = err.read().decode()
    if out.channel.recv_exit_status():
        raise RuntimeError(error or output or '板卡命令失败')
    return output


def forward(channel):
    try:
        with socket.create_connection(('127.0.0.1', LAPTOP), timeout=5) as target:
            target.settimeout(None)
            while True:
                ready, _, _ = select.select([target, channel], [], [], 60)
                if target in ready:
                    data = target.recv(65536)
                    if not data:
                        break
                    channel.sendall(data)
                if channel in ready:
                    data = channel.recv(65536)
                    if not data:
                        break
                    target.sendall(data)
    except OSError:
        pass
    finally:
        channel.close()


def install(client, port, board_token):
    run(client, 'install -d -m 700 ' + REMOTE + '/web && mkdir -p ~/.config/systemd/user ~/.config/autostart ~/Desktop')
    service = ('[Unit]\nDescription=Paper Companion screen service\n'
               '[Service]\nExecStart=/usr/bin/python3 ' + REMOTE + '/board_server.py\n'
               'Restart=on-failure\n[Install]\nWantedBy=default.target\n')
    desktop = ('[Desktop Entry]\nType=Application\nName=纸屏学伴\n'
               'Exec=' + REMOTE + '/board-launch.sh\nTerminal=false\nIcon=accessories-dictionary\n')
    with client.open_sftp() as ftp:
        for name in ('board_server.py', 'local_pose.py', 'board_refresh.py', 'board-launch.sh', 'web/board.html', 'web/board.js',
                     'web/style.css', 'web/board-ui.css', 'web/board-v3.css', 'web/brand.svg', 'web/idle.webm', 'web/dsh-pet-LICENSE.txt'):
            ftp.put(str(ROOT / name), REMOTE + '/' + name)
        for path, contents, mode in (
            (REMOTE + '/board-config.json', json.dumps({'port': port, 'token': board_token}), 0o600),
            ('/home/pi/.config/systemd/user/' + SERVICE + '.service', service, 0o644),
            ('/home/pi/Desktop/' + SERVICE + '.desktop', desktop, 0o755),
            ('/home/pi/.config/autostart/' + SERVICE + '.desktop',
             desktop.replace('/board-launch.sh\n', '/board-launch.sh --autostart\n'), 0o644),
        ):
            with ftp.open(path, 'w') as file:
                file.write(contents.encode())
            ftp.chmod(path, mode)
        ftp.chmod(REMOTE + '/board-launch.sh', 0o755)
    run(client, 'systemctl --user daemon-reload && systemctl --user enable ' + SERVICE
        + ' && systemctl --user restart ' + SERVICE)
    # The existing kiosk holds the launch lock. Restart only this app's browser
    # so deployed HTML/JS is loaded instead of leaving the previous page running.
    run(client, 'python3 ' + REMOTE + '/board_refresh.py')
    run(client, 'nohup ' + REMOTE + '/board-launch.sh </dev/null >' + REMOTE + '/kiosk.log 2>&1 &')


def update_pose(client):
    root = '/home/pi/paper-pose-bench'
    with client.open_sftp() as ftp:
        ftp.put(str(ROOT / 'pose_bench.cpp'), root + '/pose_bench.cpp')
        ftp.put(str(ROOT / 'pose_geometry.h'), root + '/pose_geometry.h')
    run(client, 'cd ' + root + ' && g++ -std=c++11 -O3 pose_bench.cpp '
        '-Iinstall/include/ncnn -I/usr/local/include/opencv4 -Linstall/lib -L/usr/local/lib '
        '-lopencv_videoio -lopencv_imgcodecs -lopencv_imgproc -lopencv_core -lncnn '
        '-fopenmp -pthread -o pose_live.new && mv -f -- pose_live.new pose_live', timeout=240)


def existing_tokens():
    base = 'http://127.0.0.1:' + str(LAPTOP)
    local = build_opener(ProxyHandler({}))
    with local.open(base + '/desktop', timeout=3) as response:
        page = response.read().decode()
    match = re.search(r'name="paper-desktop-session" content="([^"]+)"', page)
    if not match:
        raise RuntimeError('本机工作台未提供桌面会话，无法接续')
    desktop = match.group(1)
    request = Request(base + '/api/links', headers={'Authorization': 'Bearer ' + desktop})
    with local.open(request, timeout=3) as response:
        links = json.load(response)
    return desktop, links['board'].split('#', 1)[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--open-web', action='store_true')
    parser.add_argument('--attach', action='store_true', help='接续已运行的本机服务，保留内存 API Key')
    parser.add_argument('--update-pose', action='store_true', help='在已有原生依赖的板卡上重编译姿态程序')
    parser.add_argument('--configure-model', action='store_true',
                        help='在本机终端临时输入模型服务 API Key')
    args = parser.parse_args()
    if args.attach and args.configure_model:
        parser.error('--attach 时请在现有工作台配置模型')
    desktop_token = secrets.token_urlsafe(24)
    board_token = secrets.token_urlsafe(24)
    if args.attach:
        desktop_token, board_token = existing_tokens()
    env = os.environ.copy()
    env.pop('BOARD_PASSWORD', None)
    if args.configure_model:
        key = getpass.getpass('模型服务 API Key: ').strip()
        if not key:
            parser.error('未输入模型服务 API Key')
        env['OPENAI_API_KEY'] = key
    env.update(PAPER_DESKTOP_TOKEN=desktop_token, PAPER_BOARD_TOKEN=board_token)
    with connect() as client:
        transport = client.get_transport()
        transport.set_keepalive(15)
        port = transport.request_port_forward('127.0.0.1', 0)
        worker = log = None
        try:
            if not args.attach:
                log = (ROOT / 'service.log').open('w', encoding='utf-8')
                worker = subprocess.Popen([sys.executable, str(ROOT / 'server.py'), '--port', str(LAPTOP)],
                                          env=env, stdout=log, stderr=log)
                for _ in range(50):
                    if worker.poll() is not None:
                        raise RuntimeError('笔记本服务启动失败，请查看 service.log')
                    try:
                        with socket.create_connection(('127.0.0.1', LAPTOP), timeout=0.2):
                            break
                    except OSError:
                        time.sleep(0.1)
                else:
                    raise RuntimeError('笔记本服务启动超时')
            if args.update_pose:
                update_pose(client)
            install(client, port, board_token)
            if args.open_web:
                webbrowser.open('http://127.0.0.1:{}/desktop'.format(LAPTOP))
            print('Board kiosk connected to laptop service', flush=True)
            while transport.is_active() and (worker is None or worker.poll() is None):
                channel = transport.accept(2)
                if channel is not None:
                    threading.Thread(target=forward, args=(channel,), daemon=True).start()
        finally:
            if worker is not None and worker.poll() is None:
                worker.terminate()
                worker.wait(timeout=5)
            if log is not None:
                log.close()


if __name__ == '__main__':
    main()

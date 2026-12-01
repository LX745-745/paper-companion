"""Reload only this application's dedicated Linux kiosk after deployment."""
from pathlib import Path
import os
import signal
import time

PROFILE = b'--user-data-dir=/home/pi/.config/paper-companion-v2-browser'


def is_kiosk_browser(commandline, executable):
    # Chromium on this board rewrites argv into one space-separated title.
    # Accept both that form and the normal NUL-separated /proc representation.
    args = commandline.replace(b'\0', b' ').split()
    return (Path(executable).name in ('chromium', 'chromium-browser')
            and PROFILE in args and not any(arg.startswith(b'--type=') for arg in args))


def refresh():
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():
            continue
        try:
            if is_kiosk_browser((entry / 'cmdline').read_bytes(), str((entry / 'exe').resolve())):
                os.kill(int(entry.name), signal.SIGTERM)
        except (OSError, ValueError):
            pass
    import fcntl
    with (Path(__file__).parent / 'kiosk.lock').open('a') as lock:
        for _ in range(40):
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(lock, fcntl.LOCK_UN)
                return
            except BlockingIOError:
                time.sleep(0.1)
    raise RuntimeError('专用浏览器尚未退出，界面未刷新。')


if __name__ == '__main__':
    refresh()

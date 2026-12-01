"""Manage the board's local camera and YOLO process."""
import json
from pathlib import Path
import secrets
from statistics import median
import subprocess
import threading
import time


class LocalPose:
    def __init__(self):
        self.root = Path.home() / 'paper-pose-bench'
        self.lock = threading.Lock()
        self.preview_ready = threading.Condition(self.lock)
        self.preview_token = None
        self.preview_jpeg = None
        self.raw_jpeg = None
        self.raw_at = 0
        self.preview_sequence = 0
        self.process = None
        self.lease = 0
        self.latest = {}
        self.error = ''
        self.baseline = None
        self.calibration = None
        self.deviation_since = None
        self.deviations = []
        self.adjust = False

    def start(self):
        with self.lock:
            if self.process is None:
                camera = next(iter(sorted(Path('/dev/v4l/by-id').glob('*-video-index0'))), None)
                if camera is None:
                    raise RuntimeError('未找到 USB 摄像头。')
                args = [
                    'taskset', '-c', '0-5', str(self.root / 'pose_live'),
                    str(self.root / 'pose-int8-160x128.param'),
                    str(self.root / 'pose-int8-160x128.bin'),
                    str(camera), '160', '128', '1', '0', '2', '1280', '720', '85', '15',
                ]
                try:
                    process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                except OSError as error:
                    raise RuntimeError('无法启动坐姿检测。') from error
                self.process = process
                self.preview_token = secrets.token_urlsafe(24)
                self.latest = {}
                self.error = ''
                self.baseline = self.calibration = None
                self.deviation_since = None
                self.deviations = []
                self.adjust = False
                threading.Thread(target=self.read, args=(process,), daemon=True).start()
                threading.Thread(target=self.expire, args=(process,), daemon=True).start()
            self.lease = time.monotonic() + 9

    def stop_locked(self):
        process = self.process
        self.process = None
        self.preview_token = None
        self.preview_jpeg = None
        self.raw_jpeg = None
        self.raw_at = 0
        self.preview_ready.notify_all()
        if process is not None:
            process.terminate()
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        self.latest = {}
        self.error = ''
        self.baseline = self.calibration = None
        self.deviation_since = None
        self.deviations = []
        self.adjust = False

    def stop(self):
        with self.lock:
            self.stop_locked()

    def expire(self, process):
        while True:
            time.sleep(1)
            with self.lock:
                if self.process is not process:
                    return
                if time.monotonic() >= self.lease:
                    self.stop_locked()
                    return

    def read(self, process):
        with process.stdout:
            for line in process.stdout:
                if line.startswith((b'JPEG ', b'RAWJPEG ')):
                    raw = line.startswith(b'RAWJPEG ')
                    try:
                        size = int(line.split(b' ', 1)[1])
                    except ValueError:
                        break
                    if not 0 < size <= 2 * 1024 * 1024:
                        break
                    jpeg = process.stdout.read(size)
                    if len(jpeg) != size:
                        break
                    with self.preview_ready:
                        if self.process is not process:
                            break
                        if raw:
                            self.raw_jpeg = jpeg
                            self.raw_at = time.monotonic()
                        else:
                            self.preview_jpeg = jpeg
                            self.preview_sequence += 1
                            self.preview_ready.notify_all()
                    continue
                try:
                    sample = json.loads(line)
                except ValueError:
                    continue
                with self.lock:
                    if self.process is not process:
                        break
                    self.latest.update(sample)
                    if 'pose' in sample:
                        self.track(sample['pose'])
        with self.lock:
            if self.process is process:
                self.stop_locked()
                self.error = '本地检测已退出。请检查摄像头是否被占用，再试一次。'

    def preview(self, token):
        with self.lock:
            if (self.process is None or not token
                    or not secrets.compare_digest(self.preview_token.encode(), token.encode())):
                return None
            return self.preview_frames(self.process)

    def raw_frame(self, token):
        with self.lock:
            if (self.process is None or not token or not self.preview_token
                    or not secrets.compare_digest(self.preview_token.encode(), token.encode())
                    or self.raw_jpeg is None or time.monotonic() - self.raw_at > 3):
                return None
            return self.raw_jpeg

    def preview_frames(self, process):
        sequence = -1
        while True:
            with self.preview_ready:
                available = self.preview_ready.wait_for(
                    lambda: self.process is not process or (
                        self.preview_jpeg is not None and self.preview_sequence != sequence),
                    timeout=5,
                )
                if not available or self.process is not process:
                    return
                jpeg, sequence = self.preview_jpeg, self.preview_sequence
            yield jpeg

    def track(self, pose):
        if pose is None:
            self.deviation_since = None
            self.deviations = []
            self.adjust = False
            if self.calibration is not None:
                self.calibration.clear()
            return
        if self.calibration is not None:
            self.calibration.append(pose)
            if len(self.calibration) >= 8:
                self.baseline = [median(values) for values in zip(*self.calibration)]
                self.calibration = None
        if self.baseline is not None:
            height, offset, tilt = pose
            base_height, base_offset, base_tilt = self.baseline
            self.deviations = [label for label, moved in (
                ('头部偏低', base_height - height > 0.20),
                ('头部侧偏', abs(offset - base_offset) > 0.22),
                ('双肩倾斜', abs(tilt - base_tilt) > 0.16),
            ) if moved]
            now = time.monotonic()
            if not self.deviations:
                self.deviation_since = None
            elif self.deviation_since is None:
                self.deviation_since = now
            self.adjust = self.deviation_since is not None and now - self.deviation_since >= 2.5

    def calibrate(self):
        with self.lock:
            if self.process is None:
                raise RuntimeError('请先进入坐姿纠正。')
            self.baseline = None
            self.calibration = []
            self.deviation_since = None
            self.deviations = []
            self.adjust = False

    def status(self):
        with self.lock:
            if self.process is not None:
                self.lease = time.monotonic() + 9
            return dict(self.latest, running=self.process is not None, error=self.error,
                        preview_token=self.preview_token,
                        calibrated=self.baseline is not None, calibrating=self.calibration is not None,
                        deviations=self.deviations, adjust=self.adjust,
                        deviation_seconds=round(max(0, time.monotonic() - self.deviation_since), 1)
                        if self.deviation_since is not None else 0)

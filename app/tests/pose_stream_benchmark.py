"""Board-only finite camera benchmark; discard image bytes without saving them."""
import json
from pathlib import Path
import subprocess
import sys
import threading


def jpeg_size(data):
    offset = 2
    while offset + 4 <= len(data):
        if data[offset] != 255:
            raise ValueError('Invalid JPEG marker')
        marker = data[offset + 1]
        length = int.from_bytes(data[offset + 2:offset + 4], 'big')
        if marker in (192, 193, 194):
            return (int.from_bytes(data[offset + 7:offset + 9], 'big'),
                    int.from_bytes(data[offset + 5:offset + 7], 'big'))
        if length < 2:
            raise ValueError('Invalid JPEG segment')
        offset += length + 2
    raise ValueError('JPEG dimensions missing')


def benchmark(binary, source, width, height, quality=85, frames=120):
    root = Path(binary).parent
    command = ['taskset', '-c', '0-5', binary,
               str(root / 'pose-int8-160x128.param'), str(root / 'pose-int8-160x128.bin'),
               source, '160', '128', '1', str(frames), '2', str(width), str(height),
               str(quality), '15', '1']
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    watchdog = threading.Timer(35, process.kill)
    watchdog.start()
    result = {'requested': [width, height], 'jpeg_quality': quality}
    sizes = {'JPEG': set(), 'RAWJPEG': set()}
    counts = {'JPEG': 0, 'RAWJPEG': 0}
    largest = 0
    try:
        with process.stdout:
            while True:
                line = process.stdout.readline()
                if not line:
                    break
                if line.startswith((b'JPEG ', b'RAWJPEG ')):
                    kind, count = line.decode().split()
                    size = int(count)
                    if not 0 < size <= 2 * 1024 * 1024:
                        raise ValueError('Image exceeds transport limit')
                    data = process.stdout.read(size)
                    if len(data) != size:
                        raise ValueError('Incomplete image')
                    sizes[kind].add(jpeg_size(data))
                    counts[kind] += 1
                    largest = max(largest, size)
                    del data
                elif line.startswith(b'{'):
                    value = json.loads(line)
                    if 'capture_width' in value:
                        result['actual_capture'] = [value['capture_width'], value['capture_height']]
                elif line.startswith(b'input='):
                    result['native_summary'] = line.decode().strip()
        result['exit_code'] = process.wait(timeout=5)
        error = process.stderr.read().decode(errors='replace')
        if result['exit_code']:
            result['error'] = error[-400:]
        result.update(preview_sizes=sorted(sizes['JPEG']), raw_sizes=sorted(sizes['RAWJPEG']),
                      encoded_frames=counts, largest_image_bytes=largest)
        return result
    finally:
        watchdog.cancel()
        if process.poll() is None:
            process.kill()
            process.wait()
        process.stderr.close()


if __name__ == '__main__':
    binary = str(Path(sys.argv[1]).resolve())
    source = sys.argv[2] if len(sys.argv) > 2 else '/dev/v4l/by-id/usb-Generic_USB_CAMERA_EP.20CC54K01-video-index0'
    for width, height, quality in ((320, 240, 75), (800, 600, 85), (1280, 720, 85), (1920, 1080, 85)):
        print(json.dumps(benchmark(binary, source, width, height, quality)), flush=True)

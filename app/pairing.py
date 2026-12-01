"""短时配对、电脑确认、可撤销移动会话。凭证只存在进程内存。"""
import hashlib
import secrets
import threading
import time


class PairingError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


class DeviceRegistry:
    CODE_TTL = 120
    SESSION_TTL = 7 * 86400

    def __init__(self):
        self.lock = threading.RLock()
        self.code = None
        self.pending = {}
        self.devices = {}
        self.attempts = {}

    @staticmethod
    def digest(value):
        return hashlib.sha256(value.encode()).hexdigest()

    def prune(self):
        now = time.time()
        self.pending = {k: v for k, v in self.pending.items() if v['expires'] > now}
        self.devices = {k: v for k, v in self.devices.items() if v['expires'] > now}
        self.attempts = {k: v for k, v in self.attempts.items() if v[0] > now - 60}

    def issue(self):
        with self.lock:
            self.prune()
            self.code = {'value': '{:06d}'.format(secrets.randbelow(1000000)),
                         'expires': time.time() + self.CODE_TTL}
            return {'code': self.code['value'], 'expires': self.code['expires']}

    def request(self, code, name, address):
        with self.lock:
            self.prune()
            started, count = self.attempts.get(address, (time.time(), 0))
            self.attempts[address] = (started, count + 1)
            if count >= 5:
                raise PairingError(429, '尝试过于频繁，请一分钟后再试')
            if (not isinstance(code, str) or not self.code or self.code['expires'] <= time.time()
                    or not secrets.compare_digest(code, self.code['value'])):
                raise PairingError(400, '配对码无效或已过期，请在电脑重新生成')
            if not isinstance(name, str) or not name.strip() or len(name) > 40:
                raise PairingError(400, '请填写设备名称（最多 40 字）')
            if len(self.pending) >= 16:
                raise PairingError(429, '待确认设备过多，请稍后再试')
            identity, secret = secrets.token_hex(12), secrets.token_urlsafe(24)
            self.pending[identity] = {'id': identity, 'name': name.strip(), 'at': time.time(),
                'expires': time.time()+self.CODE_TTL, 'secret_hash': self.digest(secret), 'status': 'pending'}
            # 配对码一次使用，新的申请须由电脑重新生成。
            self.code = None
            return {'id': identity, 'secret': secret, 'expires': self.pending[identity]['expires'], 'status': 'pending'}

    def poll(self, identity, secret):
        with self.lock:
            self.prune()
            row = self.pending.get(identity) if isinstance(identity, str) else None
            if not row or not isinstance(secret, str) or not secrets.compare_digest(row['secret_hash'], self.digest(secret)):
                raise PairingError(410, '配对请求已失效，请重新发起')
            result = {'status': row['status'], 'expires': row['expires']}
            if row['status'] == 'approved':
                # 网络丢包时相同轮询凭证可取回同一 token；仅保留到短时请求过期。
                result.update(token=row['token'], device_id=row['device_id'])
            return result

    def decide(self, identity, approved):
        with self.lock:
            self.prune()
            row = self.pending.get(identity) if isinstance(identity, str) else None
            if not row or row['status'] != 'pending':
                raise PairingError(409, '配对请求已失效或已处理')
            if not approved:
                row['status'] = 'rejected'
                return
            if len(self.devices) >= 16:
                raise PairingError(409, '设备数量已达上限，请先断开旧设备')
            token, device_id = secrets.token_urlsafe(32), secrets.token_hex(12)
            self.devices[self.digest(token)] = {'id': device_id, 'name': row['name'], 'at': time.time(),
                'last_seen': time.time(), 'expires': time.time()+self.SESSION_TTL}
            row.update(status='approved', token=token, device_id=device_id)

    def authenticate(self, token):
        with self.lock:
            self.prune()
            row = self.devices.get(self.digest(token))
            if row:
                row['last_seen'] = time.time()
                return row['id']
            return None

    def revoke(self, identity):
        with self.lock:
            self.devices = {k: v for k, v in self.devices.items() if v['id'] != identity}
            self.pending = {k: v for k, v in self.pending.items() if v.get('device_id') != identity}

    def status(self):
        with self.lock:
            self.prune()
            return {'pending': [{k: r[k] for k in ('id', 'name', 'at', 'expires')} for r in self.pending.values() if r['status']=='pending'],
                    'devices': list(self.devices.values()),
                    'code': dict(self.code) if self.code and self.code['expires'] > time.time() else None}

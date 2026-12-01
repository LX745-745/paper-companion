const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

const web = path.join(__dirname, '../web');
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
const deferred = () => { let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve}; };

test('paper capture retains source dimensions and retake resumes the existing stream', async () => {
  const ui = board(false);
  await settle();
  assert.equal(ui.nodes['frame-fit'], undefined);
  ui.nodes.review.onclick();
  await settle();
  await ui.nodes.snap.onclick();
  assert.equal(ui.nodes.preview.hidden, false);
  assert.deepEqual(ui.captures.at(-1), {width:640, height:480, args:[0,0,640,480]});
  const initial = ui.mediaCalls;
  ui.nodes.retake.onclick();
  assert.equal(ui.nodes.camera.hidden, false);
  assert.equal(ui.mediaCalls, initial);
});

function board(configured, options = {}) {
  const markup = fs.readFileSync(path.join(web, 'board.html'), 'utf8');
  const ids = [...markup.matchAll(/id="([^"]+)"/g)].map(row => row[1]);
  const nodes = Object.fromEntries(ids.map(id => [id, {
    hidden:/hidden/.test(markup.match(new RegExp('<[^>]*id="' + id + '"[^>]*>'))[0]),
    disabled:false, value:id === 'interval' ? '3' : '', dataset:{}, textContent:'',
    videoWidth:640, videoHeight:480, classList:{toggle() {}},
    setAttribute(key, value) {this[key] = value;}, getAttribute(key) {return this[key];},
    removeAttribute(key) {delete this[key];},
    async play() {assert.equal(this.hidden, false, 'show the camera before starting playback on old Chromium');},
  }]));
  const calls = [], timers = [], events = [], captures = [];
  let stopped = 0, mediaCalls = 0, running = false, poseOverride = {};
  let closeFailures = options.closeFailures || 0;
  let state = {version:0, id:'task', title:'translation', direction:'英译汉', stage:'待采集', ai_enabled:configured,
    ai_status:'', call_usage:{used:0, limit:20}};
  const pose = () => ({running, preview_token:running ? 'stream-original' : null, frames:8, detected:8,
    usable:8, pose:[1,0,0], calibrated:true, calibrating:false, fps:31, ...poseOverride});
  const raw = {kind:'unannotated-camera-frame'};
  const response = data => ({ok:true, status:200, json:async () => data, blob:async () => data});
  const sandbox = {
    document:{getElementById:id => nodes[id], createElement:tag => {
      assert.equal(tag, 'canvas');
      const canvas = {getContext:() => ({drawImage(video,...args) {
        captures.push({width:canvas.width, height:canvas.height, args});
      }}), toBlob:cb => cb({kind:'normal-camera-frame'})};
      return canvas;
    }},
    navigator:{mediaDevices:{getUserMedia:async () => {
      mediaCalls++;
      const capture = mediaCalls;
      events.push('browser-open-' + capture);
      if (capture === 1 && options.mediaGate) await options.mediaGate.promise;
      const track = {stop() {stopped++; events.push('browser-stop-' + capture);}};
      return {getTracks:() => [track], getVideoTracks:() => [track]};
    }}, sendBeacon() {}},
    fetch:async (url, config = {}) => {
      calls.push({url, options:config});
      if (url === '/api/app/close' && closeFailures-- > 0) return {ok:false, json:async () => ({error:'unavailable'})};
      if (url === '/api/state') return response(state);
      if (url === '/api/pose/start') {
        events.push('pose-start');
        if (options.poseGate) await options.poseGate.promise;
        running = true;
        return response(pose());
      }
      if (url === '/api/pose/stop') {events.push('pose-stop'); running = false; return response(pose());}
      if (url === '/api/pose') return response(pose());
      if (url === '/api/pose/calibrate') return response({...pose(), calibrating:true});
      if (url.startsWith('/api/pose/raw?')) return response(raw);
      if (url === '/api/observe') {
        if (options.observeGate) await options.observeGate.promise;
        return response({id:'pending', posture:'adjust', note:'test'});
      }
      return response({ok:true});
    },
    setTimeout(callback, delay) {const timer = {callback, delay}; timers.push(timer); return timer;},
    clearTimeout(timer) {if (timer) timer.cancelled = true;},
    addEventListener() {}, crypto:webcrypto, Uint8Array, Date,
    URL:{createObjectURL:() => 'blob:test', revokeObjectURL() {}},
  };
  vm.runInNewContext(fs.readFileSync(path.join(web, 'board.js'), 'utf8'), sandbox);
  return {nodes, calls, raw, events, captures, timers, get mediaCalls() {return mediaCalls;}, get stopped() {return stopped;},
    configure() {state = {...state, ai_enabled:true};},
    setPose(value) {poseOverride = value;},
    async tick(delay) {
      const timer = timers.find(item => !item.cancelled && !item.ran && item.delay === delay);
      assert.ok(timer, 'expected active timer at ' + delay);
      timer.ran = true;
      await timer.callback();
      await settle();
    }};
}

test('closing releases camera and learning session, and prevents late navigation', async () => {
  const ui = board(true);
  await settle();
  await ui.nodes['app-close'].onclick();
  await settle();
  assert.equal(ui.nodes['app-close'].disabled, true);
  assert.equal(ui.stopped, 1);
  assert.ok(ui.calls.some(call => call.url === '/api/app/close' && call.options.method === 'POST'));
  assert.ok(ui.calls.some(call => call.url === '/api/learning-session' && JSON.parse(call.options.body).action === 'stop'));
  const count = ui.mediaCalls;
  ui.nodes.review.onclick();
  await settle();
  assert.equal(ui.mediaCalls, count);
  assert.equal(ui.timers.some(timer => timer.delay === 180000 && !timer.cancelled), false);
  assert.equal(ui.calls.some(call => call.url === '/api/observe'), false);
});

test('failed close keeps the current camera usable and allows retry', async () => {
  const ui = board(false, {closeFailures:1});
  await settle();
  await ui.nodes['app-close'].onclick();
  assert.equal(ui.nodes['app-close'].disabled, false);
  assert.equal(ui.nodes['app-close'].textContent, '关闭');
  assert.equal(ui.stopped, 0);
  assert.equal(ui.nodes['person-camera'].hidden, false);
  assert.equal(ui.nodes['normal-message'].textContent, '关闭未完成，请重试。');
  await ui.nodes['app-close'].onclick();
  assert.equal(ui.stopped, 1);
});

test('normal camera opens on entry without a key, timer, or camera toggle', async () => {
  const ui = board(false);
  await settle();
  assert.equal(ui.mediaCalls, 1);
  assert.equal(ui.nodes['person-camera'].hidden, false);
  assert.equal(ui.nodes['normal-loading'].hidden, true);
  assert.ok(ui.calls.some(call => call.url === '/api/learning-session'));
  assert.equal(ui.nodes.clock, undefined);
  assert.equal(ui.nodes.enable, undefined);
  await ui.tick(180000);
  assert.equal(ui.calls.filter(call => call.url === '/api/observe').length, 0);
  ui.configure();
  await ui.tick(2000);
  await ui.tick(180000);
  const upload = ui.calls.find(call => call.url === '/api/observe');
  assert.equal(upload.options.body.kind, 'normal-camera-frame');
  assert.equal(ui.nodes['normal-message'].textContent, '坐直一些，放松双肩。');
  assert.equal(ui.nodes['normal-notice'].hidden, false);
  await ui.tick(6000);
  assert.equal(ui.nodes['normal-notice'].hidden, true);
});

test('posture auto-starts with raw cloud sampling; paper auto-opens after releasing it', async () => {
  const ui = board(true);
  await settle();
  ui.nodes.posture.onclick();
  await settle();
  assert.equal(ui.mediaCalls, 1);
  assert.equal(ui.stopped, 1);
  assert.ok(ui.calls.some(call => call.url === '/api/pose/start'));
  await ui.tick(180000);
  const upload = ui.calls.find(call => call.url === '/api/observe');
  assert.ok(ui.calls.some(call => call.url === '/api/pose/raw?stream=stream-original'));
  assert.equal(upload.options.body, ui.raw);
  assert.equal(upload.options.headers['X-Sample-Mode'], 'posture');
  ui.nodes.review.onclick();
  await settle();
  assert.equal(ui.mediaCalls, 2);
  assert.equal(ui.nodes.vision.hidden, true);
  assert.equal(ui.nodes['pose-panel'].hidden, true);
  assert.equal(ui.nodes.camera.hidden, false);
  assert.equal(ui.nodes.snap.disabled, false);
  assert.ok(ui.events.lastIndexOf('pose-stop') < ui.events.indexOf('browser-open-2'));
  assert.ok(ui.calls.some(call => call.url === '/api/learning-session' && JSON.parse(call.options.body).action === 'stop'));
  const priorCalls = ui.calls.filter(call => call.url === '/api/observe').length;
  assert.equal(priorCalls, 1);
});

test('pending browser camera is released before native acquisition after rapid navigation', async () => {
  const mediaGate = deferred();
  const ui = board(true, {mediaGate});
  await settle();
  ui.nodes.posture.onclick();
  await settle();
  assert.equal(ui.calls.some(call => call.url === '/api/pose/start'), false);
  mediaGate.resolve();
  await settle();
  assert.equal(ui.stopped, 1);
  assert.ok(ui.events.indexOf('browser-stop-1') < ui.events.indexOf('pose-start'));
  assert.equal(ui.nodes['person-camera'].hidden, true);
});

test('late native start cannot revive a page after switching to paper', async () => {
  const poseGate = deferred();
  const ui = board(true, {poseGate});
  await settle();
  ui.nodes.posture.onclick();
  await settle();
  ui.nodes.review.onclick();
  await settle();
  poseGate.resolve();
  await settle();
  assert.equal(ui.nodes.camera.hidden, false);
  assert.equal(ui.nodes['pose-preview'].hidden, true);
  const sessions = ui.calls.filter(call => call.url === '/api/learning-session')
    .map(call => JSON.parse(call.options.body));
  assert.equal(sessions.some(item => item.mode === 'posture' && item.action === 'start'), false);
  assert.ok(ui.events.lastIndexOf('pose-stop') < ui.events.indexOf('browser-open-2'));
});

test('late cloud results never show or commit on another page', async () => {
  const observeGate = deferred();
  const ui = board(true, {observeGate});
  await settle();
  const sampling = ui.tick(180000);
  await settle();
  ui.nodes.review.onclick();
  await settle();
  observeGate.resolve();
  await sampling;
  assert.equal(ui.calls.some(call => call.url === '/api/observation'), false);
  assert.equal(ui.nodes['normal-notice'].hidden, true);
  assert.equal(ui.nodes['paper-notice'].hidden, true);
});

test('posture warning escalates, clears on uncertainty/recovery, and respects dismissal', async () => {
  const ui = board(true);
  await settle();
  ui.nodes.posture.onclick();
  await settle();
  ui.setPose({deviations:['头部偏低'], deviation_seconds:1, adjust:false});
  await ui.tick(400);
  assert.equal(ui.nodes['posture-notice'].dataset.level, 'gentle');
  ui.nodes['posture-dismiss'].onclick();
  await ui.tick(400);
  assert.equal(ui.nodes['posture-notice'].hidden, true);
  ui.setPose({deviations:['头部偏低'], deviation_seconds:4, adjust:true});
  await ui.tick(400);
  assert.equal(ui.nodes['posture-notice'].dataset.level, 'warning');
  assert.equal(ui.nodes['posture-notice'].hidden, false);
  ui.setPose({deviations:['头部偏低'], deviation_seconds:11, adjust:true});
  await ui.tick(400);
  assert.equal(ui.nodes['posture-notice'].dataset.level, 'urgent');
  ui.setPose({pose:null, deviations:[], adjust:false});
  await ui.tick(400);
  assert.notEqual(ui.nodes['posture-notice'].dataset.level, 'urgent');
  ui.setPose({deviations:[], adjust:false});
  await ui.tick(400);
  // Any remaining overlay is an informational framing hint, never a posture warning.
  assert.ok(ui.nodes['posture-notice'].hidden || ui.nodes['posture-notice'].dataset.level === 'info');
});

test('capturing and retaking preserve live paper camera and upload association', async () => {
  const ui = board(true);
  await settle();
  ui.nodes.review.onclick();
  await settle();
  await ui.nodes.snap.onclick();
  assert.equal(ui.nodes.preview.hidden, false);
  assert.equal(ui.nodes.camera.hidden, true);
  ui.nodes.retake.onclick();
  assert.equal(ui.nodes.camera.hidden, false);
  assert.equal(ui.nodes.preview.hidden, true);
  await ui.nodes.snap.onclick();
  await ui.nodes.upload.onclick();
  assert.ok(ui.calls.some(call => call.url === '/api/image'));
  assert.equal(ui.nodes.camera.hidden, false);
});

test('board copy exposes no model name, speed counters, or standalone timer', () => {
  const markup = fs.readFileSync(path.join(web, 'board.html'), 'utf8');
  assert.doesNotMatch(markup, /YOLO|学习计时|id="clock"|pose-fps|pose-toggle|open-paper/i);
});

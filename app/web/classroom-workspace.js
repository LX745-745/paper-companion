/* Integrates the local 3D classroom without leaving the learning workspace. */
(function () {
  'use strict';
  let frame, ready = false, active = false, listening = false, timer;
  const $ = id => document.getElementById(id);

  function panel() {
    return `<section data-panel="classroom" class="classroom-panel">
      <div class="page-heading classroom-heading"><div><h1>智慧课堂</h1>
        <p>在三维教室中查看学生、调整座位，演示智慧课桌的两种摄像头模式。</p></div>
        <a class="btn" href="/classroom/" target="_blank" rel="noopener">独立打开 ${window.PaperUI.icon('arrow')}</a>
      </div>
      <div class="classroom-context"><span class="pill gray">演示数据</span>
        <span>24 个座位 · 学习状态 / 坐姿分析 / 拍题记录 / 错误总结</span>
        <span>未接入真实学生与设备</span></div>
      <div id="classroom-container" class="classroom-container" aria-busy="false">
        <div id="classroom-loading" class="classroom-loading" role="status" hidden>正在载入三维教室…</div>
      </div>
      <div id="classroom-error" class="classroom-error" role="alert" hidden>
        <div><strong>三维教室暂时未能加载</strong><p id="classroom-error-text"></p></div>
        <button type="button" class="btn" id="classroom-retry">重新加载</button>
      </div>
      <p class="classroom-note">课堂中的记录为虚构样例；个人翻译任务与真实学习记录仍在原工作台中查看。</p>
    </section>`;
  }

  function sendVisibility() {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage({
      type: 'paper:classroom-visibility', visible: active && !document.hidden,
    }, location.origin);
  }

  function fail(message) {
    clearTimeout(timer);
    $('classroom-container').setAttribute('aria-busy', 'false');
    $('classroom-loading').hidden = true;
    $('classroom-error').hidden = false;
    $('classroom-error-text').textContent = message;
  }

  function load() {
    clearTimeout(timer);
    ready = false;
    if (frame) frame.remove();
    $('classroom-error').hidden = true;
    $('classroom-loading').hidden = false;
    $('classroom-container').setAttribute('aria-busy', 'true');
    frame = document.createElement('iframe');
    frame.id = 'classroom-frame';
    frame.title = '智慧课堂三维仿真：座位、学生详情与课桌模式';
    frame.src = '/classroom/?embedded=1';
    frame.addEventListener('load', sendVisibility);
    $('classroom-container').appendChild(frame);
    timer = setTimeout(() => fail('加载时间较长。可以重新加载，或使用上方的“独立打开”。'), 30000);
  }

  function show(visible) {
    active = visible;
    if (!listening) {
      listening = true;
      $('classroom-retry').addEventListener('click', load);
      document.addEventListener('visibilitychange', sendVisibility);
      window.addEventListener('message', event => {
        if (!frame || event.origin !== location.origin || event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'paper:classroom-ready') {
          ready = true;
          clearTimeout(timer);
          $('classroom-container').setAttribute('aria-busy', 'false');
          $('classroom-loading').hidden = true;
          $('classroom-error').hidden = true;
          sendVisibility();
        } else if (data.type === 'paper:classroom-error') {
          fail('请确认浏览器支持 WebGL，并允许图形加速。' + (data.message ? ' ' + String(data.message).slice(0, 180) : ''));
        }
      });
    }
    if (visible && !frame) load();
    if (ready || frame) sendVisibility();
  }

  window.PaperClassroom = { panel, show };
}());

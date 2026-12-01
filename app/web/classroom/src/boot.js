/**
 * 入口引导：动态加载主模块，失败时给出可读的降级提示（不依赖任何外部 CDN）。
 */
const fatal = document.getElementById('fatal');
const fatalMessage = document.getElementById('fatal-message');
const embedded = window.parent !== window;
if (embedded) document.documentElement.dataset.embedded = 'true';

async function boot() {
  try {
    const { startClassroom } = await import('./main.js');
    await startClassroom();
    if (embedded) window.parent.postMessage({ type: 'paper:classroom-ready' }, location.origin);
  } catch (error) {
    console.error('[classroom] boot failed', error);
    const message = error && error.message ? error.message : String(error);
    if (fatalMessage) fatalMessage.textContent = message;
    if (fatal) fatal.hidden = false;
    window.__classroom = { ready: false, error: message };
    if (embedded) window.parent.postMessage({ type: 'paper:classroom-error', message }, location.origin);
  }
}

boot();

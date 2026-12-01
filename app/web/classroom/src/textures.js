/**
 * 程序化贴图（不依赖外部图片 / CDN）。全部用 Canvas 现画，离线可用。
 */
import * as THREE from './three-deps.js';

function canvas2d(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext('2d') };
}

function finish(canvas, { repeat = null, srgb = true } = {}) {
  const texture = new THREE.CanvasTexture(canvas);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(repeat[0], repeat[1]);
  }
  texture.needsUpdate = true;
  texture.anisotropy = 8;
  return texture;
}

export function worktopTexture() {
  const { canvas, ctx } = canvas2d(1024, 512);
  const base = ctx.createLinearGradient(0, 0, 0, 512);
  base.addColorStop(0, '#dfb987');
  base.addColorStop(0.38, '#e7c99f');
  base.addColorStop(1, '#dbb58b');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 310; i++) {
    const y = (i * 17.16) % 512;
    const bend = Math.sin(i * 2.36) * 11;
    ctx.strokeStyle = i % 3
      ? 'rgba(123,78,37,' + (0.025 + (i % 7) * 0.008) + ')'
      : 'rgba(255,242,210,.16)';
    ctx.lineWidth = 0.55 + (i % 5) / 4;
    ctx.beginPath();
    ctx.moveTo(-12, y);
    ctx.bezierCurveTo(250, y + bend, 610, y - bend, 1040, y + bend / 2);
    ctx.stroke();
  }
  return finish(canvas);
}

export function contactTexture() {
  const { canvas, ctx } = canvas2d(128, 128);
  const gradient = ctx.createRadialGradient(64, 64, 5, 64, 64, 63);
  gradient.addColorStop(0, 'rgba(42,39,34,.76)');
  gradient.addColorStop(0.49, 'rgba(42,39,34,.30)');
  gradient.addColorStop(1, 'rgba(42,39,34,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  return finish(canvas);
}

export function windowTexture() {
  const { canvas, ctx } = canvas2d(512, 320);
  const sky = ctx.createLinearGradient(0, 0, 0, 320);
  sky.addColorStop(0, '#b8d8e5');
  sky.addColorStop(0.66, '#edf2ec');
  sky.addColorStop(1, '#b7c4a1');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 512, 320);
  for (let i = 0; i < 27; i++) {
    ctx.fillStyle = ['#93aa92', '#a6ba9f', '#c1ccae'][i % 3];
    ctx.beginPath();
    ctx.ellipse((i * 106) % 530, 280 + Math.cos(i * 5) * 24, 58, 30 + (i % 6) * 4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(250,254,251,.32)';
  ctx.fillRect(14, 0, 18, 320);
  ctx.fillRect(240, 0, 12, 320);
  return finish(canvas);
}

/** 浅色木地板：横向长条 + 细木纹。 */
export function woodFloorTexture() {
  const { canvas, ctx } = canvas2d(512, 512);
  ctx.fillStyle = '#c8a679';
  ctx.fillRect(0, 0, 512, 512);
  const planks = 6;
  for (let i = 0; i < planks; i += 1) {
    const y = (512 / planks) * i;
    const tone = ['#cbab7f', '#c3a173', '#d2b489', '#bf9d70', '#c9a97c', '#d0b184'][i % 6];
    ctx.fillStyle = tone;
    ctx.fillRect(0, y + 1, 512, 512 / planks - 2);
    ctx.strokeStyle = 'rgba(120, 86, 52, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
    for (let g = 0; g < 9; g += 1) {
      ctx.strokeStyle = `rgba(140, 104, 64, ${0.05 + (g % 3) * 0.03})`;
      ctx.lineWidth = 1;
      const gy = y + 8 + ((g * 13) % 60);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(150, gy + 4, 320, gy - 5, 512, gy + 2);
      ctx.stroke();
    }
  }
  ctx.fillStyle = 'rgba(90, 60, 34, 0.10)';
  for (let i = 1; i < 4; i += 1) {
    ctx.fillRect((512 / 4) * i, 0, 1, 512);
  }
  return finish(canvas, { repeat: [5, 4.5] });
}

/** 黑板：深绿板面 + 粉笔字与淡格线。 */
export function blackboardTexture() {
  const { canvas, ctx } = canvas2d(1024, 256);
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#23453c');
  grad.addColorStop(1, '#1b3830');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 256);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.lineWidth = 1;
  for (let y = 32; y < 256; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(1024, y);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(244, 240, 226, 0.92)';
  ctx.font = '600 44px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('智慧课堂 · 演示课堂', 48, 82);
  ctx.font = '400 28px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillStyle = 'rgba(233, 231, 218, 0.78)';
  ctx.fillText('今日：二次函数与几何综合 · 分层练习 B 组', 48, 138);
  ctx.strokeStyle = 'rgba(127, 214, 196, 0.75)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(48, 172);
  ctx.lineTo(360, 172);
  ctx.stroke();
  ctx.fillStyle = 'rgba(236, 233, 220, 0.55)';
  ctx.font = '400 22px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('y = (x − 2)² − 1', 392, 178);
  return finish(canvas);
}

/** 课桌 7 英寸屏：深色底 + 青绿简易界面。 */
export function deskScreenTexture(mode = 'seated') {
  const { canvas, ctx } = canvas2d(220, 352);
  ctx.fillStyle = '#132c28';
  ctx.fillRect(0, 0, 220, 352);
  ctx.fillStyle = '#244840';
  ctx.fillRect(16, 89, 188, 174);
  ctx.fillStyle = '#73ccb4';
  ctx.font = '600 22px "Microsoft YaHei", sans-serif';
  ctx.fillText('纸屏学伴', 75, 53);
  ctx.strokeStyle = '#84d8bb';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  if (mode === 'capture') {
    ctx.fillStyle = '#fcf0da';
    ctx.fillRect(74, 113, 72, 111);
    ctx.strokeStyle = '#73a99b';
    for (const y of [144, 162, 180, 198]) {
      ctx.beginPath();
      ctx.moveTo(84, y);
      ctx.lineTo(136, y);
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    ctx.arc(111, 139, 18, 0, Math.PI * 2);
    ctx.moveTo(111, 160);
    ctx.lineTo(111, 218);
    ctx.moveTo(75, 187);
    ctx.lineTo(111, 169);
    ctx.lineTo(148, 187);
    ctx.stroke();
  }
  ctx.fillStyle = '#73ccb4';
  ctx.font = '500 21px "Microsoft YaHei", sans-serif';
  ctx.fillText(mode === 'capture' ? '拍题模式' : '坐姿模式', 65, 308);
  const texture = finish(canvas);
  const logo = new Image();
  logo.onload = () => {
    ctx.drawImage(logo, 20, 22, 43, 43);
    texture.needsUpdate = true;
    document.dispatchEvent(new Event('classroom-texture-ready'));
  };
  logo.src = new URL('../paper-companion.svg', import.meta.url).href;
  return texture;
}

/** 桌面 A4 纸：横线 + 淡笔迹。 */
export function paperTexture() {
  const { canvas, ctx } = canvas2d(256, 362);
  ctx.fillStyle = '#fbf8ef';
  ctx.fillRect(0, 0, 256, 362);
  ctx.strokeStyle = 'rgba(92, 130, 168, 0.28)';
  ctx.lineWidth = 1;
  for (let y = 46; y < 352; y += 22) {
    ctx.beginPath();
    ctx.moveTo(18, y);
    ctx.lineTo(238, y);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(60, 66, 70, 0.55)';
  ctx.font = '600 13px "Microsoft YaHei", sans-serif';
  ctx.fillText('课堂练习 · 数学', 18, 28);
  ctx.strokeStyle = 'rgba(52, 60, 66, 0.55)';
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 6; i += 1) {
    ctx.beginPath();
    ctx.moveTo(26, 62 + i * 22);
    for (let x = 0; x < 4; x += 1) {
      ctx.lineTo(26 + x * 40 + 32, 58 + i * 22 + ((i + x) % 2) * 6);
    }
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(205, 74, 64, 0.75)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(168, 208);
  ctx.lineTo(184, 226);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(184, 226);
  ctx.lineTo(214, 186);
  ctx.stroke();
  return finish(canvas);
}

/** 座位号铭牌。 */
export function seatPlateTexture(text) {
  const { canvas, ctx } = canvas2d(256, 128);
  ctx.fillStyle = '#1f3b3f';
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = 'rgba(127, 227, 209, 0.7)';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 240, 112);
  ctx.fillStyle = '#e9f7f2';
  ctx.font = '700 64px "Consolas", "Microsoft YaHei", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 68);
  return finish(canvas);
}

/** 后墙班级牌。 */
export function classSignTexture(text) {
  const { canvas, ctx } = canvas2d(512, 160);
  ctx.fillStyle = 'rgba(0,0,0,0)';
  ctx.clearRect(0, 0, 512, 160);
  ctx.fillStyle = 'rgba(31, 59, 63, 0.92)';
  ctx.fillRect(0, 0, 512, 160);
  ctx.fillStyle = '#e6f4ef';
  ctx.font = '600 54px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 70);
  ctx.fillStyle = 'rgba(127, 227, 209, 0.8)';
  ctx.font = '400 26px "Microsoft YaHei", sans-serif';
  ctx.fillText('智慧课堂 · 演示数据', 256, 122);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

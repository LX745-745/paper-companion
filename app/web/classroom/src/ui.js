/**
 * UI 层：左侧导航 / 顶部统计 / 右侧四标签 / 换座交互与提示。
 * 只通过 store 改状态，只通过 scene 操作三维视图。
 */
import { seatById, SEATS, deskIdOfSeat } from './spec.js';
import { getStudent } from './students.js';

const esc = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const DRAG_THRESHOLD = 6;
const STATUS_CLASS = { 已订正: 'ok', 待订正: 'warn', 已批改: 'info' };

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'online', label: '在线' },
  { id: 'offline', label: '离线' },
  { id: 'attention', label: '坐姿关注' },
  { id: 'empty', label: '空座' },
];

export function createUI({ store, scene, canvas }) {
  const $ = (id) => document.getElementById(id);
  const kpis = $('kpis');
  const roster = $('roster');
  const filters = $('filters');
  const search = $('search');
  const searchHint = $('search-hint');
  const detail = $('detail');
  const swapPanel = $('swap-panel');
  const swapSourceLabel = $('swap-source');
  const swapTarget = $('swap-target');
  const swapToggle = $('swap-toggle');
  const undoBtn = $('undo');
  const historyList = $('history-list');
  const historyBox = $('history');
  const storageNote = $('storage-note');
  const footStorage = $('foot-storage');
  const modeFlag = $('mode-flag');
  const toasts = $('toasts');
  const rail = $('rail');

  let filterId = 'all';
  let query = '';
  let activeTab = 'learning';
  let openPhotoId = null;
  let swapSource = null;
  let gesture = null;
  const toastTimers = new Set();

  /* ------------------------------ 提示 ------------------------------ */
  function toast(message, kind = 'info') {
    const node = document.createElement('div');
    node.className = `toast ${kind}`;
    node.textContent = message;
    toasts.append(node);
    while (toasts.children.length > 3) toasts.firstElementChild.remove();
    const timer = setTimeout(() => {
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 260);
      toastTimers.delete(timer);
    }, 3200);
    toastTimers.add(timer);
  }

  /* ------------------------------ 工具 ------------------------------ */
  function timeOf(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  function seatText(studentId) {
    const seatId = store.seatOfStudent(studentId);
    return seatId ? `${seatId} 座` : '未排座';
  }

  function ringSeat() {
    const snapshot = store.getSnapshot();
    const seatId = swapSource || (snapshot.selectedStudentId ? store.seatOfStudent(snapshot.selectedStudentId) : null);
    scene.setSelectedSeat(seatId);
  }

  /* ------------------------------ 顶部 ------------------------------ */
  function renderKpis() {
    const stats = store.stats();
    const items = [
      { id: 'seated', label: '在座', value: `${stats.seated}/${stats.roster}`, hint: `${stats.empty} 个空座`, filter: 'all' },
      { id: 'online', label: '在线设备', value: stats.online, hint: '演示在线', filter: 'online' },
      { id: 'attention', label: '坐姿待关注', value: stats.attention, hint: '仅视觉提示', filter: 'attention' },
      { id: 'photos', label: '今日拍题', value: stats.photos, hint: '演示记录', filter: 'all' },
    ];
    kpis.innerHTML = items
      .map(
        (item) => `<button type="button" class="kpi" data-filter="${item.filter}" aria-label="${esc(item.label)} ${esc(item.value)}">
          <span class="kpi-label">${esc(item.label)}</span>
          <strong>${esc(item.value)}</strong>
          <span class="kpi-hint">${esc(item.hint)}</span>
        </button>`
      )
      .join('');
  }

  /* ------------------------------ 筛选项 ------------------------------ */
  function renderFilters() {
    filters.innerHTML = FILTERS.map(
      (item) => `<button type="button" class="chip ${filterId === item.id ? 'active' : ''}" data-filter="${item.id}" aria-pressed="${filterId === item.id}">${item.label}</button>`
    ).join('');
  }

  /* ------------------------------ 名单 ------------------------------ */
  function matchesFilter(student) {
    const seatId = store.seatOfStudent(student.id);
    if (filterId === 'online') return student.online;
    if (filterId === 'offline') return !student.online;
    if (filterId === 'attention') return student.online && student.posture.attention;
    return true;
  }

  function matchesQuery(student) {
    if (!query) return true;
    const seatId = store.seatOfStudent(student.id) || '';
    const haystack = `${student.name} ${student.studentNo} ${seatId}`.toLowerCase();
    return haystack.includes(query.toLowerCase());
  }

  function renderRoster() {
    const snapshot = store.getSnapshot();
    if (filterId === 'empty') {
      const empties = SEATS.filter((seat) => !snapshot.assignments[seat.id]);
      roster.innerHTML = `
        <div class="roster-head"><span>空座 ${empties.length}</span><span class="muted">可移入学生</span></div>
        ${empties
          .map(
            (seat) => `<div class="empty-seat"><strong>${seat.id}</strong><span>${esc(seat.label)}</span><button type="button" class="link" data-focus="${seat.id}">定位</button></div>`
          )
          .join('') || '<p class="empty">当前没有空座</p>'}
      `;
      return;
    }

    const list = store.students.filter((student) => matchesFilter(student) && matchesQuery(student));
    searchHint.textContent = query ? `${list.length} 个匹配` : '';
    if (!list.length) {
      roster.innerHTML = `<p class="empty">没有匹配的学生。可以换一个姓名、学号或座位号。</p>`;
      return;
    }
    const groups = new Map();
    for (const student of list) {
      const seatId = store.seatOfStudent(student.id);
      const rowKey = seatId ? `${seatId[0]} 排` : '未排座';
      if (!groups.has(rowKey)) groups.set(rowKey, []);
      groups.get(rowKey).push({ student, seatId });
    }
    roster.innerHTML = Array.from(groups, ([rowKey, items]) => `
      <div class="roster-group">
        <div class="roster-head"><span>${esc(rowKey)}</span><span class="muted">${items.length} 人</span></div>
        ${items
          .map(({ student, seatId }) => {
            const active = snapshot.selectedStudentId === student.id;
            const flags = [];
            if (!student.online) flags.push('<i class="dot dot-off" title="离线"></i>');
            if (student.online && student.posture.attention) flags.push('<i class="dot dot-warn" title="坐姿待关注"></i>');
            if (!seatId) flags.push('<span class="tag">未排座</span>');
            return `<button type="button" class="roster-item ${active ? 'active' : ''}" data-student="${student.id}" aria-pressed="${active}">
              <span class="roster-seat">${seatId ? esc(seatId) : '—'}</span>
              <span class="roster-name">${esc(student.name)}<small>${esc(student.studentNo)}</small></span>
              <span class="roster-flags">${flags.join('') || '<i class="dot dot-on" title="在线"></i>'}</span>
            </button>`;
          })
          .join('')}
      </div>`).join('');
  }

  /* ------------------------------ 换座面板 ------------------------------ */
  function renderSwapPanel() {
    swapPanel.hidden = !store.getSnapshot().swapMode;
    if (swapPanel.hidden) return;
    const selected = store.getSnapshot().selectedStudentId;
    const student = selected ? getStudent(selected) : null;
    const sourceSeat = swapSource || (student ? store.seatOfStudent(student.id) : null);
    swapSourceLabel.textContent = student
      ? `${student.name} · ${sourceSeat ? `${sourceSeat} 座` : '未排座'}`
      : '未选择学生';

    const snapshot = store.getSnapshot();
    swapTarget.innerHTML = SEATS.map((seat) => {
      const occupantId = snapshot.assignments[seat.id];
      const occupant = occupantId ? getStudent(occupantId) : null;
      const label = `${seat.id} · ${occupant ? occupant.name : '空座'}`;
      const disabled = seat.id === sourceSeat ? ' disabled' : '';
      return `<option value="${seat.id}"${disabled}>${label}</option>`;
    }).join('');
    if (sourceSeat) {
      const next = SEATS.find((seat) => seat.id !== sourceSeat && !snapshot.assignments[seat.id]) || SEATS.find((seat) => seat.id !== sourceSeat);
      if (next) swapTarget.value = next.id;
    }
  }

  function commitSwap(seatA, seatB) {
    const result = store.swap(seatA, seatB);
    if (!result.ok) {
      const message =
        result.reason === 'same'
          ? '同一座位无需交换，映射未改变'
          : result.reason === 'empty-both'
            ? '两个座位都为空，映射未改变'
            : '座位无效，映射未改变';
      toast(message, 'warn');
      return false;
    }
    swapSource = null;
    scene.syncPositions({ animate: true });
    ringSeat();
    toast(`已换座 ${seatA} ↔ ${seatB} · 可撤销`, 'ok');
    return true;
  }

  function cancelSwapSelection(reason = '已取消本次换座选择') {
    if (!swapSource && !gesture) return;
    if (gesture && gesture.dragging) {
      scene.endDrag();
      scene.setHoverSeat(null);
    }
    gesture = null;
    swapSource = null;
    ringSeat();
    renderSwapPanel();
    toast(reason, 'info');
  }

  /* ------------------------------ 详情 ------------------------------ */
  function emptyDetail() {
    const stats = store.stats();
    return `<div class="detail-empty">
      <div class="empty-illustration" aria-hidden="true"></div>
      <h2>未选择学生</h2>
      <p>点击三维场景中的学生，或从左侧名单、搜索结果中选择，查看学习状态、坐姿分析、拍题记录与错误总结。</p>
      <dl class="overview">
        <div><dt>在座</dt><dd>${stats.seated}/${stats.roster}</dd></div>
        <div><dt>在线</dt><dd>${stats.online}</dd></div>
        <div><dt>空座</dt><dd>${stats.empty}</dd></div>
        <div><dt>拍题记录</dt><dd>${stats.photos}</dd></div>
      </dl>
      <p class="disclaimer">演示数据，未接入真实设备；姿态提示不推断心理专注度，也不作医学判断。</p>
    </div>`;
  }

  function headerHtml(snapshot, student, seatId) {
    return `<div class="detail-head">
      <div class="avatar" aria-hidden="true">${esc(student.name.slice(0, 1))}</div>
      <div class="who">
        <strong>${esc(student.name)}</strong>
        <span>${esc(student.studentNo)} · ${seatId ? `${esc(seatId)} 座` : '未排座'}</span>
      </div>
      <span class="pill ${student.online ? 'ok' : 'muted'}">${esc(student.learning.status)}</span>
      <button type="button" class="icon-btn" data-focus="${seatId || ''}" ${seatId ? '' : 'disabled'} title="定位到座位">定位</button>
    </div>`;
  }

  function tabsHtml(snapshot, student, paused) {
    const tabs = [
      { id: 'learning', label: '学习状态', badge: '' },
      { id: 'posture', label: '坐姿分析', badge: paused ? '暂停' : student.posture.attention ? '关注' : '' },
      { id: 'photos', label: '拍题记录', badge: student.photos.length ? String(student.photos.length) : '' },
      { id: 'errors', label: '错误总结', badge: student.errors.categories.length ? String(student.errors.categories.length) : '' },
    ];
    return `<div class="tabs" role="tablist">${tabs
      .map(
        (tab) => `<button type="button" role="tab" class="tab ${activeTab === tab.id ? 'active' : ''}" data-tab="${tab.id}" aria-selected="${activeTab === tab.id}">
          ${tab.label}${tab.badge ? `<span class="tab-badge">${esc(tab.badge)}</span>` : ''}
        </button>`
      )
      .join('')}</div>`;
  }

  function learningBody(student) {
    const { learning } = student;
    return `<section class="block">
        <div class="kv"><span>当前科目</span><strong>${esc(learning.subject)}</strong></div>
        <div class="kv"><span>学习任务</span><strong>${esc(learning.task)}</strong></div>
        <div class="progress" role="img" aria-label="任务进度 ${learning.progress}%"><i style="width:${learning.progress}%"></i></div>
        <p class="muted">任务进度 ${learning.progress}% · ${esc(learning.since)} 开始 · 最近同步 ${esc(learning.lastSync)}</p>
      </section>
      <section class="block">
        <h3>今日时间线</h3>
        <ol class="timeline">${learning.timeline
          .map(
            (item) => `<li><time>${esc(item.time)}</time><div><strong>${esc(item.label)}</strong><span>${esc(item.detail)}</span></div></li>`
          )
          .join('')}</ol>
      </section>`;
  }

  function postureBody(student, paused) {
    const last = student.posture.samples.length ? student.posture.samples[student.posture.samples.length - 1].time : '—';
    const levelClass = student.posture.attention ? 'warn' : student.posture.level === 'unknown' ? 'muted' : 'ok';
    return `${paused ? '<div class="pause-banner"><strong>拍题模式 · 坐姿采样已暂停</strong><span>拍题期间暂停坐姿采样和判定。切回坐姿模式后恢复。</span></div>' : ''}
      <section class="block">
        <div class="posture-head">
          <span class="pill ${levelClass}">${esc(student.posture.label)}</span>
          <span class="muted">最近采样 ${esc(last)}</span>
        </div>
        <p>${esc(student.posture.note)}</p>
      </section>
      <section class="block">
        <h3>采样序列 <span class="muted">${paused ? '（已暂停）' : '近 60 分钟'}</span></h3>
        <div class="samples ${paused ? 'paused' : ''}">
          ${student.posture.samples.length
            ? student.posture.samples
                .map(
                  (sample) => `<div class="sample ${sample.level}"><time>${esc(sample.time)}</time><span>${esc(
                    { good: '平稳', lean: '前倾', tilt: '侧倾', away: '离座', unknown: '无采样' }[sample.level] || sample.level
                  )}</span></div>`
                )
                .join('')
            : '<p class="empty">暂无坐姿采样</p>'}
        </div>
        ${paused ? '<p class="muted small">暂停期间不写入新样本，历史样本仅为演示。</p>' : ''}
      </section>
      <p class="disclaimer">${esc(student.posture.disclaimer)}</p>`;
  }

  function photosBody(student) {
    if (!student.photos.length) {
      return `<div class="empty-state"><strong>暂无拍题记录</strong><p>该生今天还没有拍题，或设备处于离线/未到校状态。</p></div>`;
    }
    return `<section class="block photo-list">${student.photos
      .map((photo) => {
        const open = openPhotoId === photo.id;
        return `<details class="photo" data-photo="${photo.id}" ${open ? 'open' : ''}>
          <summary>
            <span class="photo-time">${esc(photo.time)}</span>
            <span class="photo-subject">${esc(photo.subject)}</span>
            <span class="photo-paper">${esc(photo.paperNo)}</span>
            <span class="pill ${STATUS_CLASS[photo.status] || 'muted'}">${esc(photo.status)}</span>
          </summary>
          <div class="photo-body">
            <div class="paper">
              <span class="paper-title">${esc(photo.subject)} · ${esc(photo.paperNo)}</span>
              <p>${esc(photo.question)}</p>
              <div class="paper-lines" aria-hidden="true"></div>
            </div>
            <div class="field"><span>识别文字</span><p>${esc(photo.ocr)}</p></div>
            <div class="field"><span>批改</span><p>${esc(photo.feedback)}</p></div>
            <div class="field"><span>订正</span><p>${esc(photo.correction)}</p></div>
          </div>
        </details>`;
      })
      .join('')}</section>`;
  }

  function errorsBody(student) {
    const { errors } = student;
    if (!errors.categories.length) {
      return `<div class="empty-state"><strong>暂无错误记录</strong><p>最近一次拍题没有需要汇总的错误，继续完成练习即可。</p></div>`;
    }
    return `<section class="block">
        <p class="muted">汇总时间 ${esc(errors.updatedAt)} · 共 ${errors.categories.length} 类</p>
        <div class="error-list">${errors.categories
          .map(
            (category) => `<article class="error-card">
              <header><strong>${esc(category.name)}</strong><span class="count">${category.count} 次</span></header>
              <p>${esc(category.suggestion)}</p>
              <div class="related">${
                category.related.length
                  ? category.related
                      .map((id) => `<button type="button" class="link" data-related="${esc(id)}">关联题目 ${esc(id.replace(/^ph-/, ''))}</button>`)
                      .join('')
                  : '<span class="muted small">无关联题目</span>'
              }</div>
            </article>`
          )
          .join('')}</div>
      </section>
      <p class="disclaimer">${esc(errors.note)}</p>`;
  }

  function deskCard(student, seatId, paused) {
    if (!seatId) {
      return `<section class="desk-card muted-card">
        <div class="desk-head"><strong>智慧课桌</strong><span>未排座</span></div>
        <p>该生当前没有座位，因此没有绑定的课桌设备。换座模式可把已就座学生移到空座。</p>
      </section>`;
    }
    const deskId = deskIdOfSeat(seatId);
    const mode = paused ? 'capture' : 'seated';
    return `<section class="desk-card">
      <div class="desk-head"><strong>智慧课桌</strong><span>${esc(deskId)}</span></div>
      <button type="button" data-inspect-desk class="inspect-desk">近看课桌</button>
      <p class="desk-spec">1.0 × 0.65 m 圆角浅木桌面 · 桌面高 0.72 m · 7″ 倾斜竖屏与支座 · 双节伸缩摄像头 · 后下方通风设备舱</p>
      <div class="seg" role="group" aria-label="摄像头模式">
        <button type="button" data-desk-mode="seated" aria-pressed="${mode === 'seated'}">坐姿模式</button>
        <button type="button" data-desk-mode="capture" aria-pressed="${mode === 'capture'}">拍题模式</button>
      </div>
      <p class="desk-note">${
        paused
          ? '立柱升高，横臂前伸，镜头向下对准 A4 纸面。坐姿采样已暂停。'
          : '坐姿模式：镜头朝向学生，仅输出演示用姿态提示，不推断心理状态。'
      }</p>
    </section>`;
  }

  function renderDetail() {
    const snapshot = store.getSnapshot();
    const student = snapshot.selectedStudentId ? getStudent(snapshot.selectedStudentId) : null;
    if (!student) {
      detail.innerHTML = emptyDetail();
      return;
    }
    const seatId = store.seatOfStudent(student.id);
    const paused = seatId ? store.deskMode(seatId) === 'capture' : false;
    const body =
      activeTab === 'posture'
        ? postureBody(student, paused)
        : activeTab === 'photos'
          ? photosBody(student)
          : activeTab === 'errors'
            ? errorsBody(student)
            : learningBody(student);
    detail.innerHTML = `${headerHtml(snapshot, student, seatId)}${tabsHtml(snapshot, student, paused)}<div class="tab-body">${body}</div>${deskCard(student, seatId, paused)}`;
  }

  /* ------------------------------ 历史 / 存储 ------------------------------ */
  function renderHistory() {
    const snapshot = store.getSnapshot();
    undoBtn.disabled = snapshot.history.length === 0;
    if (!snapshot.history.length) {
      historyList.innerHTML = '<p class="empty">还没有换座记录</p>';
      return;
    }
    historyList.innerHTML = snapshot.history
      .slice()
      .reverse()
      .map((entry) => {
        const a = getStudent(entry.a.studentId);
        const b = getStudent(entry.b.studentId);
        return `<div class="history-item"><time>${esc(timeOf(entry.at))}</time><span>${entry.a.seatId} ${a ? esc(a.name) : '空座'} ↔ ${entry.b.seatId} ${b ? esc(b.name) : '空座'}</span></div>`;
      })
      .join('');
  }

  function renderStorage() {
    const { storageStatus } = store.getSnapshot();
    const messages = {
      unavailable: '本地存储不可用：换座只在本次会话有效，刷新后会恢复默认座位。',
      corrupt: '检测到损坏或重复的换座记录，已忽略并恢复默认座位。',
    };
    const message = messages[storageStatus] || '';
    storageNote.hidden = !message;
    storageNote.textContent = message;
    footStorage.textContent = message ? '换座记录：仅本次会话' : '换座记录：已本地保存';
  }

  function renderMode() {
    const snapshot = store.getSnapshot();
    swapToggle.setAttribute('aria-pressed', String(snapshot.swapMode));
    swapToggle.classList.toggle('active', snapshot.swapMode);
    modeFlag.hidden = !snapshot.swapMode;
    canvas.classList.toggle('swap-mode', snapshot.swapMode);
    document.body.classList.toggle('swap-mode', snapshot.swapMode);
  }

  function renderAll() {
    renderKpis();
    renderFilters();
    renderRoster();
    renderSwapPanel();
    renderDetail();
    renderHistory();
    renderStorage();
    renderMode();
    ringSeat();
  }

  /* ------------------------------ 交互：名单 / 筛选 / 搜索 ------------------------------ */
  function selectStudent(studentId, { focus = false } = {}) {
    store.selectStudent(studentId);
    if (studentId && focus) {
      const seatId = store.seatOfStudent(studentId);
      if (seatId) scene.focusSeat(seatId);
    }
    if (studentId && window.matchMedia('(max-width: 1000px)').matches) {
      detail.classList.add('open');
      rail.classList.remove('open');
    }
  }

  roster.addEventListener('click', (event) => {
    const item = event.target.closest('[data-student]');
    if (item) {
      selectStudent(item.dataset.student, { focus: false });
      return;
    }
    const focus = event.target.closest('[data-focus]');
    if (focus && focus.dataset.focus) scene.focusSeat(focus.dataset.focus);
  });

  filters.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-filter]');
    if (!chip) return;
    filterId = chip.dataset.filter;
    store.selectStudent(null);
    renderFilters();
    renderRoster();
  });

  kpis.addEventListener('click', (event) => {
    const item = event.target.closest('[data-filter]');
    if (!item) return;
    filterId = item.dataset.filter;
    renderFilters();
    renderRoster();
  });

  search.addEventListener('input', () => {
    query = search.value.trim();
    renderRoster();
  });

  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const term = search.value.trim().toLowerCase();
    if (!term) return;
    const match = store.students.find((student) => {
      const seatId = store.seatOfStudent(student.id) || '';
      return `${student.name} ${student.studentNo} ${seatId}`.toLowerCase().includes(term);
    });
    if (match) {
      selectStudent(match.id, { focus: true });
      searchHint.textContent = `已定位 ${match.name}`;
    } else {
      toast('没有找到匹配的学生', 'warn');
    }
  });

  /* ------------------------------ 交互：详情 ------------------------------ */
  detail.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (tab) {
      activeTab = tab.dataset.tab;
      openPhotoId = null;
      renderDetail();
      return;
    }
    if (event.target.closest('[data-inspect-desk]')) {
      const studentId = store.getSnapshot().selectedStudentId;
      const seatId = studentId ? store.seatOfStudent(studentId) : null;
      if (seatId) {
        scene.inspectDesk(seatId);
        if (window.matchMedia('(max-width: 1000px)').matches) detail.classList.remove('open');
      }
      return;
    }
    const mode = event.target.closest('[data-desk-mode]');
    if (mode) {
      const studentId = store.getSnapshot().selectedStudentId;
      const seatId = studentId ? store.seatOfStudent(studentId) : null;
      if (!seatId) return;
      const next = mode.dataset.deskMode;
      store.setDeskMode(seatId, next);
      scene.setDeskMode(seatId, next);
      toast(next === 'capture' ? '已切到拍题模式：坐姿采样暂停' : '已切回坐姿模式：恢复采样', 'ok');
      return;
    }
    const related = event.target.closest('[data-related]');
    if (related) {
      openPhotoId = related.dataset.related;
      activeTab = 'photos';
      renderDetail();
      return;
    }
    const focus = event.target.closest('[data-focus]');
    if (focus && focus.dataset.focus) scene.focusSeat(focus.dataset.focus);
  });

  /* ------------------------------ 交互：视角 / 换座 / 撤销 ------------------------------ */
  document.querySelectorAll('[data-view]').forEach((button) => {
    button.addEventListener('click', () => {
      const view = button.dataset.view;
      if (view === 'reset') {
        scene.resetView();
        scene.zoomBy(1);
      } else {
        scene.setView(view === 'top' ? 'top' : 'iso');
      }
    });
  });

  document.querySelectorAll('[data-zoom]').forEach((button) => {
    button.addEventListener('click', () => scene.zoomBy(button.dataset.zoom === 'in' ? 1.18 : 0.85));
  });

  swapToggle.addEventListener('click', () => {
    const next = !store.getSnapshot().swapMode;
    swapSource = null;
    store.setSwapMode(next);
    if (!next) {
      scene.setHoverSeat(null);
      toast('已退出换座模式', 'info');
    } else {
      toast('换座模式：拖动学生，或选学生后选目标座位', 'info');
    }
  });

  undoBtn.addEventListener('click', () => {
    const result = store.undo();
    if (!result.ok) {
      toast(result.reason === 'inconsistent' ? '该条历史与当前座位不一致，已丢弃且未修改座位' : '没有可撤销的换座', 'warn');
      return;
    }
    scene.syncPositions({ animate: true });
    ringSeat();
    const [a, b] = [result.entry.a.seatId, result.entry.b.seatId];
    toast(`已撤销 ${a} ↔ ${b} 的换座`, 'ok');
  });

  swapPanel.querySelector('#swap-exec').addEventListener('click', () => {
    const studentId = store.getSnapshot().selectedStudentId;
    if (!studentId) {
      toast('请先在名单或场景中选择学生', 'warn');
      return;
    }
    const from = store.seatOfStudent(studentId);
    if (!from) {
      toast('该生尚未排座，暂不能换座', 'warn');
      return;
    }
    commitSwap(from, swapTarget.value);
  });

  swapPanel.querySelector('#swap-cancel').addEventListener('click', () => {
    swapSource = null;
    ringSeat();
    renderSwapPanel();
    toast('已取消换座选择', 'info');
  });

  $('toggle-rail').addEventListener('click', () => {
    rail.classList.toggle('open');
    detail.classList.remove('open');
  });
  $('toggle-detail').addEventListener('click', () => {
    detail.classList.toggle('open');
    rail.classList.remove('open');
  });

  /* ------------------------------ 交互：三维画布 ------------------------------ */
  function localSeat(seatId) {
    return seatId ? seatById(seatId) : null;
  }

  function handleSwapClick(seatId) {
    const snapshot = store.getSnapshot();
    if (!swapSource) {
      const studentId = snapshot.assignments[seatId];
      if (!studentId) {
        toast('空座不能作为换座起点，请选择有学生的座位', 'warn');
        return;
      }
      swapSource = seatId;
      store.selectStudent(studentId);
      ringSeat();
      renderSwapPanel();
      toast(`已选 ${getStudent(studentId)?.name || ''}（${seatId}），再点目标座位`, 'info');
      return;
    }
    if (swapSource === seatId) {
      swapSource = null;
      ringSeat();
      renderSwapPanel();
      toast('已取消起点选择', 'info');
      return;
    }
    const from = swapSource;
    swapSource = null;
    commitSwap(from, seatId);
  }

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button === 2 || event.button === 1) {
      canvas.setPointerCapture(event.pointerId);
      gesture = { kind: 'pan', x: event.clientX, y: event.clientY, moved: false };
      event.preventDefault();
      return;
    }
    if (event.button !== 0) return;
    const snapshot = store.getSnapshot();
    const seatId = scene.pickSeatAt(event.clientX, event.clientY);
    if (snapshot.swapMode) {
      gesture = {
        kind: 'swap',
        seatId,
        studentId: seatId ? snapshot.assignments[seatId] : null,
        startX: event.clientX,
        startY: event.clientY,
        dragging: false,
        hover: null,
      };
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    if (seatId) {
      gesture = { kind: 'select', seatId, startX: event.clientX, startY: event.clientY };
      return;
    }
    gesture = { kind: 'orbit', startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false };
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!gesture) return;
    if (gesture.kind === 'orbit') {
      const dx = event.clientX - gesture.lastX;
      const dy = event.clientY - gesture.lastY;
      gesture.lastX = event.clientX;
      gesture.lastY = event.clientY;
      if (Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 3) gesture.moved = true;
      scene.orbit(dx, dy);
      return;
    }
    if (gesture.kind === 'pan') {
      scene.pan(event.clientX - gesture.x, event.clientY - gesture.y);
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      gesture.moved = true;
      return;
    }
    if (gesture.kind === 'swap') {
      const distance = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
      if (!gesture.dragging && gesture.studentId && distance > DRAG_THRESHOLD) {
        gesture.dragging = scene.beginDrag(gesture.studentId);
        if (gesture.dragging) scene.setHoverSeat(gesture.seatId);
      }
      if (gesture.dragging) {
        scene.updateDrag(event.clientX, event.clientY);
        const hover = scene.pickSeatAt(event.clientX, event.clientY);
        if (hover !== gesture.hover) {
          gesture.hover = hover;
          scene.setHoverSeat(hover && hover !== gesture.seatId ? hover : null);
        }
      }
    }
  });

  function finishGesture(event) {
    if (!gesture) return;
    const current = gesture;
    gesture = null;
    if (current.kind === 'swap') {
      if (current.dragging) {
        scene.endDrag();
        scene.setHoverSeat(null);
        const target = scene.pickSeatAt(event.clientX, event.clientY);
        if (!target) {
          toast('未在座位区域松手，映射未改变', 'warn');
        } else if (target === current.seatId) {
          toast('同一座位无需交换，映射未改变', 'warn');
        } else {
          commitSwap(current.seatId, target);
        }
      } else if (current.seatId) {
        handleSwapClick(current.seatId);
      } else {
        toast('请点选座位，或从有学生的座位开始拖动', 'warn');
      }
      return;
    }
    if (current.kind === 'select') {
      const moved = Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > 3;
      if (moved) return;
      const snapshot = store.getSnapshot();
      const studentId = snapshot.assignments[current.seatId];
      if (studentId) {
        selectStudent(studentId);
        scene.setSelectedSeat(current.seatId);
      } else {
        store.selectStudent(null);
        toast(`空座 ${current.seatId} · 换座模式下可移入学生`, 'info');
      }
      return;
    }
    if (current.kind === 'orbit' && !current.moved) {
      const seatId = scene.pickSeatAt(event.clientX, event.clientY);
      if (!seatId) {
        store.selectStudent(null);
        scene.setSelectedSeat(null);
      }
    }
  }

  canvas.addEventListener('pointerup', (event) => {
    finishGesture(event);
  });

  canvas.addEventListener('pointercancel', () => {
    if (gesture && gesture.dragging) {
      scene.endDrag();
      scene.setHoverSeat(null);
    }
    gesture = null;
    renderSwapPanel();
    toast('操作已取消，映射未改变', 'info');
  });

  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    scene.zoomBy(event.deltaY > 0 ? 0.92 : 1.08);
  }, { passive: false });

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const swapGesture = gesture && gesture.kind === 'swap';
    if (!swapGesture && !swapSource) return;
    cancelSwapSelection();
    event.preventDefault();
  });

  /* ------------------------------ 订阅 ------------------------------ */
  store.subscribe(({ type, detail: info }) => {
    if (type === 'swap' || type === 'undo') {
      scene.syncPositions({ animate: true });
      ringSeat();
      if (type === 'swap') {
        const name = info.entry.a.studentId ? getStudent(info.entry.a.studentId)?.name : '';
        if (name) searchHint.textContent = `已移动 ${name}`;
      }
    }
    if (type === 'desk-mode') {
      scene.setDeskMode(info.seatId, info.mode);
    }
    if (type === 'storage' && info.status === 'unavailable') {
      toast('本地存储不可用，换座仅在本次会话生效', 'warn');
    }
    if (type === 'storage' && info.status === 'corrupt') {
      toast('已忽略损坏的换座记录，恢复默认座位', 'warn');
    }
    if (type === 'undo-rejected') {
      toast('该条历史与当前座位不一致，已丢弃，座位未修改', 'warn');
    }
    renderAll();
  });

  renderAll();
  if (store.getSnapshot().storageStatus === 'corrupt') {
    toast('检测到损坏的本地换座记录，已恢复默认座位', 'warn');
  } else if (store.getSnapshot().historyDropped) {
    toast('已忽略与当前座位不一致的换座历史，座位保持不变', 'warn');
  }

  return { renderAll, toast, openDetail: () => detail.classList.add('open') };
}
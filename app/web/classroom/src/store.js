/**
 * 座位分配状态机（与渲染、UI 解耦）。
 *
 * 核心不变量：
 * - 学生数据只按 studentId 存取；座位 → 学生是映射，学生 → 记录是实体引用。
 * - 每次换座是一次原子提交：生成新的 assignments 对象，绝不原地修改。
 * - 课桌设备 id 由座位派生（DESK-A1），换座只换人不换设备。
 * - 持久化失败/损坏不阻塞课堂，降级为「仅本次会话」并明确提示。
 */

import { buildDefaultAssignments, getStudent } from './students.js';

export const STORAGE_KEY = 'smart-classroom.assignments.v1';
export const HISTORY_LIMIT = 40;

const DESK_MODES = new Set(['seated', 'capture']);

function defaultDeskModes(seatIds) {
  return Object.fromEntries(seatIds.map((seatId) => [seatId, 'seated']));
}

/** 座位映射必须无重复学生、且学生 id 合法。 */
function mappingIsConsistent(mapping, seatIds, studentSet) {
  const seen = new Set();
  for (const seatId of seatIds) {
    const value = mapping[seatId] ?? null;
    if (value === null) continue;
    if (!studentSet.has(value) || seen.has(value)) return false;
    seen.add(value);
  }
  return true;
}

/** 单条历史是否结构合法（座位不同、学生存在、前后不重复）。 */
function entryIsStructurallyValid(entry, seatSet, studentSet) {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.at !== 'string') return false;
  if (!entry.a || !entry.b) return false;
  const { seatId: aSeat, studentId: aStudent } = entry.a;
  const { seatId: bSeat, studentId: bStudent } = entry.b;
  if (!seatSet.has(aSeat) || !seatSet.has(bSeat) || aSeat === bSeat) return false;
  if (aStudent !== null && !studentSet.has(aStudent)) return false;
  if (bStudent !== null && !studentSet.has(bStudent)) return false;
  if (aStudent === null && bStudent === null) return false;
  if (aStudent !== null && aStudent === bStudent) return false;
  return true;
}

/**
 * 校验从 localStorage 读到的对象。
 *
 * 历史不能只做「字段合法」检查：一条伪造的、看似合法但与当前 assignments 不一致的
 * 记录，会让 undo 把学生写回两个座位。这里把历史当作「换座前快照链」反向重放：
 * 最新一条的 before 状态必须能还原出当前映射，任何一环不吻合就整段丢弃历史。
 */
export function validatePersistedPayload(payload, { seatIds, students }) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.v !== 1) return null;
  const assignments = payload.assignments;
  if (!assignments || typeof assignments !== 'object' || Array.isArray(assignments)) return null;

  const seatSet = new Set(seatIds);
  const studentSet = new Set(students.map((student) => student.id));
  const keys = Object.keys(assignments);
  if (keys.length !== seatIds.length) return null;
  for (const key of keys) {
    if (!seatSet.has(key)) return null;
  }

  const seen = new Set();
  const normalized = {};
  for (const seatId of seatIds) {
    if (!(seatId in assignments)) return null;
    const value = assignments[seatId];
    if (value === null) {
      normalized[seatId] = null;
      continue;
    }
    if (typeof value !== 'string' || !studentSet.has(value)) return null;
    if (seen.has(value)) return null; // 当前映射本身重复
    seen.add(value);
    normalized[seatId] = value;
  }

  const rawHistory = Array.isArray(payload.history) ? payload.history.slice(-HISTORY_LIMIT) : [];
  const entries = [];
  for (const entry of rawHistory) {
    if (!entryIsStructurallyValid(entry, seatSet, studentSet)) {
      entries.length = 0;
      break;
    }
    entries.push({
      id: typeof entry.id === 'string' ? entry.id : `h-${entries.length + 1}`,
      at: entry.at,
      a: { seatId: entry.a.seatId, studentId: entry.a.studentId ?? null },
      b: { seatId: entry.b.seatId, studentId: entry.b.studentId ?? null },
    });
  }

  // 反向重放：当前映射必须正好是最后一条记录的 after 状态。
  let working = { ...normalized };
  const verified = [];
  let dropped = entries.length !== rawHistory.length;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    const afterMatches =
      working[entry.a.seatId] === entry.b.studentId && working[entry.b.seatId] === entry.a.studentId;
    if (!afterMatches) {
      dropped = true;
      break;
    }
    working = {
      ...working,
      [entry.a.seatId]: entry.a.studentId,
      [entry.b.seatId]: entry.b.studentId,
    };
    if (!mappingIsConsistent(working, seatIds, studentSet)) {
      dropped = true;
      break;
    }
    verified.unshift(entry);
  }

  return {
    assignments: normalized,
    history: dropped ? [] : verified,
    historyDropped: dropped,
  };
}

export function createStore({ seatIds, students, storage = null, now = () => new Date() }) {
  const listeners = new Set();
  const validStudent = new Map(students.map((student) => [student.id, student]));
  const studentSet = new Set(validStudent.keys());
  let storageStatus = 'ok';
  let persisted = false;
  let seq = 0;

  const state = {
    assignments: buildDefaultAssignments(seatIds),
    studentSeat: new Map(),
    selectedStudentId: null,
    swapMode: false,
    deskModes: defaultDeskModes(seatIds),
    history: [],
    historyDropped: false,
    storageStatus,
    persisted,
  };

  function rebuildIndex() {
    state.studentSeat = new Map();
    for (const [seatId, studentId] of Object.entries(state.assignments)) {
      if (studentId) state.studentSeat.set(studentId, seatId);
    }
  }

  function emit(type, detail = null) {
    const snapshot = getSnapshot();
    for (const listener of listeners) {
      try {
        listener({ type, detail, state: snapshot });
      } catch (error) {
        console.error('[classroom] listener failed', error);
      }
    }
  }

  function getSnapshot() {
    return {
      assignments: { ...state.assignments },
      selectedStudentId: state.selectedStudentId,
      swapMode: state.swapMode,
      deskModes: { ...state.deskModes },
      history: state.history.map((entry) => ({ ...entry, a: { ...entry.a }, b: { ...entry.b } })),
      historyDropped: state.historyDropped,
      storageStatus: state.storageStatus,
      persisted: state.persisted,
    };
  }

  function setStorageStatus(next, detail) {
    if (state.storageStatus === next) return;
    state.storageStatus = next;
    storageStatus = next;
    emit('storage', { status: next, ...detail });
  }

  function persist() {
    if (!storage) {
      setStorageStatus('unavailable');
      return false;
    }
    const payload = { v: 1, savedAt: now().toISOString(), assignments: state.assignments, history: state.history };
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(payload));
      state.persisted = true;
      persisted = true;
      setStorageStatus('ok');
      return true;
    } catch (error) {
      state.persisted = false;
      persisted = false;
      setStorageStatus('unavailable');
      return false;
    }
  }

  function restore() {
    if (!storage) {
      setStorageStatus('unavailable');
      return;
    }
    let raw = null;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch (error) {
      setStorageStatus('unavailable');
      return;
    }
    if (!raw) return;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      parsed = null;
    }
    const normalized = parsed && validatePersistedPayload(parsed, { seatIds, students });
    if (!normalized) {
      setStorageStatus('corrupt');
      return;
    }
    state.assignments = normalized.assignments;
    state.history = normalized.history;
    state.historyDropped = Boolean(normalized.historyDropped);
    state.persisted = true;
    persisted = true;
    rebuildIndex();
    setStorageStatus('restored');
  }

  function commit(type, detail) {
    rebuildIndex();
    persist();
    emit(type, detail);
    return detail;
  }

  function selectStudent(studentId) {
    const next = studentId && validStudent.has(studentId) ? studentId : null;
    if (state.selectedStudentId === next) return;
    state.selectedStudentId = next;
    emit('select', { studentId: next });
  }

  function setSwapMode(on) {
    const next = Boolean(on);
    if (state.swapMode === next) return;
    state.swapMode = next;
    emit('swap-mode', { swapMode: next });
  }

  function seatOfStudent(studentId) {
    return state.studentSeat.get(studentId) || null;
  }

  function studentAtSeat(seatId) {
    const studentId = state.assignments[seatId];
    return studentId ? validStudent.get(studentId) || null : null;
  }

  function seatOfDesk(deskId) {
    const seatId = typeof deskId === 'string' && deskId.startsWith('DESK-') ? deskId.slice(5) : deskId;
    return seatIds.includes(seatId) ? seatId : null;
  }

  function deskMode(seatId) {
    return state.deskModes[seatId] || 'seated';
  }

  /** 原子换座（含移动到空座）。返回 {ok, reason} ，失败时不产生任何变更。 */
  function swap(seatA, seatB) {
    if (!seatIds.includes(seatA) || !seatIds.includes(seatB)) {
      emit('reject', { reason: 'invalid', seatA, seatB });
      return { ok: false, reason: 'invalid' };
    }
    if (seatA === seatB) {
      emit('reject', { reason: 'same', seatA, seatB });
      return { ok: false, reason: 'same' };
    }
    const studentA = state.assignments[seatA];
    const studentB = state.assignments[seatB];
    if (!studentA && !studentB) {
      emit('reject', { reason: 'empty-both', seatA, seatB });
      return { ok: false, reason: 'empty-both' };
    }

    const entry = {
      id: `swap-${++seq}-${seatA}-${seatB}`,
      at: now().toISOString(),
      a: { seatId: seatA, studentId: studentA },
      b: { seatId: seatB, studentId: studentB },
    };
    state.assignments = { ...state.assignments, [seatA]: studentB, [seatB]: studentA };
    state.history = [...state.history, entry].slice(-HISTORY_LIMIT);
    commit('swap', { entry, seatA, seatB });
    return { ok: true, entry };
  }

  /**
   * 撤销最后一条换座。撤销前再次核对：
   * 1) 当前映射确实是该记录的 after 状态；
   * 2) 还原后的映射没有重复学生 / 未知学生。
   * 任一不满足就只丢弃该条历史，绝不写回一个重复映射。
   */
  function undo() {
    const entry = state.history[state.history.length - 1];
    if (!entry) return { ok: false, reason: 'empty' };
    const currentMatches =
      state.assignments[entry.a.seatId] === entry.b.studentId &&
      state.assignments[entry.b.seatId] === entry.a.studentId;
    const candidate = {
      ...state.assignments,
      [entry.a.seatId]: entry.a.studentId,
      [entry.b.seatId]: entry.b.studentId,
    };
    if (!currentMatches || !mappingIsConsistent(candidate, seatIds, studentSet)) {
      state.history = state.history.slice(0, -1);
      rebuildIndex();
      persist();
      emit('undo-rejected', { entry });
      return { ok: false, reason: 'inconsistent' };
    }
    state.assignments = candidate;
    state.history = state.history.slice(0, -1);
    commit('undo', { entry });
    return { ok: true, entry };
  }

  function setDeskMode(seatId, mode) {
    if (!seatIds.includes(seatId) || !DESK_MODES.has(mode)) return { ok: false, reason: 'invalid' };
    if (state.deskModes[seatId] === mode) return { ok: true, unchanged: true };
    state.deskModes = { ...state.deskModes, [seatId]: mode };
    emit('desk-mode', { seatId, mode });
    return { ok: true };
  }

  function stats() {
    let seated = 0;
    let online = 0;
    let attention = 0;
    for (const student of students) {
      const seatId = state.studentSeat.get(student.id);
      if (!seatId) continue;
      seated += 1;
      if (student.online) online += 1;
      if (student.online && student.posture.attention) attention += 1;
    }
    return {
      roster: students.length,
      seated,
      empty: seatIds.length - seated,
      online,
      attention,
      photos: students.reduce((sum, student) => sum + student.photos.length, 0),
    };
  }

  rebuildIndex();
  restore();
  return {
    getSnapshot,
    getStudent,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    selectStudent,
    setSwapMode,
    swap,
    undo,
    setDeskMode,
    deskMode,
    seatOfStudent,
    studentAtSeat,
    seatOfDesk,
    stats,
    seatIds,
    students,
  };
}
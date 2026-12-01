/**
 * 纯状态测试（零依赖，node tests/state.test.mjs）。
 * 覆盖：双人交换 / 空座移动 / 同座与非法座位 / 撤销 / 持久化与损坏数据 /
 * 学生数据按 studentId 绑定且不随换座改变。
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SEATS, deskIdOfSeat } from '../../web/classroom/src/spec.js';
import { STUDENTS, DEMO_CLOCK } from '../../web/classroom/src/students.js';
import { createStore, validatePersistedPayload, STORAGE_KEY } from '../../web/classroom/src/store.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(dirname(HERE));
const EVIDENCE = join(ROOT, 'verification', 'classroom');
const SEAT_IDS = SEATS.map((seat) => seat.id);
const FIXED_NOW = () => new Date('2026-11-16T10:20:00+08:00');

const results = [];
let failures = 0;

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'passed' });
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    results.push({ name, status: 'failed', error: String(error && error.stack ? error.stack : error) });
    console.error(`FAIL ${name}\n${error && error.stack ? error.stack : error}`);
  }
}

class MemoryStorage {
  constructor(seed = {}) {
    this.map = new Map(Object.entries(seed));
    this.writes = 0;
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.writes += 1;
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

class BrokenStorage {
  getItem() {
    throw new Error('storage blocked');
  }
  setItem() {
    throw new Error('storage blocked');
  }
}

function makeStore(storage = new MemoryStorage()) {
  return createStore({ seatIds: SEAT_IDS, students: STUDENTS, storage, now: FIXED_NOW });
}

function snapshotJson() {
  return JSON.stringify(STUDENTS);
}

const initialJson = snapshotJson();

/* ---------------------------------------------------------------- */
await test('默认布局：22 人在座、A6/D6 空座、2 名未排座学生', () => {
  const store = makeStore();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.assignments.A6, null);
  assert.equal(snapshot.assignments.D6, null);
  assert.equal(store.stats().seated, 22);
  assert.equal(store.stats().roster, 24);
  assert.equal(STUDENTS.filter((student) => !store.seatOfStudent(student.id)).length, 2);
});

await test('双人交换：映射互换、课桌设备不变、学生记录跟随 studentId', () => {
  const store = makeStore();
  const before = store.getSnapshot();
  const studentA1 = before.assignments.A1;
  const studentA2 = before.assignments.A2;
  assert.ok(studentA1 && studentA2);

  const result = store.swap('A1', 'A2');
  assert.equal(result.ok, true);
  const after = store.getSnapshot();
  assert.equal(after.assignments.A1, studentA2);
  assert.equal(after.assignments.A2, studentA1);

  // 设备 id 由座位派生，不随学生走
  assert.equal(deskIdOfSeat('A1'), 'DESK-A1');
  assert.equal(deskIdOfSeat('A2'), 'DESK-A2');

  // 学生实体与其拍题记录不因换座改变
  assert.equal(store.getStudent(studentA1).photos[0].studentId, studentA1);
  assert.equal(store.getStudent(studentA2).photos[0].studentId, studentA2);
  assert.equal(store.seatOfStudent(studentA1), 'A2');
  assert.equal(store.studentAtSeat('A2').id, studentA1);
  assert.equal(snapshotJson(), initialJson, '换座不得修改学生数据');
});

await test('空座移动：学生进入空座，原座位变空，撤销可还原', () => {
  const store = makeStore();
  const student = store.getSnapshot().assignments.A1;
  const result = store.swap('A1', 'A6');
  assert.equal(result.ok, true);
  assert.equal(store.getSnapshot().assignments.A6, student);
  assert.equal(store.getSnapshot().assignments.A1, null);
  assert.equal(store.seatOfStudent(student), 'A6');

  const undone = store.undo();
  assert.equal(undone.ok, true);
  assert.equal(store.getSnapshot().assignments.A1, student);
  assert.equal(store.getSnapshot().assignments.A6, null);
});

await test('同座 / 非法座位 / 双空座：全部拒绝且不写历史', () => {
  const store = makeStore();
  const before = store.getSnapshot().assignments;

  assert.deepEqual(store.swap('A1', 'A1'), { ok: false, reason: 'same' });
  assert.deepEqual(store.swap('A1', 'Z9'), { ok: false, reason: 'invalid' });
  assert.deepEqual(store.swap('A6', 'D6'), { ok: false, reason: 'empty-both' });

  const after = store.getSnapshot();
  assert.deepEqual(after.assignments, before);
  assert.equal(after.history.length, 0);
  assert.equal(after.persisted, false);
});

await test('撤销链：两次交换后逐条撤销回到初始映射', () => {
  const store = makeStore();
  const initial = store.getSnapshot().assignments;
  store.swap('A1', 'A2');
  store.swap('B1', 'B2');
  assert.equal(store.getSnapshot().history.length, 2);

  assert.equal(store.undo().ok, true);
  assert.equal(store.undo().ok, true);
  assert.deepEqual(store.getSnapshot().assignments, initial);
  assert.equal(store.getSnapshot().history.length, 0);
  assert.deepEqual(store.undo(), { ok: false, reason: 'empty' });
});

await test('持久化：换座后重建 store 可恢复映射与历史，且可继续撤销', () => {
  const storage = new MemoryStorage();
  const first = makeStore(storage);
  const studentA1 = first.getSnapshot().assignments.A1;
  first.swap('A1', 'A2');
  assert.ok(storage.writes > 0);

  const second = makeStore(storage);
  assert.equal(second.getSnapshot().storageStatus, 'restored');
  assert.equal(second.getSnapshot().assignments.A2, studentA1);
  assert.equal(second.getSnapshot().history.length, 1);

  assert.equal(second.undo().ok, true);
  assert.equal(second.getSnapshot().assignments.A1, studentA1);
  assert.equal(second.getSnapshot().assignments.A2 !== studentA1, true);
});

await test('损坏存储：非法 JSON 回退默认映射并标记 corrupt', () => {
  const storage = new MemoryStorage({ [STORAGE_KEY]: '{oops' });
  const store = makeStore(storage);
  assert.equal(store.getSnapshot().storageStatus, 'corrupt');
  const studentA1 = STUDENTS[0].id;
  assert.equal(store.getSnapshot().assignments.A1, studentA1);
});

await test('重复映射的持久化数据整体丢弃', () => {
  const assignments = Object.fromEntries(SEAT_IDS.map((seatId) => [seatId, null]));
  assignments.A1 = STUDENTS[0].id;
  assignments.A2 = STUDENTS[0].id;
  const storage = new MemoryStorage({
    [STORAGE_KEY]: JSON.stringify({ v: 1, assignments, history: [] }),
  });
  const store = makeStore(storage);
  assert.equal(store.getSnapshot().storageStatus, 'corrupt');
  assert.equal(store.getSnapshot().assignments.A1, STUDENTS[0].id);
  assert.notEqual(store.getSnapshot().assignments.A2, STUDENTS[0].id);
});

await test('伪造但字段合法的历史：与当前映射不一致时整段丢弃，undo 不产生重复学生', () => {
  const assignments = Object.fromEntries(SEAT_IDS.map((seatId) => [seatId, null]));
  assignments.A1 = 'stu-20240301';
  assignments.A2 = 'stu-20240302';
  assignments.A3 = 'stu-20240303';

  // 字段全部合法（座位存在、学生存在、座位不同），但 after 状态与当前映射不符；
  // 若直接回写会把 stu-20240303 同时放到 A1 与 A3。
  const forged = {
    v: 1,
    assignments,
    history: [
      {
        id: 'forged-1',
        at: '2026-11-16T02:00:00.000Z',
        a: { seatId: 'A1', studentId: 'stu-20240303' },
        b: { seatId: 'A2', studentId: 'stu-20240302' },
      },
    ],
  };

  const validated = validatePersistedPayload(forged, { seatIds: SEAT_IDS, students: STUDENTS });
  assert.ok(validated, '整体结构本身仍是合法的');
  assert.equal(validated.historyDropped, true);
  assert.deepEqual(validated.history, []);

  const storage = new MemoryStorage({ [STORAGE_KEY]: JSON.stringify(forged) });
  const store = makeStore(storage);
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.history.length, 0);
  assert.equal(snapshot.historyDropped, true);
  assert.equal(snapshot.storageStatus, 'restored');
  assert.deepEqual(snapshot.assignments.A1, 'stu-20240301');
  assert.deepEqual(snapshot.assignments.A3, 'stu-20240303');

  assert.deepEqual(store.undo(), { ok: false, reason: 'empty' });
  const after = store.getSnapshot().assignments;
  assert.equal(after.A1, 'stu-20240301');
  assert.equal(after.A3, 'stu-20240303');
  const ids = Object.values(after).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length, '撤销后不得出现重复学生');
});

await test('历史链部分损坏（中段与映射不符）时丢弃全部历史，保留当前映射', () => {
  const assignments = Object.fromEntries(SEAT_IDS.map((seatId) => [seatId, null]));
  assignments.A1 = 'stu-20240302';
  assignments.A2 = 'stu-20240301';
  assignments.B1 = 'stu-20240307';
  assignments.B2 = 'stu-20240308';

  const payload = {
    v: 1,
    assignments,
    history: [
      {
        id: 'h-1',
        at: '2026-11-16T02:00:00.000Z',
        a: { seatId: 'A1', studentId: 'stu-20240301' },
        b: { seatId: 'A2', studentId: 'stu-20240302' },
      },
      {
        // 与当前映射不符：B1/B2 实际仍是原学生
        id: 'h-2',
        at: '2026-11-16T02:05:00.000Z',
        a: { seatId: 'B1', studentId: 'stu-20240307' },
        b: { seatId: 'B2', studentId: 'stu-20240308' },
      },
    ],
  };
  const validated = validatePersistedPayload(payload, { seatIds: SEAT_IDS, students: STUDENTS });
  assert.equal(validated.historyDropped, true);
  assert.deepEqual(validated.history, []);
  assert.deepEqual(validated.assignments, assignments);
});

await test('无可用 localStorage：降级为仅本次会话，换座仍可用', () => {
  const store = makeStore(new BrokenStorage());
  assert.equal(store.getSnapshot().storageStatus, 'unavailable');
  assert.equal(store.getSnapshot().persisted, false);
  const result = store.swap('A1', 'A2');
  assert.equal(result.ok, true);
  assert.equal(store.getSnapshot().storageStatus, 'unavailable');
  assert.equal(store.getSnapshot().history.length, 1);
});

await test('历史容量上限：超过 40 条只保留最近 40 条', () => {
  const store = makeStore();
  const seats = ['A1', 'A2', 'A3', 'A4', 'A5', 'B1'];
  for (let i = 0; i < 45; i += 1) {
    store.swap(seats[i % 2], seats[(i % 2) + 1]);
  }
  assert.equal(store.getSnapshot().history.length, 40);
});

await test('演示数据固定时钟与确定性', () => {
  assert.equal(DEMO_CLOCK, '10:20');
  const again = JSON.stringify(STUDENTS);
  assert.equal(again, initialJson);
});

/* ---------------------------------------------------------------- */
mkdirSync(EVIDENCE, { recursive: true });
const summary = {
  suite: 'state',
  executedAt: new Date().toISOString(),
  passed: results.filter((item) => item.status === 'passed').length,
  failed: failures,
  total: results.length,
  results,
};
writeFileSync(join(EVIDENCE, 'state-tests.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(`\n${summary.passed}/${summary.total} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
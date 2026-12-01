/**
 * 应用装配：数据 → store → 三维场景 → UI，并暴露只读测试接口。
 */
import { SEATS } from './spec.js';
import { STUDENTS, getStudent } from './students.js';
import { createStore } from './store.js';
import { createClassroomScene } from './scene.js';
import { createUI } from './ui.js';

function usableStorage() {
  try {
    const probe = '__smart_classroom_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch (error) {
    return null;
  }
}

export async function startClassroom() {
  const canvas = document.getElementById('scene');
  if (!canvas) throw new Error('缺少 #scene 画布');

  const storage = usableStorage();
  const store = createStore({
    seatIds: SEATS.map((seat) => seat.id),
    students: STUDENTS,
    storage,
    now: () => new Date(),
  });

  const scene = createClassroomScene({ canvas, students: STUDENTS, store });
  const ui = createUI({ store, scene, canvas });

  // Keep selection and desk modes when navigating; stop rendering hidden views.
  let workspaceVisible = true;
  const updateVisibility = () => scene.setActive(workspaceVisible && !document.hidden);
  document.addEventListener('visibilitychange', updateVisibility);
  window.addEventListener('message', (event) => {
    if (window.parent === window || event.source !== window.parent || event.origin !== location.origin) return;
    if (event.data?.type !== 'paper:classroom-visibility' || typeof event.data.visible !== 'boolean') return;
    workspaceVisible = event.data.visible;
    updateVisibility();
  });
  updateVisibility();

  // 只读测试接口：仅用于把座位世界坐标投影成页面坐标、读取状态。
  // 真实点击 / 拖拽必须在页面上完成，不能调用这里改状态。
  window.__classroom = {
    ready: true,
    projectSeat: (seatId) => scene.projectSeat(seatId),
    hitTest: (clientX, clientY) => scene.pickSeatAt(clientX, clientY),
    getState: () => {
      const snapshot = store.getSnapshot();
      return {
        assignments: snapshot.assignments,
        selectedStudentId: snapshot.selectedStudentId,
        swapMode: snapshot.swapMode,
        deskModes: snapshot.deskModes,
        history: snapshot.history,
        historyDropped: snapshot.historyDropped,
        storageStatus: snapshot.storageStatus,
        renderFrame: scene.renderer.info.render.frame,
      };
    },
    stats: () => store.stats(),
    student: (studentId) => {
      const student = getStudent(studentId);
      return student ? { id: student.id, name: student.name, studentNo: student.studentNo, seatId: student.seatId } : null;
    },
    seatOf: (studentId) => store.seatOfStudent(studentId),
    seatCount: SEATS.length,
    version: 'smart-classroom-2026-11-16',
  };

  document.documentElement.dataset.classroomReady = 'true';
  return { store, scene, ui };
}

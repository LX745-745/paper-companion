/**
 * Three.js 教室场景：房间 / 课桌 / 学生 / 光照 / 正交相机 / 拾取 / 拖拽预览。
 * 只做渲染与几何查询；座位分配、记录、持久化都在 store.js。
 */
import * as THREE from './three-deps.js';
import { ROOM, BOARD, PODIUM, SEATS, VIEWS, VIEW_SIZE, ZOOM_RANGE, seatById } from './spec.js';
import { createDesk } from './desk.js';
import { createStudentFigure } from './figure.js';
import { woodFloorTexture, blackboardTexture, classSignTexture, windowTexture, contactTexture, worktopTexture } from './textures.js';

const PICK_Y = 0.84;
const MIN_POLAR = 0.035;
const MAX_POLAR = 1.32;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export function createClassroomScene({ canvas, students, store }) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdfe6e2);
  scene.fog = new THREE.Fog(0xdfe6e2, 30, 62);

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 120);
  const raycaster = new THREE.Raycaster();
  const seatStates = new Map();
  const figures = new Map();
  const pickList = [];
  const clock = new THREE.Clock();
  let camTween = null;
  let dragState = null;
  let hoverSeat = null;
  let selectedSeat = null;
  let shadowDirty = true;
  let needsRender = true;
  const invalidate = () => { needsRender = true; };
  document.addEventListener('classroom-texture-ready', invalidate);

  /* ------------------------------- 光照 ------------------------------- */
  const hemi = new THREE.HemisphereLight(0xf4f9ff, 0xb3a08c, 1.42);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffefd7, 1.65);
  sun.position.set(-6.3, 12.5, 3.3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -9;
  sun.shadow.camera.right = 9;
  sun.shadow.camera.top = 9;
  sun.shadow.camera.bottom = -9;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 32;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.013;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xe1edff, 0.7);
  fill.position.set(6.5, 5.5, -5);
  scene.add(fill);
  scene.add(new THREE.AmbientLight(0xffffff, 0.28));

  const halfW = ROOM.width / 2;
  const halfD = ROOM.depth / 2;

  /* ------------------------------- 房间 ------------------------------- */
  const warmWall = new THREE.MeshStandardMaterial({ color: 0xf0eee7, roughness: 0.92 });
  const wainscot = new THREE.MeshStandardMaterial({ color: 0x859c90, roughness: 0.82 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x4a6158, roughness: 0.7 });

  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(ROOM.width, 0.08, ROOM.depth),
    new THREE.MeshStandardMaterial({ map: woodFloorTexture(), roughness: 0.72 })
  );
  floor.position.y = -0.04;
  floor.receiveShadow = true;
  scene.add(floor);

  const floorTrim = new THREE.Mesh(new THREE.BoxGeometry(ROOM.width, 0.05, 0.22), trim);
  floorTrim.position.set(0, 0.055, halfD - 0.11);
  scene.add(floorTrim);
  const floorTrimFront = floorTrim.clone();
  floorTrimFront.position.z = -halfD + 0.11;
  scene.add(floorTrimFront);
  for (const side of [-1, 1]) {
    const sideTrim = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.05, ROOM.depth), trim);
    sideTrim.position.set(side * (halfW - 0.11), 0.055, 0);
    scene.add(sideTrim);
  }

  const contactMaterial = new THREE.MeshBasicMaterial({
    map: contactTexture(), transparent: true, opacity: 0.53, depthWrite: false,
  });
  const contactGeometry = new THREE.PlaneGeometry(1.43, 0.91);

  /*
   * 四面墙分别成组：默认近俯视时四面都显示，保留教室围合感；
   * 切到低角度「立体」时隐藏靠近相机的一侧，避免侧墙挡住学生。
   */
  const wallGroups = {};
  function makeWallGroup(id) {
    const group = new THREE.Group();
    group.name = `wall-${id}`;
    scene.add(group);
    wallGroups[id] = group;
    return group;
  }
  function wallBox(group, width, height, depth, x, y, z, material = warmWall) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }

  const backWall = makeWallGroup('back');
  wallBox(backWall, ROOM.width + ROOM.wall * 2, ROOM.height, ROOM.wall, 0, ROOM.height / 2, -halfD - ROOM.wall / 2);
  wallBox(backWall, ROOM.width, 1.05, 0.035, 0, 0.53, -halfD + 0.02, wainscot);
  wallBox(backWall, ROOM.width, 0.04, 0.05, 0, 1.07, -halfD + 0.02, trim);

  const frontWall = makeWallGroup('front');
  wallBox(frontWall, ROOM.width + ROOM.wall * 2, 0.95, ROOM.wall, 0, 0.475, halfD + ROOM.wall / 2);
  wallBox(frontWall, ROOM.width, 0.04, 0.05, 0, 0.95, halfD - 0.02, trim);

  const sideWalls = { left: makeWallGroup('left'), right: makeWallGroup('right') };
  const outside = new THREE.MeshBasicMaterial({ map: windowTexture(), toneMapped: false });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xe5ded2, roughness: 0.64 });
  const blind = new THREE.MeshStandardMaterial({ color: 0xd3c5ab, roughness: 0.96 });
  for (const side of [-1, 1]) {
    const group = side < 0 ? sideWalls.left : sideWalls.right;
    const wallX = side * (halfW + ROOM.wall / 2);
    const insetX = side * (halfW - 0.038);
    const openings = [-3.13, 0, 3.13];
    const windowWidth = 2.31;
    const sill = 1.18, lintel = 2.92;
    wallBox(group, ROOM.wall, sill, ROOM.depth, wallX, sill / 2, 0);
    wallBox(group, ROOM.wall, ROOM.height - lintel, ROOM.depth, wallX, (ROOM.height + lintel) / 2, 0);
    wallBox(group, 0.032, 0.91, ROOM.depth, insetX, 0.465, 0, wainscot);
    wallBox(group, 0.075, 0.035, ROOM.depth, insetX, 0.943, 0, trim);
    let edge = -halfD;
    for (const z of openings) {
      const left = z - windowWidth / 2;
      wallBox(group, ROOM.wall, lintel - sill, left - edge, wallX, (sill + lintel) / 2, (left + edge) / 2);
      edge = z + windowWidth / 2;

      const glass = new THREE.Mesh(new THREE.PlaneGeometry(windowWidth, lintel - sill), outside);
      glass.position.set(side * (halfW + 0.055), (sill + lintel) / 2, z);
      glass.rotation.y = -side * Math.PI / 2;
      group.add(glass);
      wallBox(group, 0.14, 0.06, windowWidth + 0.055, insetX, sill, z, frameMat);
      wallBox(group, 0.11, 0.052, windowWidth, insetX, lintel, z, frameMat);
      wallBox(group, 0.055, 0.035, windowWidth, insetX, 1.99, z, frameMat);
      for (const offset of [-windowWidth / 2, 0, windowWidth / 2]) {
        wallBox(group, 0.07, lintel - sill, 0.045, insetX, (sill + lintel) / 2, z + offset, frameMat);
      }
      const blindHeight = z === 0 ? 0.30 : 0.19;
      wallBox(group, 0.022, blindHeight, windowWidth - 0.09, insetX - side * 0.05, lintel - blindHeight / 2, z, blind);
      wallBox(group, 0.041, 0.023, windowWidth - 0.08, insetX - side * 0.05, lintel - blindHeight, z, frameMat);
    }
    wallBox(group, ROOM.wall, lintel - sill, halfD - edge, wallX, (sill + lintel) / 2, (edge + halfD) / 2);
  }

  // 黑板
  const boardGroup = new THREE.Group();
  boardGroup.position.set(0, BOARD.y + BOARD.height / 2, BOARD.z);
  const boardFrame = new THREE.Mesh(new THREE.BoxGeometry(BOARD.width + 0.14, BOARD.height + 0.14, 0.05), trim);
  boardFrame.position.z = 0.02;
  boardGroup.add(boardFrame);
  const boardSurface = new THREE.Mesh(new THREE.PlaneGeometry(BOARD.width, BOARD.height), new THREE.MeshStandardMaterial({ map: blackboardTexture(), roughness: 0.85 }));
  boardSurface.position.z = 0.05;
  boardGroup.add(boardSurface);
  const tray = new THREE.Mesh(new THREE.BoxGeometry(BOARD.width, 0.05, 0.11), trim);
  tray.position.set(0, -BOARD.height / 2 - 0.1, 0.06);
  boardGroup.add(tray);
  backWall.add(boardGroup);
  const rail = new THREE.MeshStandardMaterial({ color: 0xbeccc5, roughness: 0.44, metalness: 0.25 });
  for (const side of [-1, 1]) {
    wallBox(boardGroup, 0.021, BOARD.height, 0.015, side * BOARD.width * 0.259, 0, 0.056, rail);
  }
  for (const x of [-0.22, -0.085, 0.30]) {
    wallBox(boardGroup, 0.077, 0.011, 0.013, x, -BOARD.height / 2 - 0.07, 0.092, frameMat);
  }
  const clockFace = new THREE.Mesh(new THREE.CircleGeometry(0.24, 36), frameMat);
  clockFace.position.set(0, 2.86, -halfD + 0.034);
  backWall.add(clockFace);
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    const tick = wallBox(backWall, 0.012, 0.029, 0.009, Math.sin(a) * 0.192,
      2.86 + Math.cos(a) * 0.192, -halfD + 0.041, trim);
    tick.rotation.z = -a;
  }
  const minuteHand = wallBox(backWall, 0.013, 0.175, 0.012, -0.065, 2.895, -halfD + 0.05, trim);
  minuteHand.rotation.z = 0.96;
  const hourHand = wallBox(backWall, 0.017, 0.115, 0.013, 0.041, 2.857, -halfD + 0.054, trim);
  hourHand.rotation.z = Math.PI / 2;

  // Recessed door panel and hardware.
  wallBox(backWall, 1.02, 2.20, 0.055, -4.88, 1.10, -halfD + 0.046, trim);
  wallBox(backWall, 0.93, 2.13, 0.033, -4.88, 1.065, -halfD + 0.074, wainscot);
  wallBox(backWall, 0.28, 0.65, 0.014, -4.88, 1.61, -halfD + 0.098, outside);
  wallBox(backWall, 0.14, 0.025, 0.048, -4.57, 1.06, -halfD + 0.114, rail);

  // 后墙班级牌
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(1.9, 0.6),
    new THREE.MeshBasicMaterial({ map: classSignTexture('高一（3）班'), transparent: true, toneMapped: false })
  );
  sign.position.set(halfW - 1.5, 2.65, -halfD + 0.012);
  backWall.add(sign);

  function updateWallVisibility() {
    const oblique = cam.polar > 0.52;
    const px = camera.position.x;
    const pz = camera.position.z;
    backWall.visible = !(oblique && pz < -0.5);
    frontWall.visible = !(oblique && pz > 0.5);
    sideWalls.left.visible = !(oblique && px < -0.5);
    sideWalls.right.visible = !(oblique && px > 0.5);
  }

  // 讲台与教师桌
  const dais = new THREE.Mesh(new THREE.BoxGeometry(ROOM.width - 1.2, 0.09, 1.5), new THREE.MeshStandardMaterial({ color: 0xb59a78, roughness: 0.7 }));
  dais.position.set(0, 0.045, -halfD + 1.05);
  dais.receiveShadow = true;
  scene.add(dais);
  const podium = new THREE.Group();
  podium.position.set(PODIUM.x, 0.09, PODIUM.z);
  const podiumBody = new THREE.Mesh(new THREE.BoxGeometry(1.8, PODIUM.height, 0.62), new THREE.MeshStandardMaterial({ color: 0x3c5a5c, roughness: 0.65 }));
  podiumBody.position.y = PODIUM.height / 2;
  podiumBody.castShadow = true;
  podiumBody.receiveShadow = true;
  podium.add(podiumBody);
  const podiumTop = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 0.7), new THREE.MeshStandardMaterial({ color: 0xd9bb92, roughness: 0.55 }));
  podiumTop.position.y = PODIUM.height + 0.025;
  podiumTop.castShadow = true;
  podium.add(podiumTop);
  scene.add(podium);

  // Front trim and details on the teacher's workstation.
  const oak = new THREE.MeshStandardMaterial({ map: worktopTexture(), roughness: 0.64 });
  wallBox(podium, 1.74, 0.027, 0.64, 0, PODIUM.height + 0.067, 0, oak);
  wallBox(podium, 0.43, 0.017, 0.26, 0.49, PODIUM.height + 0.094, 0.02, frameMat);
  const teacherScreen = wallBox(podium, 0.43, 0.275, 0.035, -0.42, PODIUM.height + 0.26, -0.10, trim);
  teacherScreen.rotation.x = -0.13;
  wallBox(podium, 0.17, 0.14, 0.046, -0.42, PODIUM.height + 0.144, -0.1, trim);
  wallBox(podium, 0.27, 0.025, 0.15, -0.42, PODIUM.height + 0.094, -0.1, trim);
  for (const y of [0.20, 0.42, 0.64]) {
    wallBox(podium, 0.36, 0.195, 0.018, 0.60, y, 0.315, wainscot);
    wallBox(podium, 0.145, 0.018, 0.025, 0.60, y + 0.047, 0.33, rail);
  }

  /* --------------------------- 课桌与座位 --------------------------- */
  const hoverRing = new THREE.Mesh(
    new THREE.RingGeometry(0.5, 0.6, 48),
    new THREE.MeshBasicMaterial({ color: 0x7fe3d1, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false })
  );
  hoverRing.rotation.x = -Math.PI / 2;
  hoverRing.position.y = 0.025;
  hoverRing.visible = false;
  scene.add(hoverRing);

  const selectRing = new THREE.Mesh(
    new THREE.RingGeometry(0.56, 0.68, 48),
    new THREE.MeshBasicMaterial({ color: 0xf3c47e, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false })
  );
  selectRing.rotation.x = -Math.PI / 2;
  selectRing.position.y = 0.03;
  selectRing.visible = false;
  scene.add(selectRing);

  clock.start();
  for (const seat of SEATS) {
    const desk = createDesk(seat);
    desk.group.position.set(seat.x, 0, seat.z);
    scene.add(desk.group);
    const contact = new THREE.Mesh(contactGeometry, contactMaterial);
    contact.rotation.x = -Math.PI / 2;
    contact.position.set(seat.x, 0.009, seat.z + 0.19);
    scene.add(contact);

    const pick = new THREE.Mesh(
      new THREE.PlaneGeometry(1.06, 1.5),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    pick.rotation.x = -Math.PI / 2;
    pick.position.set(seat.x, PICK_Y, seat.z + 0.28);
    pick.userData = { kind: 'seat', seatId: seat.id };
    scene.add(pick);
    pickList.push(pick);

    seatStates.set(seat.id, { seat, desk, pick, studentId: null });
  }

  students.forEach((student, index) => {
    const figure = createStudentFigure(student, index);
    figure.group.visible = false;
    figure.setPosture(student.posture.level);
    scene.add(figure.group);
    figures.set(student.id, figure);
  });

  /* ----------------------------- 相机 ----------------------------- */
  const cam = { target: new THREE.Vector3(), azimuth: 0.6, polar: 0.95, radius: 20, zoom: 1 };
  // 窄窗口自动缩小，保证默认全景视角仍能看到所有座位。
  let fitScale = 1;

  function presetCam(id) {
    const view = VIEWS[id] || VIEWS.overview;
    const target = new THREE.Vector3(...view.target);
    const position = new THREE.Vector3(...view.position);
    const dir = position.clone().sub(target);
    const radius = dir.length();
    return {
      target,
      azimuth: Math.atan2(dir.x, dir.z),
      polar: Math.acos(clamp(dir.y / radius, -1, 1)),
      radius,
      zoom: view.zoom,
    };
  }

  function applyCamera() {
    const sinP = Math.sin(cam.polar);
    camera.position.set(
      cam.target.x + cam.radius * sinP * Math.sin(cam.azimuth),
      cam.target.y + cam.radius * Math.cos(cam.polar),
      cam.target.z + cam.radius * sinP * Math.cos(cam.azimuth)
    );
    camera.up.set(0, 1, 0);
    camera.lookAt(cam.target);
    camera.zoom = cam.zoom * fitScale;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    updateWallVisibility();
    invalidate();
  }

  function setView(id, { animate = true } = {}) {
    const next = presetCam(id);
    if (!animate) {
      Object.assign(cam, next);
      applyCamera();
      return;
    }
    startCamTween(next, 620);
  }

  function startCamTween(to, duration = 560) {
    let azimuth = to.azimuth;
    while (azimuth - cam.azimuth > Math.PI) azimuth -= Math.PI * 2;
    while (azimuth - cam.azimuth < -Math.PI) azimuth += Math.PI * 2;
    camTween = {
      t: 0,
      duration,
      from: { target: cam.target.clone(), azimuth: cam.azimuth, polar: cam.polar, radius: cam.radius, zoom: cam.zoom },
      to: { ...to, azimuth },
    };
  }

  function orbit(dx, dy) {
    camTween = null;
    cam.azimuth -= dx * 0.006;
    cam.polar = clamp(cam.polar - dy * 0.004, MIN_POLAR, MAX_POLAR);
    applyCamera();
  }

  function pan(dx, dy) {
    camTween = null;
    const worldPerPixel = VIEW_SIZE / cam.zoom / Math.max(1, canvas.clientHeight);
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    right.y = 0;
    up.y = 0;
    right.normalize();
    up.normalize();
    cam.target.addScaledVector(right, -dx * worldPerPixel);
    cam.target.addScaledVector(up, -dy * worldPerPixel);
    cam.target.x = clamp(cam.target.x, -4.6, 4.6);
    cam.target.z = clamp(cam.target.z, -4.6, 4.6);
    applyCamera();
  }

  function zoomBy(factor) {
    cam.zoom = clamp(cam.zoom * factor, ZOOM_RANGE[0], ZOOM_RANGE[1]);
    applyCamera();
  }

  function focusSeat(seatId) {
    const seat = seatById(seatId);
    if (!seat) return;
    startCamTween(
      { target: new THREE.Vector3(seat.x, 0, seat.z), azimuth: cam.azimuth, polar: cam.polar, radius: cam.radius, zoom: Math.max(cam.zoom, 1.9) },
      520
    );
  }

  function inspectDesk(seatId) {
    const seat = seatById(seatId);
    if (!seat) return;
    startCamTween({
      target: new THREE.Vector3(seat.x, 0.69, seat.z + 0.22),
      azimuth: -0.92,
      polar: 0.98,
      radius: 2.85,
      zoom: 6.45,
    }, 560);
  }

  /* ----------------------------- 布局 ----------------------------- */
  function syncPositions({ animate = false } = {}) {
    const snapshot = store.getSnapshot();
    const occupied = new Set();
    for (const [seatId, studentId] of Object.entries(snapshot.assignments)) {
      if (studentId) occupied.add(studentId);
      const state = seatStates.get(seatId);
      if (state) state.studentId = studentId || null;
    }
    for (const [studentId, figure] of figures) {
      if (!occupied.has(studentId)) {
        figure.group.visible = false;
        continue;
      }
      figure.group.visible = true;
      const seatId = store.seatOfStudent(studentId);
      const seat = seatById(seatId);
      if (!seat) continue;
      const target = new THREE.Vector3(seat.x, 0, seat.chairZ);
      if (animate && !dragState) {
        figure.group.userData.target = target;
      } else {
        figure.group.position.copy(target);
      }
      figure.group.rotation.y = 0;
      figure.setPosture(store.getStudent(studentId)?.posture.level || 'good');
    }
    if (selectedSeat && !snapshot.assignments[selectedSeat]) {
      // 选中的学生可能移动到空座：高亮跟随学生而不是固定座位
    }
    shadowDirty = true;
  }

  function setSelectedSeat(seatId) {
    selectedSeat = seatId || null;
    const seat = selectedSeat ? seatById(selectedSeat) : null;
    selectRing.visible = Boolean(seat);
    if (seat) {
      selectRing.position.set(seat.x, 0.03, seat.z + 0.12);
    }
    invalidate();
  }

  function setHoverSeat(seatId) {
    hoverSeat = seatId || null;
    const seat = hoverSeat ? seatById(hoverSeat) : null;
    hoverRing.visible = Boolean(seat);
    if (seat) hoverRing.position.set(seat.x, 0.025, seat.z + 0.12);
    invalidate();
  }

  /* ----------------------------- 拾取 ----------------------------- */
  function toNdc(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: -((clientY - rect.top) / rect.height) * 2 + 1,
      rect,
    };
  }

  function pickSeatAt(clientX, clientY) {
    const ndc = toNdc(clientX, clientY);
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    const hits = raycaster.intersectObjects(pickList, false);
    return hits.length ? hits[0].object.userData.seatId : null;
  }

  function groundPointAt(clientX, clientY, height = PICK_Y) {
    const ndc = toNdc(clientX, clientY);
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -height);
    const point = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, point) ? point : null;
  }

  function projectSeat(seatId) {
    const seat = seatById(seatId);
    if (!seat) return null;
    const ndc = new THREE.Vector3(seat.x, PICK_Y, seat.z + 0.28).project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      seatId,
      x: rect.left + (ndc.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-ndc.y * 0.5 + 0.5) * rect.height,
      visible: Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && ndc.z > -1 && ndc.z < 1,
    };
  }

  /* ----------------------------- 拖拽 ----------------------------- */
  function beginDrag(studentId) {
    const figure = figures.get(studentId);
    if (!figure) return false;
    dragState = { studentId, lift: 0 };
    figure.group.userData.target = null;
    figure.group.position.y = 0.06;
    shadowDirty = true;
    return true;
  }

  function updateDrag(clientX, clientY) {
    if (!dragState) return;
    const point = groundPointAt(clientX, clientY, 0.9);
    if (!point) return;
    const figure = figures.get(dragState.studentId);
    if (!figure) return;
    figure.group.position.set(point.x, 0.06, point.z);
    shadowDirty = true;
  }

  function endDrag() {
    if (!dragState) return;
    const figure = figures.get(dragState.studentId);
    if (figure) figure.group.position.y = 0;
    dragState = null;
    syncPositions({ animate: true });
  }

  function setDeskMode(seatId, mode) {
    const state = seatStates.get(seatId);
    if (state) {
      state.desk.setCameraMode(mode);
      invalidate();
    }
  }

  /* ----------------------------- 渲染 ----------------------------- */
  function resize() {
    const width = canvas.clientWidth || canvas.parentElement?.clientWidth || 1;
    const height = canvas.clientHeight || canvas.parentElement?.clientHeight || 1;
    renderer.setSize(width, height, false);
    const aspect = width / height;
    camera.left = (-VIEW_SIZE * aspect) / 2;
    camera.right = (VIEW_SIZE * aspect) / 2;
    camera.top = VIEW_SIZE / 2;
    camera.bottom = -VIEW_SIZE / 2;
    // 房间在屏幕上的投影约为 15.6 世界单位；窗口变窄时按比例缩小 zoom。
    fitScale = Math.min(1, (VIEW_SIZE * aspect) / 15.6, VIEW_SIZE / 15.6);
    applyCamera();
  }

  function tick() {
    const delta = Math.min(clock.getDelta(), 0.05);

    if (camTween) {
      camTween.t += delta * 1000;
      const progress = Math.min(1, camTween.t / camTween.duration);
      const k = easeInOutCubic(progress);
      cam.target.lerpVectors(camTween.from.target, camTween.to.target, k);
      cam.azimuth = camTween.from.azimuth + (camTween.to.azimuth - camTween.from.azimuth) * k;
      cam.polar = camTween.from.polar + (camTween.to.polar - camTween.from.polar) * k;
      cam.radius = camTween.from.radius + (camTween.to.radius - camTween.from.radius) * k;
      cam.zoom = camTween.from.zoom + (camTween.to.zoom - camTween.from.zoom) * k;
      applyCamera();
      if (progress >= 1) camTween = null;
    }

    let moving = false;
    for (const [studentId, figure] of figures) {
      const target = figure.group.userData.target;
      if (!target) continue;
      if (dragState && dragState.studentId === studentId) continue;
      figure.group.position.lerp(target, 0.18);
      if (figure.group.position.distanceTo(target) < 0.01) {
        figure.group.position.copy(target);
        figure.group.userData.target = null;
      }
      moving = true;
    }

    for (const state of seatStates.values()) {
      moving = state.desk.animate(delta) || moving;
    }

    if (shadowDirty || moving) {
      renderer.shadowMap.needsUpdate = true;
      shadowDirty = false;
      invalidate();
    }
    if (needsRender) {
      renderer.render(scene, camera);
      needsRender = false;
    }
  }

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(canvas);
  resize();
  setView('overview', { animate: false });
  const initial = store.getSnapshot();
  syncPositions();
  for (const [seatId, mode] of Object.entries(initial.deskModes)) setDeskMode(seatId, mode);
  renderer.shadowMap.needsUpdate = true;
  renderer.setAnimationLoop(tick);

  return {
    renderer,
    camera,
    pickSeatAt,
    groundPointAt,
    projectSeat,
    setView,
    resetView: () => setView('overview'),
    orbit,
    pan,
    zoomBy,
    focusSeat,
    inspectDesk,
    setSelectedSeat,
    setHoverSeat,
    beginDrag,
    updateDrag,
    endDrag,
    isDragging: () => Boolean(dragState),
    setDeskMode,
    syncPositions,
    setActive(active) {
      renderer.setAnimationLoop(active ? tick : null);
      if (active) {
        clock.getDelta();
        resize();
      }
    },
    dispose() {
      renderer.setAnimationLoop(null);
      document.removeEventListener('classroom-texture-ready', invalidate);
      resizeObserver.disconnect();
      renderer.dispose();
    },
  };
}

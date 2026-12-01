import * as THREE from './three-deps.js';
import { DESK } from './spec.js';
import { deskScreenTexture, paperTexture, seatPlateTexture, worktopTexture } from './textures.js';
import { batch, block, oval, panel, tube } from './geometry.js';

let materials;
function getMaterials() {
  if (materials) return materials;
  const surface = (color, roughness = 0.65, metalness = 0) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });
  materials = {
    wood: new THREE.MeshStandardMaterial({ map: worktopTexture(), roughness: 0.58 }),
    oakEdge: surface(0xb48658),
    steel: surface(0xbcc7c5, 0.45, 0.28),
    chrome: surface(0xa1b1b0, 0.28, 0.52),
    rubber: surface(0x293533, 0.95),
    graphite: surface(0x334744, 0.46, 0.2),
    teal: surface(0x346c60, 0.48),
    chair: surface(0x53796b, 0.72),
    copper: surface(0xca8550, 0.4, 0.25),
    screw: surface(0x8e9d9b, 0.34, 0.4),
    glass: surface(0x0c5764, 0.23, 0.38),
    white: surface(0xe7dcc6),
    paper: new THREE.MeshStandardMaterial({ map: paperTexture(), roughness: 0.92 }),
    screen: new THREE.MeshBasicMaterial({ map: deskScreenTexture(), toneMapped: false }),
    captureScreen: new THREE.MeshBasicMaterial({ map: deskScreenTexture('capture'), toneMapped: false }),
    led: new THREE.MeshBasicMaterial({ color: 0x64cfb0, toneMapped: false }),
  };
  return materials;
}

function flatPanel(w, d, thickness, radius, material, x, y, z) {
  const mesh = panel(w, d, thickness, radius, material, x, y, z);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

export function createDesk(seat) {
  const m = getMaterials();
  const group = new THREE.Group();
  group.name = 'desk-' + seat.id;
  group.userData = { kind: 'desk', seatId: seat.id, deskId: 'DESK-' + seat.id };
  const y = DESK.height;
  const surface = new THREE.Group();
  group.add(surface);
  surface.add(flatPanel(DESK.width, DESK.depth, 0.043, 0.042, m.oakEdge, 0, y - 0.024, 0));
  surface.add(flatPanel(0.996, 0.646, 0.006, 0.04, m.wood, 0, y - 0.003, 0));

  // Splayed steel legs, low braces and replaceable rubber glides.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const foot = [sx * 0.451, 0.027, sz * 0.265];
      surface.add(tube(foot, [sx * 0.398, y - 0.047, sz * 0.222], 0.021, m.steel));
      surface.add(tube([foot[0], 0.005, foot[2]], [foot[0], 0.035, foot[2]], 0.024, m.rubber));
    }
    surface.add(tube([sx * 0.434, 0.21, -0.25], [sx * 0.434, 0.21, 0.25], 0.012, m.steel));
  }
  surface.add(tube([-0.435, 0.21, -0.25], [0.435, 0.21, -0.25], 0.013, m.steel));

  const bay = new THREE.Group();
  bay.position.set(-0.19, y - 0.104, -0.207);
  bay.add(panel(0.44, 0.103, 0.167, 0.015, m.graphite, 0, 0, 0));
  bay.add(panel(0.413, 0.078, 0.008, 0.012, m.teal, 0, 0, 0.086));
  for (let slot = 0; slot < 12; slot++) {
    const x = -0.17 + slot * 0.022;
    bay.add(tube([x, -0.023, 0.091], [x, 0.023, 0.091], 0.0035, m.rubber));
  }
  for (const x of [-0.191, 0.19]) {
    bay.add(oval(0.012, 0.012, 0.004, m.screw, x, 0.018, 0.091));
  }
  bay.add(block(0.033, 0.015, 0.003, m.rubber, 0.147, -0.006, 0.092));
  bay.add(block(0.024, 0.007, 0.004, m.screw, 0.147, -0.006, 0.094));
  bay.add(oval(0.009, 0.009, 0.004, m.led, 0.144, 0.024, 0.093));
  batch(bay);
  group.add(bay);

  // 7-inch panel at the actual display aspect. Its stand faces the user (+Z).
  const pod = new THREE.Group();
  pod.position.set(-0.327, y + 0.079, -0.164);
  pod.rotation.x = -0.57;
  pod.add(panel(0.119, 0.171, 0.019, 0.017, m.graphite, 0, 0, 0));
  pod.add(panel(0.111, 0.159, 0.005, 0.011, m.rubber, 0, 0, 0.010));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.094, 0.1504), m.screen);
  screen.position.z = 0.014;
  pod.add(screen);
  surface.add(flatPanel(0.145, 0.135, 0.018, 0.015, m.graphite, -0.327, y + 0.006, -0.172));
  group.add(pod);

  // The mast and boom telescope independently; only the terminal hinge pitches.
  const mastX = 0.043, mastZ = -0.237;
  const rig = new THREE.Group();
  rig.position.set(mastX, y, mastZ);
  rig.add(flatPanel(0.097, 0.088, 0.015, 0.015, m.graphite, 0, 0.008, 0));
  rig.add(tube([0, 0.014, 0], [0, 0.28, 0], 0.019, m.teal));
  rig.add(tube([0, 0.254, 0], [0, 0.282, 0], 0.025, m.graphite));
  rig.add(tube([0.018, 0.265, 0], [0.037, 0.265, 0], 0.009, m.copper));
  for (const x of [-0.032, 0.032]) {
    rig.add(oval(0.010, 0.004, 0.010, m.screw, x, 0.017, 0.025));
  }
  batch(rig);
  const slider = new THREE.Group();
  slider.add(tube([0, -0.25, 0], [0, 0, 0], 0.013, m.chrome));
  slider.add(panel(0.04, 0.037, 0.108, 0.009, m.graphite, 0, 0, 0.049));
  slider.add(block(0.039, 0.037, 0.015, m.teal, 0, 0, 0.104));
  slider.add(tube([0.018, 0, 0.07], [0.033, 0, 0.07], 0.009, m.copper));
  const boom = new THREE.Group();
  boom.add(block(0.021, 0.021, 0.24, m.chrome, 0, 0, -0.12));
  boom.add(tube([-0.031, 0, 0], [0.031, 0, 0], 0.017, m.graphite));
  boom.add(oval(0.006, 0.019, 0.019, m.copper, 0.033, 0, 0));
  const hinge = new THREE.Group();
  hinge.add(panel(0.069, 0.038, 0.042, 0.009, m.graphite, 0, 0, 0.018));
  hinge.add(tube([0, 0, 0.037], [0, 0, 0.045], 0.015, m.rubber));
  hinge.add(oval(0.021, 0.021, 0.009, m.glass, 0, 0, 0.045));
  hinge.add(oval(0.005, 0.005, 0.003, m.led, 0.023, 0.008, 0.04));
  boom.add(hinge);
  slider.add(boom);
  rig.add(slider);
  group.add(rig);

  const paperX = mastX, paperZ = 0.083;
  const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.21, 0.297), m.paper);
  paper.rotation.x = -Math.PI / 2;
  paper.position.set(paperX, y + 0.003, paperZ);
  paper.receiveShadow = true;
  surface.add(flatPanel(0.224, 0.311, 0.004, 0.008, m.white, paperX, y + 0.001, paperZ));
  surface.add(paper);
  surface.add(tube([0.23, y + 0.008, 0.173], [0.25, y + 0.008, 0.048], 0.005, m.teal));
  surface.add(tube([0.229, y + 0.008, 0.185], [0.23, y + 0.008, 0.166], 0.0035, m.screw));
  surface.add(flatPanel(0.149, 0.071, 0.019, 0.035, m.teal, 0.351, y + 0.009, -0.151));
  surface.add(tube([0.30, y + 0.02, -0.151], [0.40, y + 0.02, -0.151], 0.002, m.graphite));

  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.108, 0.035),
    new THREE.MeshBasicMaterial({ map: seatPlateTexture(seat.id), toneMapped: false }));
  plate.rotation.x = -Math.PI / 2;
  plate.position.set(0.38, y + 0.003, 0.249);
  surface.add(plate);
  batch(surface);

  const chair = new THREE.Group();
  chair.position.z = DESK.chairOffsetZ;
  chair.add(flatPanel(0.427, 0.403, 0.042, 0.058, m.chair, 0, 0.447, 0));
  const back = panel(0.418, 0.251, 0.038, 0.053, m.chair, 0, 0.758, 0.213);
  back.rotation.x = 0.12;
  chair.add(back);
  for (const sx of [-1, 1]) {
    chair.add(tube([sx * 0.17, 0.425, 0.14], [sx * 0.17, 0.737, 0.224], 0.016, m.steel));
    chair.add(oval(0.018, 0.018, 0.006, m.screw, sx * 0.151, 0.762, 0.238));
    for (const sz of [-1, 1]) {
      chair.add(tube([sx * 0.204, 0.02, sz * 0.213], [sx * 0.166, 0.425, sz * 0.157], 0.016, m.steel));
      chair.add(tube([sx * 0.204, 0.002, sz * 0.213], [sx * 0.204, 0.03, sz * 0.213], 0.019, m.rubber));
    }
  }
  batch(chair);
  group.add(chair);

  let extension = 0, target = 0;
  function pose() {
    slider.position.y = THREE.MathUtils.lerp(0.36, 0.52, extension);
    boom.position.z = THREE.MathUtils.lerp(0.125, paperZ - mastZ, extension);
    hinge.rotation.x = THREE.MathUtils.lerp(0.03, Math.PI / 2, extension);
    // Keep the inner boom inside its guide when retracted.
    boom.children[0].scale.z = boom.position.z - 0.047;
    boom.children[0].position.z = -boom.children[0].scale.z * 0.5;
  }
  pose();
  return {
    group,
    setCameraMode(mode) {
      target = mode === 'capture' ? 1 : 0;
      screen.material = target ? m.captureScreen : m.screen;
    },
    animate(delta) {
      if (extension === target) return false;
      const step = delta * 2.4;
      extension = Math.abs(target - extension) <= step ? target : extension + Math.sign(target - extension) * step;
      pose();
      return true;
    },
  };
}

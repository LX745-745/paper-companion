import * as THREE from './three-deps.js';
import { batch, oval, tube } from './geometry.js';

const TOPS = [0x59786d, 0x677e9b, 0xb6a18a, 0x78856c, 0x8e7897, 0x9f5f56, 0xa8b4ae, 0xbe9a58];
const PANTS = [0x344856, 0x505b61, 0x56554c, 0x3e5148];
const SKIN = [0xe3b897, 0xd5a17c, 0xeac4a6, 0xc8916b];
const HAIR = [0x292323, 0x352c27, 0x242727];
const materials = new Map();

function fabric(color, roughness = 0.84) {
  if (!materials.has(color)) materials.set(color, new THREE.MeshStandardMaterial({ color, roughness }));
  return materials.get(color);
}

export function createStudentFigure(student, index) {
  const topColor = new THREE.Color(TOPS[index % TOPS.length]);
  const top = fabric(topColor.getHex());
  const trim = fabric(topColor.clone().multiplyScalar(0.72).getHex());
  const pants = fabric(PANTS[index % PANTS.length]);
  const skin = fabric(SKIN[index % SKIN.length], 0.68);
  const earShade = fabric(new THREE.Color(SKIN[index % SKIN.length]).multiplyScalar(0.76).getHex());
  const hair = fabric(HAIR[index % HAIR.length], 0.66);
  const shoe = fabric(index % 3 === 0 ? 0xdcd1ba : 0x2d3939);
  const sole = fabric(0xb9b9ad);
  const eye = fabric(0x282926);
  const root = new THREE.Group();
  root.name = 'student-' + student.id;
  root.userData = { kind: 'student', studentId: student.id };
  const offset = new THREE.Group();
  root.add(offset);

  const legs = new THREE.Group();
  legs.add(oval(0.308, 0.164, 0.243, pants, 0, 0.505, 0.005));
  for (const side of [-1, 1]) {
    const x = side * 0.088;
    const thigh = oval(0.142, 0.137, 0.33, pants, x, 0.503, -0.125);
    thigh.rotation.x = 0.08;
    legs.add(thigh);
    legs.add(oval(0.123, 0.136, 0.138, pants, x, 0.457, -0.274));
    const calf = oval(0.103, 0.389, 0.109, pants, x, 0.258, -0.259);
    calf.rotation.x = -0.1;
    legs.add(calf);
    legs.add(oval(0.112, 0.075, 0.217, shoe, x, 0.052, -0.315));
    legs.add(oval(0.117, 0.022, 0.225, sole, x, 0.022, -0.322));
    legs.add(tube([x - 0.028, 0.085, -0.35], [x + 0.028, 0.085, -0.35], 0.003, sole));
  }
  batch(legs);
  offset.add(legs);

  const body = new THREE.Group();
  body.position.y = 0.53;
  offset.add(body);

  const chest = oval(0.337, 0.445, 0.226, top, 0, 0.203, -0.014);
  chest.rotation.x = -0.07;
  body.add(chest);
  body.add(oval(0.275, 0.253, 0.218, top, 0, 0.116, -0.008));
  body.add(tube([0, 0.375, -0.027], [0, 0.401, -0.027], 0.067, trim, 0.82));
  body.add(tube([0, 0.383, -0.027], [0, 0.477, -0.03], 0.043, skin));

  const head = new THREE.Group();
  head.position.set(0, 0.484, -0.037);
  head.rotation.y = ((index % 5) - 2) * 0.07;
  head.rotation.x = -0.1 - (index % 4) * 0.065;
  body.add(head);
  head.add(oval(0.172, 0.216, 0.176, skin, 0, 0.054, 0));
  head.add(oval(0.144, 0.147, 0.148, skin, 0, 0.014, -0.011));
  head.add(oval(0.026, 0.037, 0.035, skin, 0, 0.046, -0.086));
  head.add(oval(0.045, 0.007, 0.007, earShade, 0, 0.016, -0.081));
  // Layered crown and side part rather than a second sphere covering the face.
  head.add(oval(0.181, 0.135, 0.183, hair, 0, 0.105, 0.013));
  head.add(oval(0.167, 0.144, 0.109, hair, 0, 0.045, 0.061));
  const fringe = oval(0.135, 0.049, 0.065, hair, -0.016, 0.107, -0.064);
  fringe.rotation.z = -0.24;
  head.add(fringe);
  for (const side of [-1, 1]) {
    head.add(oval(0.035, 0.064, 0.063, hair, side * 0.074, 0.072, 0.02));
    head.add(oval(0.022, 0.042, 0.026, skin, side * 0.085, 0.042, 0.004));
    head.add(oval(0.014, 0.016, 0.008, earShade, side * 0.091, 0.043, -0.005));
    head.add(oval(0.015, 0.008, 0.006, eye, side * 0.034, 0.065, -0.086));
    const brow = oval(0.027, 0.005, 0.007, hair, side * 0.034, 0.079, -0.087);
    brow.rotation.z = side * 0.075;
    head.add(brow);
  }
  if (index % 6 === 1) head.add(oval(0.103, 0.17, 0.09, hair, 0.004, 0.022, 0.103));
  else if (index % 6 === 4) head.add(oval(0.134, 0.204, 0.115, hair, 0, 0.015, 0.063));
  batch(head);

  for (const side of [-1, 1]) {
    const shoulder = [side * 0.133, 0.328, -0.033];
    const elbow = [side * 0.172, 0.197, -0.227];
    const cuff = [side * 0.106, 0.213, -0.326 - (side > 0 ? 0.02 : 0)];
    body.add(oval(0.123, 0.124, 0.121, top, ...shoulder));
    body.add(tube(shoulder, elbow, 0.048, top, 0.89));
    body.add(oval(0.091, 0.088, 0.088, top, ...elbow));
    body.add(tube(elbow, cuff, 0.04, top, 0.83));
    body.add(oval(0.069, 0.060, 0.048, trim, ...cuff));
    body.add(oval(0.062, 0.03, 0.082, skin, cuff[0], cuff[1] - 0.005, cuff[2] - 0.038));
    body.add(oval(0.021, 0.026, 0.035, skin, cuff[0] - side * 0.024, cuff[1], cuff[2] - 0.044));
  }
  batch(body);

  const poses = {
    good: [-0.035, 0, 0],
    lean: [-0.18, 0.025, 0],
    tilt: [-0.06, 0.16, 0],
    away: [-0.04, -0.05, 0.09],
    unknown: [0, 0, 0],
  };
  return {
    group: root,
    setPosture(level) {
      const [pitch, roll, depth] = poses[level] || poses.good;
      body.rotation.set(pitch, 0, roll);
      offset.position.z = depth;
    },
  };
}

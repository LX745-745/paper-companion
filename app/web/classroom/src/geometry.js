import * as THREE from './three-deps.js';

const sphere = new THREE.SphereGeometry(1, 18, 12);
const cube = new THREE.BoxGeometry(1, 1, 1);
const rod = new THREE.CylinderGeometry(1, 1, 1, 12);
const up = new THREE.Vector3(0, 1, 0);

export function part(geometry, material, x, y, z) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function block(w, h, d, material, x, y, z) {
  const mesh = part(cube, material, x, y, z);
  mesh.scale.set(w, h, d);
  return mesh;
}

export function oval(w, h, d, material, x, y, z) {
  const mesh = part(sphere, material, x, y, z);
  mesh.scale.set(w / 2, h / 2, d / 2);
  return mesh;
}

export function tube(from, to, radius, material, elliptical = 1) {
  const start = new THREE.Vector3(...from);
  const end = new THREE.Vector3(...to);
  const center = start.clone().lerp(end, 0.5);
  const axis = end.sub(start);
  const mesh = part(rod, material, center.x, center.y, center.z);
  mesh.scale.set(radius, axis.length(), radius * elliptical);
  mesh.quaternion.setFromUnitVectors(up, axis.normalize());
  return mesh;
}

export function panel(w, h, depth, radius, material, x, y, z) {
  const a = w / 2, b = h / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-a + radius, -b);
  shape.lineTo(a - radius, -b);
  shape.quadraticCurveTo(a, -b, a, -b + radius);
  shape.lineTo(a, b - radius);
  shape.quadraticCurveTo(a, b, a - radius, b);
  shape.lineTo(-a + radius, b);
  shape.quadraticCurveTo(-a, b, -a, b - radius);
  shape.lineTo(-a, -b + radius);
  shape.quadraticCurveTo(-a, -b, -a + radius, -b);
  const bevel = Math.min(depth * 0.2, radius * 0.35);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: depth - 2 * bevel, bevelEnabled: true, bevelSize: bevel,
    bevelThickness: bevel, bevelSegments: 2, curveSegments: 4,
  });
  geometry.translate(0, 0, bevel - depth / 2);
  // ExtrudeGeometry's cap UVs are in metres; normalize them for wood decals.
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / w + 0.5, uv.getY(i) / h + 0.5);
  return part(geometry, material, x, y, z);
}

// Merge small parts that share a material within one rigid assembly.
export function batch(group) {
  const buckets = new Map();
  for (const mesh of group.children.slice()) {
    if (!mesh.isMesh) continue;
    const key = mesh.material.uuid + ':' + mesh.castShadow + ':' + mesh.receiveShadow;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(mesh);
  }
  const transform = new THREE.Matrix3();
  const point = new THREE.Vector3();
  const normal = new THREE.Vector3();
  for (const meshes of buckets.values()) {
    if (meshes.length < 2) continue;
    const positions = [], normals = [], uvs = [];
    for (const mesh of meshes) {
      mesh.updateMatrix();
      transform.getNormalMatrix(mesh.matrix);
      const { position, normal: sourceNormal, uv } = mesh.geometry.attributes;
      const indices = mesh.geometry.index;
      const count = indices ? indices.count : position.count;
      for (let i = 0; i < count; i++) {
        const index = indices ? indices.getX(i) : i;
        point.fromBufferAttribute(position, index).applyMatrix4(mesh.matrix);
        normal.fromBufferAttribute(sourceNormal, index).applyNormalMatrix(transform);
        positions.push(point.x, point.y, point.z);
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(uv.getX(index), uv.getY(index));
      }
      group.remove(mesh);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    const mesh = new THREE.Mesh(geometry, meshes[0].material);
    mesh.castShadow = meshes[0].castShadow;
    mesh.receiveShadow = meshes[0].receiveShadow;
    group.add(mesh);
  }
}

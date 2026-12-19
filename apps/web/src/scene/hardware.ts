/** 米制零部件。仅在可独立运动的部件内部按材质合批，分离时可以直接共享几何体。 */
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type XYZ = [number, number, number];
export const TAU = 2 * Math.PI;
const up = new T.Vector3(0, 1, 0);

export function finish(color: number, roughness = 0.52, metalness = 0.1, extra: T.MeshStandardMaterialParameters = {}) {
  return new T.MeshStandardMaterial({ color, roughness, metalness, ...extra });
}

export function radial(angle: number, radius: number, y: number): XYZ {
  return [Math.sin(angle) * radius, y, Math.cos(angle) * radius];
}

export function connect(object: T.Object3D, a: T.Vector3, b: T.Vector3) {
  const axis = b.clone().sub(a);
  object.position.lerpVectors(a, b, 0.5);
  object.scale.y = axis.length();
  object.quaternion.setFromUnitVectors(up, axis.normalize());
}

export class Hardware {
  private parts: T.Mesh<T.BufferGeometry, T.Material>[] = [];

  add(geo: T.BufferGeometry, mat: T.Material, p: XYZ = [0, 0, 0], angle = 0) {
    const mesh = new T.Mesh(geo, mat);
    mesh.position.set(...p);
    mesh.rotation.y = angle;
    this.parts.push(mesh);
    return mesh;
  }

  box(mat: T.Material, p: XYZ, dims: XYZ, angle = 0, bevel = 0) {
    return this.add(bevel ? new RoundedBoxGeometry(...dims, 1, bevel) : new T.BoxGeometry(...dims), mat, p, angle);
  }

  cyl(mat: T.Material, p: XYZ, r: number, h: number, segments = 24, top = r, open = false) {
    return this.add(new T.CylinderGeometry(top, r, h, segments, 1, open), mat, p);
  }

  ring(mat: T.Material, p: XYZ, r: number, wire: number, segments = 48, sides = 6) {
    const o = this.add(new T.TorusGeometry(r, wire, sides, segments), mat, p);
    o.rotation.x = Math.PI / 2;
    return o;
  }

  rod(mat: T.Material, a: XYZ, b: XYZ, r: number, sides = 8) {
    const o = this.cyl(mat, [0, 0, 0], r, 1, sides);
    connect(o, new T.Vector3(...a), new T.Vector3(...b));
    return o;
  }

  pipe(mat: T.Material, path: XYZ[], r: number, sides = 8) {
    const spline = new T.CatmullRomCurve3(path.map((p) => new T.Vector3(...p)));
    return this.add(new T.TubeGeometry(spline, 4 * path.length, r, sides, false), mat);
  }

  lathe(mat: T.Material, p: XYZ, profile: [number, number][], segments = 48, start = 0, span = TAU) {
    return this.add(
      new T.LatheGeometry(
        profile.map(([r, h]) => new T.Vector2(r, h)),
        segments,
        start,
        span,
      ),
      mat,
      p,
    );
  }

  /** 应用局部变换并合并。构造期的小网格不进入渲染树。 */
  build(name: string, cast = true) {
    const grouped = new Map<T.Material, T.BufferGeometry[]>();
    for (const mesh of this.parts) {
      mesh.updateMatrix();
      const g = mesh.geometry.applyMatrix4(mesh.matrix);
      if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i));
      if (!grouped.has(mesh.material)) grouped.set(mesh.material, []);
      grouped.get(mesh.material)!.push(g);
    }
    const out = new T.Group();
    out.name = name;
    for (const [mat, pieces] of grouped) {
      const g = pieces.length > 1 ? mergeGeometries(pieces) : pieces[0];
      const obj = new T.Mesh(g, mat);
      obj.castShadow = cast;
      obj.receiveShadow = true;
      if (pieces.length > 1) pieces.forEach((p) => p.dispose());
      out.add(obj);
    }
    this.parts = [];
    return out;
  }
}

/** 只释放属于这批模型的几何和材质。场景全局贴图通过 uniform 共享，生命周期与场景相同。 */
export function disposeModels(...roots: T.Object3D[]) {
  const geometries = new Set<T.BufferGeometry>();
  const materials = new Set<T.Material>();
  const textures = new Set<T.Texture>();
  for (const root of roots)
    root.traverse((o) => {
      if (o instanceof T.InstancedMesh) o.dispose();
      if (!(o instanceof T.Mesh || o instanceof T.Line || o instanceof T.Points || o instanceof T.Sprite)) return;
      if (o.geometry) geometries.add(o.geometry);
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m);
    });
  for (const m of materials) {
    for (const val of Object.values(m)) if (val instanceof T.Texture) textures.add(val);
    m.dispose();
  }
  textures.forEach((t) => t.dispose());
  geometries.forEach((g) => g.dispose());
}

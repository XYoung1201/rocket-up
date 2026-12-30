/** 大气、星空、日月和地面光照。地表与天空写入同一对数深度，支持贴地到全轨道的连续缩放。 */
import * as T from 'three';
import { rand, KM } from './util';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { planetVertex, planetFragment, cumulusVertex, cumulusFragment } from './atmosphere';
import { noiseMap } from './noise';
import { storm } from './weather';

export const R = 6378.137;
const flat = 1 - 1 / 298.257223563;
const polar = new T.Vector3(0, 1, 0);

/** 沿椭球法线的一阶高度。仅用于视觉尺度和雾，不参与轨道积分。 */
export function cameraAltitude(p: T.Vector3, center: T.Vector3) {
  return Math.hypot(p.x - center.x, (p.y - center.y) / flat, p.z - center.z) - R;
}

/** 检查视线线段到椭球中心的最小距离，避免地球背面的飞行器标签穿透地表。 */
export function planetOccludes(eye: T.Vector3, target: T.Vector3, center: T.Vector3) {
  const a = eye.clone().sub(center),
    v = target.clone().sub(eye);
  a.y /= flat;
  v.y /= flat;
  const k = T.MathUtils.clamp(-a.dot(v) / Math.max(1e-18, v.lengthSq()), 0, 1);
  return a.addScaledVector(v, k).lengthSq() < (R - 0.001) ** 2;
}

export function starField() {
  const n = 17500;
  const pos = new Float32Array(n * 3),
    color = new Float32Array(n * 3),
    size = new Float32Array(n);
  const rng = rand(786);
  const axis = new T.Vector3(0.94, 0.28, 0.16).normalize();
  for (let i = 0; i < n; i++) {
    let u = rng() * 2 - 1;
    if (i < n * 0.49) u = (rng() + rng() + rng() - 1.5) * 0.23;
    const v = rng() * 2 * Math.PI,
      a = Math.sqrt(1 - u * u);
    const pt = new T.Vector3(a * Math.cos(v), u, a * Math.sin(v)).applyAxisAngle(axis, 1.04);
    pos.set(pt.toArray(), i * 3);
    const t = rng(),
      mag = Math.pow(rng(), 8);
    const c = t < 0.18 ? [1, 0.81, 0.61] : t < 0.6 ? [0.54, 0.72, 1] : [1, 0.98, 0.9];
    color.set(
      c.map((v) => v * (0.089 + 1.07 * mag)),
      i * 3,
    );
    size[i] = 1.25 + mag * 1.8;
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.BufferAttribute(pos, 3));
  g.setAttribute('color', new T.BufferAttribute(color, 3));
  g.setAttribute('size', new T.BufferAttribute(size, 1));
  const m = new T.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    blending: T.AdditiveBlending,
    uniforms: { dpr: { value: 1 } },
    vertexShader: `
      attribute vec3 color; attribute float size; varying vec3 radiance; uniform float dpr;
      void main(){
        radiance=color;
        gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
        gl_PointSize=size*dpr;
      }`,
    fragmentShader: `
      varying vec3 radiance;
      void main(){
        vec2 p=gl_PointCoord-.5;
        float a=1.-smoothstep(.0,.49,length(p));
        gl_FragColor=vec4(radiance*a,a);
      }`,
  });
  const stars = new T.Points(g, m);
  stars.renderOrder = -1001;
  stars.frustumCulled = false;
  return stars;
}

export class EarthSystem {
  group = new T.Group();
  earth: T.Mesh;
  stars = starField();
  moon: T.Mesh<T.SphereGeometry, T.MeshStandardMaterial>;
  sunLight = new T.DirectionalLight(0xfff5e8, 2.9);
  fill = new T.HemisphereLight(0xb4d6ff, 0x6e6254, 0.46);
  earthUniforms: Record<string, T.IUniform>;
  ready: Promise<void>;
  /** 月面贴图载入后供近月地形共用 */
  onMoonMap: (map: T.Texture) => void = () => {};
  private mapsOK = false;
  private sunColor = new T.Color(0xfff7ec);
  private dawnColor = new T.Color(0xffb378);
  private up = new T.Vector3();
  private grey = new T.Color();
  private black = new T.Color();
  private cumulus = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false });
  private cumulusQuad: FullScreenQuad;
  private view = { invProjection: { value: new T.Matrix4() }, cameraTurn: { value: new T.Matrix3() } };

  constructor(
    private scene: T.Scene,
    private renderer: T.WebGLRenderer,
    clouds: T.Data3DTexture,
  ) {
    const uniforms = (this.earthUniforms = {
      dayMap: { value: null },
      nightMap: { value: null },
      cloudMap: { value: null },
      landMask: { value: null },
      noiseMap: { value: noiseMap },
      digital: { value: true },
      sunDir: { value: new T.Vector3(1, 0, 0) },
      clouds3D: { value: clouds },
      weather: { value: true },
      storm,
      observer: { value: new T.Vector3() },
      observerC: { value: 1 },
      up: { value: this.up },
      east: { value: new T.Vector3() },
      altitude: { value: 0 },
      gmst: { value: 0 },
      time: { value: 0 },
      sunSize: { value: 1 },
      cloudBuffer: { value: this.cumulus.texture },
      screenTexel: { value: new T.Vector2(1, 1) },
    });
    this.cumulusQuad = new FullScreenQuad(
      new T.ShaderMaterial({
        uniforms: { ...uniforms, ...this.view },
        vertexShader: cumulusVertex,
        fragmentShader: cumulusFragment,
        depthTest: false,
        depthWrite: false,
      }),
    );
    const mat = new T.ShaderMaterial({
      uniforms,
      vertexShader: planetVertex,
      fragmentShader: planetFragment,
      depthTest: true,
      depthWrite: true,
      depthFunc: T.AlwaysDepth,
      blending: T.CustomBlending,
      blendSrc: T.OneFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
    });
    this.earth = new T.Mesh(new T.PlaneGeometry(2, 2), mat);
    this.earth.frustumCulled = false;
    this.earth.renderOrder = -1000;
    // 几何旋转到月固系：+X 指向地球一侧的零经度，+Z 为北极。
    this.moon = new T.Mesh(new T.SphereGeometry(1737.4, 128, 80).rotateX(Math.PI / 2), new T.MeshStandardMaterial({ roughness: 1, fog: false }));
    scene.fog = new T.FogExp2(0xb9d7ef, 0);
    const light = this.sunLight;
    light.castShadow = true;
    light.shadow.mapSize.setScalar(Math.min(2048, renderer.capabilities.maxTextureSize));
    light.shadow.bias = -0.00012;
    light.shadow.radius = 2;
    this.scene.add(this.earth, this.stars, this.group, this.moon, light, light.target, this.fill);
    this.ready = this.textures();
  }

  private async textures() {
    // ImageBitmap 在后台线程解码，大幅地表贴图不再阻塞首帧。翻转同样在解码时完成。
    const loader = new T.ImageBitmapLoader();
    loader.setOptions({ imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const load = async (file: string, srgb: boolean) => {
      const t = new T.Texture(await loader.loadAsync(import.meta.env.BASE_URL + 'textures/' + file + '.webp'));
      t.flipY = false;
      t.needsUpdate = true;
      if (srgb) t.colorSpace = T.SRGBColorSpace;
      t.anisotropy = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 4);
      t.wrapS = T.RepeatWrapping;
      this.renderer.initTexture(t);
      return t;
    };
    // 缺少非关键贴图仍可启动，保留数字地球作为降级模式。
    const maps = await Promise.allSettled([
      load('land_mask', false),
      load('earth_daymap', true),
      load('earth_nightmap', true),
      load('earth_clouds', false),
      load('moon', true),
    ]);
    ['landMask', 'dayMap', 'nightMap', 'cloudMap'].forEach((key, i) => {
      const map = maps[i];
      if (map.status === 'fulfilled') this.earthUniforms[key].value = map.value;
    });
    this.mapsOK = maps.slice(1, 4).every((t) => t.status === 'fulfilled');
    if (maps[4].status === 'fulfilled') {
      this.moon.material.map = maps[4].value;
      this.onMoonMap(maps[4].value);
      this.moon.material.needsUpdate = true;
    }
  }

  private sky = new T.Color(0xb4d6ff);
  /** 远景球体换成当前着陆目标 */
  setBody(body: { id: string; radius: number }, map: T.Texture | null) {
    this.moon.scale.setScalar(body.radius / 1737400);
    // 太阳视半径随日心距离变化，火星的太阳由天空层绘制。
    this.earthUniforms.sunSize.value = body.id === 'mercury' ? 2.4 : body.id === 'mars' ? 0.66 : 1;
    // 火星底图偏红，按近地面看到的赭色校正
    this.moon.material.color.setRGB(...((body.id === 'mars' ? [1, 1.28, 1.35] : [1, 1, 1]) as [number, number, number]));
    if (!map || this.moon.material.map === map) return;
    this.moon.material.map = map;
    this.moon.material.needsUpdate = true;
  }

  /** 月面附近没有天光，只留被照亮的月壤从下方反射的弱光；air 为火星大气的相对密度。up 为空时恢复地球环境。 */
  lunar(up: T.Vector3 | null, sun: T.Vector3, air = 0) {
    const { fill, scene } = this;
    fill.color.copy(this.sky);
    if (!up) return;
    const day = T.MathUtils.smoothstep(up.dot(sun), -0.02, 0.35);
    fill.color.setRGB(0.012, 0.014, 0.018);
    fill.groundColor.setRGB(0.62, 0.59, 0.55);
    fill.position.copy(up);
    fill.intensity = 0.06 + 0.75 * day;
    scene.environmentIntensity = 0.05 + 0.1 * day;
    if (air > 0) {
      fill.color.lerp(this.grey.setRGB(0.72, 0.47, 0.3), air);
      fill.groundColor.setRGB(0.6, 0.33, 0.19);
      fill.intensity += 0.55 * day * air;
    }
    scene.environmentRotation.setFromQuaternion(new T.Quaternion().setFromUnitVectors(polar, up));
  }

  setSize(width: number, height: number, scale: number) {
    this.earthUniforms.screenTexel.value.set(1 / width, 1 / height);
    this.cumulus.setSize(Math.ceil(width * scale), Math.ceil(height * scale));
  }

  /** 在主场景之前积分低空积云，地球着色器随后只读取一次结果。 */
  renderClouds(camera: T.PerspectiveCamera) {
    const u = this.earthUniforms;
    if (!u.weather.value || u.digital.value || u.altitude.value >= 45) return;
    this.view.invProjection.value.copy(camera.projectionMatrixInverse);
    this.view.cameraTurn.value.setFromMatrix4(camera.matrixWorld);
    this.renderer.setRenderTarget(this.cumulus);
    this.cumulusQuad.render(this.renderer);
    this.renderer.setRenderTarget(null);
  }

  update(
    center: T.Vector3,
    gmst: number,
    sunDir: T.Vector3,
    moonPos: T.Vector3,
    camera: T.Camera,
    alt: number,
    time: number,
    digital = false,
    focus = new T.Vector3(),
    shadowRadius = 0.05,
    illum = 1,
    moonTurn: T.Quaternion | null = null,
  ) {
    this.group.position.copy(center);
    this.group.rotation.y = gmst;
    const u = this.earthUniforms;
    const observer: T.Vector3 = u.observer.value;
    observer.copy(camera.position).sub(center);
    // 行星附近地球只是一个光点，限制距离以保持单精度求交稳定。
    if (observer.lengthSq() > 1e14) observer.setLength(1e7);
    observer.y /= flat;
    u.observerC.value = observer.lengthSq() - R * R;
    this.up.copy(observer);
    this.up.y /= flat;
    this.up.normalize();
    u.east.value.set(this.up.z, 0, -this.up.x).normalize();
    u.sunDir.value.copy(sunDir);
    u.altitude.value = Math.max(alt, 0);
    u.time.value = time;
    u.gmst.value = gmst;
    u.digital.value = digital || !this.mapsOK;
    this.stars.material.uniforms.dpr.value = this.renderer.getPixelRatio();
    this.stars.visible = alt > 13 || sunDir.dot(this.up) < 0.04;
    this.moon.position.copy(moonPos);
    if (moonTurn) this.moon.quaternion.copy(moonTurn);

    const sunHeight = sunDir.dot(this.up);
    const space = T.MathUtils.smoothstep(alt, 18, 105);
    const day = T.MathUtils.smoothstep(sunHeight, -0.1, 0.15);
    const mist = this.scene.fog as T.FogExp2;
    mist.density = 0.89 * (1 - T.MathUtils.smoothstep(alt, 0.32, 3.28));
    mist.color.setRGB(0.005 + 0.446 * day, 0.009 + 0.631 * day, 0.029 + 0.872 * day);
    // 云层压暗直射光，保留散射光；雨幕缩短能见距离，闪电瞬间提亮环境。
    const { y: rain, z: flash, w: gloom } = storm.value;
    mist.density *= 1 + 1.6 * rain;
    mist.color.lerp(this.grey.setRGB(0.47, 0.52, 0.58).lerp(this.black.setRGB(0.17, 0.2, 0.24), gloom * gloom).multiplyScalar(0.02 + 0.98 * day), gloom * 0.94);
    const light = this.sunLight;
    light.target.position.copy(focus);
    light.position.copy(focus).addScaledVector(sunDir, 0.28);
    light.color
      .copy(this.dawnColor)
      .lerp(this.sunColor, T.MathUtils.lerp(T.MathUtils.smoothstep(sunHeight, 0.025, 0.42), 1, space));
    light.intensity = T.MathUtils.lerp(3.05 * day * (1 - 0.9 * gloom), 3.15 * illum, space);
    const shadow = light.shadow;
    const sc = shadow.camera;
    if (sc.right !== shadowRadius) {
      sc.left = sc.bottom = -shadowRadius;
      sc.right = sc.top = shadowRadius;
      sc.near = 0.02;
      sc.far = 0.64;
      sc.updateProjectionMatrix();
      shadow.normalBias = shadowRadius * 0.00105;
    }
    this.fill.position.copy(this.up);
    this.fill.intensity = T.MathUtils.lerp((0.21 + 0.55 * day) * (1 + 0.1 * gloom) + 3.4 * flash, 0.19 + 0.11 * illum, space);
    this.fill.groundColor.setHex(space > 0.5 ? 0x899eb8 : 0x847563);
    this.scene.environmentIntensity = T.MathUtils.lerp((0.12 + 0.17 * day) * (1 - 0.42 * gloom), 0.115 + 0.185 * illum, space);
    this.scene.environmentRotation.setFromQuaternion(new T.Quaternion().setFromUnitVectors(polar, this.up));
  }
}
export { KM };

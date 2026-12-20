/**
 * 单帧渲染流程。只有场景缓冲需要多重采样和深度，烟云合成、泛光与输出都写入普通缓冲，
 * 省去通用 EffectComposer 在每个全屏通道后重复解析 MSAA 的开销。
 */
import * as T from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { CameraOutput } from './cameraOutput';
import type { LaunchCloudPass } from './volume';

/** 只生成泛光纹理。叠加留给输出着色器完成，不再单独混合一次全屏缓冲。 */
export class BloomTexture extends UnrealBloomPass {
  get texture() {
    return this.renderTargetsHorizontal[0].texture;
  }

  extract(renderer: T.WebGLRenderer, source: T.Texture) {
    const quad = this.fsQuad;
    const draw = (material: T.ShaderMaterial, target: T.WebGLRenderTarget) => {
      quad.material = material;
      renderer.setRenderTarget(target);
      quad.render(renderer);
    };
    const high = this.highPassUniforms as Record<string, T.IUniform>;
    high.tDiffuse.value = source;
    high.luminosityThreshold.value = this.threshold;
    draw(this.materialHighPassFilter, this.renderTargetBright);
    let input = this.renderTargetBright;
    for (let i = 0; i < this.nMips; i++) {
      const blur = this.separableBlurMaterials[i],
        across = this.renderTargetsHorizontal[i],
        down = this.renderTargetsVertical[i];
      blur.uniforms.colorTexture.value = input.texture;
      blur.uniforms.direction.value = alongX;
      draw(blur, across);
      blur.uniforms.colorTexture.value = across.texture;
      blur.uniforms.direction.value = alongY;
      draw(blur, down);
      input = down;
    }
    const mix = this.compositeMaterial.uniforms;
    mix.bloomStrength.value = this.strength;
    mix.bloomRadius.value = this.radius;
    mix.bloomTintColors.value = this.bloomTintColors;
    draw(this.compositeMaterial, this.renderTargetsHorizontal[0]);
  }
}
const alongX = new T.Vector2(1, 0);
const alongY = new T.Vector2(0, 1);

export class FramePipeline {
  readonly bloom = new BloomTexture(new T.Vector2(1, 1), 0.34, 0.43, 1.2);
  private readonly scene: T.WebGLRenderTarget;
  private readonly mixed = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false });
  private readonly output = new CameraOutput();

  constructor(
    private renderer: T.WebGLRenderer,
    samples: number,
    private smoke: LaunchCloudPass,
  ) {
    this.scene = new T.WebGLRenderTarget(1, 1, {
      type: T.HalfFloatType,
      depthTexture: new T.DepthTexture(1, 1),
      samples,
    });
    this.output.renderToScreen = true;
  }

  /** 宽高为绘图缓冲的实际像素数，marchScale 为体积步进的线性比例。 */
  setSize(width: number, height: number, marchScale: number) {
    this.scene.setSize(width, height);
    this.mixed.setSize(width, height);
    this.smoke.setSize(width, height, marchScale);
    this.bloom.setSize(width, height);
    this.output.setSize(width, height);
  }

  /**
   * 用极小的画幅绘制一次全部部件，包括尚未出现的尾焰、分离排气和太阳翼。
   * 着色器、图形管线状态和几何缓冲在启动画面后就绪，点火与分离瞬间不再停顿。
   */
  warm(scene: T.Scene, camera: T.Camera) {
    const { renderer, smoke } = this;
    const hidden: T.Object3D[] = [],
      culled: T.Object3D[] = [];
    scene.traverse((o) => {
      if (!o.visible) hidden.push(o);
      if (o.frustumCulled) culled.push(o);
    });
    for (const o of hidden) o.visible = true;
    for (const o of culled) o.frustumCulled = false;
    const tiny = new T.WebGLRenderTarget(8, 8, {
      type: T.HalfFloatType,
      depthTexture: new T.DepthTexture(8, 8),
      samples: this.scene.samples,
    });
    renderer.setRenderTarget(tiny);
    renderer.render(scene, camera);
    smoke.render(renderer, this.mixed, tiny);
    renderer.setRenderTarget(null);
    tiny.depthTexture!.dispose();
    tiny.dispose();
    for (const o of hidden) o.visible = false;
    for (const o of culled) o.frustumCulled = true;
  }

  render(scene: T.Scene, camera: T.Camera) {
    const { renderer, smoke, bloom } = this;
    renderer.setRenderTarget(this.scene);
    renderer.render(scene, camera);
    let color = this.scene;
    // 后处理四边形覆盖全部像素，不需要先清屏。
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    if (smoke.enabled) {
      smoke.render(renderer, this.mixed, this.scene);
      color = this.mixed;
    }
    if (bloom.enabled) bloom.extract(renderer, color.texture);
    this.output.glow = bloom.enabled ? bloom.texture : null;
    this.output.render(renderer, color, color, 0, false);
    renderer.autoClear = autoClear;
  }
}

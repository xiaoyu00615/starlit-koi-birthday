import { AdditiveBlending, ShaderMaterial, Vector3 } from 'three';

/**
 * 星点材质。
 *
 * 为什么自己写 shader 而不是用 PointsMaterial：
 * - 中心高亮 + 外围柔光需要在片元里做双段衰减，贴图做不到「按距离连续可调」；
 * - 需要按图层区分「屏幕固定大小」（远景）与「透视缩放」（近景）；
 * - 需要极轻的闪烁，但不能逐帧改属性（那会产生大量临时对象）。
 *
 * 颜色按显示空间传值（0–1 的 sRGB 分量）：自定义 shader 的输出不经过
 * three 的色彩空间转换，直接把 sRGB 分量写进帧缓冲才是设计稿上的颜色。
 */

const VERTEX_SHADER = /* glsl */ `
  uniform float uPixelRatio;
  uniform float uSizeScale;
  uniform float uDepthReference;
  uniform float uTwinkle;
  uniform float uTime;
  uniform float uDrift;
  // G19 星空后退底层（默认全 0 = G18 行为逐位不变）：
  // uRecessionOffset 后退偏移向量，uWrapBox 环绕回收盒边长，
  // uStreak 速度拖尾量。见 camera-core/starRecession.ts。
  uniform vec3 uCameraPosition;
  uniform vec3 uRecessionOffset;
  uniform float uWrapBox;
  uniform float uStreak;

  attribute float aSize;
  attribute float aOpacity;
  attribute vec3 aColor;
  attribute float aPhase;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vSize;
  varying vec2 vRadialDir;
  varying float vStreak;

  void main() {
    vec3 offset = vec3(0.0);
    if (uDrift > 0.0) {
      float phase = uTime * 0.14 + aPhase * 6.28318;
      offset.x = sin(phase) * uDrift;
      offset.y = cos(phase * 0.78) * uDrift * 0.7;
      offset.z = sin(phase * 0.53) * uDrift * 0.5;
    }

    // 后退：渲染位置 = 世界位置 − 后退偏移。G19 偏移 =
    // 相机位置×增益（视差放大）；G20 偏移 = ∫相机位移×增益
    // （只跟随真实运动，星尘严格向后退，见 starRecession.ts）。
    vec3 world = position + offset - uRecessionOffset;
    vec3 rel = world - uCameraPosition;
    float wrapFade = 1.0;
    if (uWrapBox > 0.0) {
      rel = mod(rel + uWrapBox * 0.5, uWrapBox) - uWrapBox * 0.5;
      float edge = max(abs(rel.x), max(abs(rel.y), abs(rel.z))) / uWrapBox;
      wrapFade = 1.0 - smoothstep(0.34, 0.5, edge);
    }
    vec4 mvPosition = modelViewMatrix * vec4(uCameraPosition + rel, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    float perspective = uDepthReference > 0.0
      ? clamp(uDepthReference / max(-mvPosition.z, 1.0), 0.14, 4.0)
      : 1.0;

    float twinkle = 1.0 - uTwinkle * 0.45 * (0.5 + 0.5 * sin(uTime * 1.6 + aPhase * 24.7));

    // 拖尾：沿屏幕径向拉长，离中心越远越长（光流径向流）。
    vec2 ndc = gl_Position.xy / max(gl_Position.w, 1e-6);
    float radial = length(ndc);
    vRadialDir = radial > 1e-4 ? ndc / radial : vec2(1.0, 0.0);
    vStreak = uStreak * smoothstep(0.04, 0.95, radial);

    gl_PointSize = clamp(
      aSize * uPixelRatio * uSizeScale * perspective * (1.0 + vStreak * 0.9),
      1.0,
      64.0 * uPixelRatio
    );

    vAlpha = aOpacity * twinkle * wrapFade;
    vColor = aColor;
    vSize = aSize;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vSize;
  varying vec2 vRadialDir;
  varying float vStreak;

  void main() {
    vec2 coord = gl_PointCoord - vec2(0.5);
    // 拖尾：径向分量压缩 → 光点沿径向拉长成短线。
    float radialPart = dot(coord, vRadialDir);
    vec2 tangentPart = coord - vRadialDir * radialPart;
    coord = tangentPart + vRadialDir * (radialPart / (1.0 + vStreak * 1.7));
    float dist = length(coord);

    if (dist > 0.5) {
      discard;
    }

    // 核心（硬） + 光晕（软）两段：核心给「点」，光晕给「辉」。
    // 光晕权重随点尺寸增大：大星必须真的有"晕"，否则只是个大像素点。
    float core = smoothstep(0.5, 0.0, dist);
    float haloWeight = clamp(0.3 + vSize * 0.055, 0.3, 0.9);
    float halo = pow(core, 0.6) * haloWeight;
    float alpha = (pow(core, 2.4) + halo) * vAlpha;

    vec3 color = vColor * (0.72 + core * 0.9);
    gl_FragColor = vec4(color, alpha);
  }
`;

export type StarPointMaterialOptions = {
  /** 0 表示屏幕固定大小；> 0 为透视参考距离。 */
  depthReference: number;
  /** 闪烁强度 0–1。 */
  twinkle: number;
};

export type StarPointUniforms = {
  uTime: { value: number };
  uPixelRatio: { value: number };
  uSizeScale: { value: number };
  uCameraPosition: { value: Vector3 };
  uRecessionOffset: { value: Vector3 };
  uWrapBox: { value: number };
  uStreak: { value: number };
};

export function createStarPointMaterial(options: StarPointMaterialOptions): {
  material: ShaderMaterial;
  uniforms: StarPointUniforms;
} {
  const uniforms: StarPointUniforms = {
    uTime: { value: 0 },
    uPixelRatio: { value: 1 },
    uSizeScale: { value: 1 },
    uCameraPosition: { value: new Vector3() },
    uRecessionOffset: { value: new Vector3() },
    uWrapBox: { value: 0 },
    uStreak: { value: 0 },
  };

  const material = new ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uPixelRatio: uniforms.uPixelRatio,
      uSizeScale: uniforms.uSizeScale,
      uDepthReference: { value: options.depthReference },
      uTwinkle: { value: options.twinkle },
      uDrift: { value: 0 },
      uCameraPosition: uniforms.uCameraPosition,
      uRecessionOffset: uniforms.uRecessionOffset,
      uWrapBox: uniforms.uWrapBox,
      uStreak: uniforms.uStreak,
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });

  return { material, uniforms };
}

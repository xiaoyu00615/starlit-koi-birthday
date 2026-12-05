import { AdditiveBlending, ShaderMaterial } from 'three';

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

  attribute float aSize;
  attribute float aOpacity;
  attribute vec3 aColor;
  attribute float aPhase;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vSize;

  void main() {
    vec3 offset = vec3(0.0);
    if (uDrift > 0.0) {
      float phase = uTime * 0.14 + aPhase * 6.28318;
      offset.x = sin(phase) * uDrift;
      offset.y = cos(phase * 0.78) * uDrift * 0.7;
      offset.z = sin(phase * 0.53) * uDrift * 0.5;
    }

    vec4 mvPosition = modelViewMatrix * vec4(position + offset, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    float perspective = uDepthReference > 0.0
      ? clamp(uDepthReference / max(-mvPosition.z, 1.0), 0.14, 4.0)
      : 1.0;

    float twinkle = 1.0 - uTwinkle * 0.45 * (0.5 + 0.5 * sin(uTime * 1.6 + aPhase * 24.7));

    gl_PointSize = clamp(
      aSize * uPixelRatio * uSizeScale * perspective,
      1.0,
      46.0 * uPixelRatio
    );

    vAlpha = aOpacity * twinkle;
    vColor = aColor;
    vSize = aSize;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vSize;

  void main() {
    vec2 coord = gl_PointCoord - vec2(0.5);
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
};

export function createStarPointMaterial(options: StarPointMaterialOptions): {
  material: ShaderMaterial;
  uniforms: StarPointUniforms;
} {
  const uniforms: StarPointUniforms = {
    uTime: { value: 0 },
    uPixelRatio: { value: 1 },
    uSizeScale: { value: 1 },
  };

  const material = new ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uPixelRatio: uniforms.uPixelRatio,
      uSizeScale: uniforms.uSizeScale,
      uDepthReference: { value: options.depthReference },
      uTwinkle: { value: options.twinkle },
      uDrift: { value: 0 },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });

  return { material, uniforms };
}

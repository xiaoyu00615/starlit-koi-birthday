import { NoToneMapping, SRGBColorSpace, WebGLRenderer } from 'three';

import type { StarfieldPalette } from './StarfieldConfig';

/**
 * WebGL 能力探测。
 * 必须在挂载 canvas 之前调用：失败时整个三维层不创建，
 * 页面直接走 CSS 星空降级，而不是留一块黑屏。
 */
export function supportsWebGL(createCanvas?: () => HTMLCanvasElement | null): boolean {
  if (typeof document === 'undefined' && !createCanvas) {
    return false;
  }

  try {
    const canvas = createCanvas ? createCanvas() : document.createElement('canvas');
    if (!canvas) {
      return false;
    }

    const context =
      canvas.getContext('webgl2') ??
      canvas.getContext('webgl') ??
      canvas.getContext('experimental-webgl');

    return Boolean(context);
  } catch {
    return false;
  }
}

export type RendererHandle = {
  renderer: WebGLRenderer;
  setSize: (width: number, height: number, pixelRatio: number) => void;
  setPixelRatio: (pixelRatio: number) => void;
  dispose: () => void;
};

export type RendererOptions = {
  antialias: boolean;
  pixelRatio: number;
};

/**
 * 渲染器封装。
 * 关闭 tone mapping：星点是叠加上去的自发光的，ACES 会把高光压灰，
 * 反而让金色星轨失去「亮而不过曝」的层次。
 */
export function createRenderer(
  canvas: HTMLCanvasElement,
  palette: StarfieldPalette,
  options: RendererOptions,
): RendererHandle | null {
  let renderer: WebGLRenderer;

  try {
    renderer = new WebGLRenderer({
      canvas,
      antialias: options.antialias,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
    });
  } catch {
    return null;
  }

  renderer.setClearColor(palette.void, 1);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.setPixelRatio(options.pixelRatio);
  renderer.autoClear = true;

  return {
    renderer,
    setSize: (width: number, height: number, pixelRatio: number) => {
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
    },
    setPixelRatio: (pixelRatio: number) => {
      renderer.setPixelRatio(pixelRatio);
    },
    dispose: () => {
      // 只释放 three 自己持有的 GPU 资源与监听。
      // 不调用 forceContextLoss()：StrictMode 下会二次挂载同一 canvas，
      // 强行丢上下文会让第二次挂载拿不到可用 context。
      renderer.dispose();
    },
  };
}

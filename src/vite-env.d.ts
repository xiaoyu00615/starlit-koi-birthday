/// <reference types="vite/client" />

/**
 * 环境变量类型声明。
 * 只声明实际会读取的键，避免 `import.meta.env` 变成 any 口袋。
 */
interface ImportMetaEnv {
  /** 环境音乐地址；缺省时音频系统进入「未配置」状态而不是报错。 */
  readonly VITE_AMBIENT_AUDIO_SRC?: string;
  /** 固定旅程种子，用于截图与自动化测试；生产不配置即为随机。 */
  readonly VITE_JOURNEY_SEED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

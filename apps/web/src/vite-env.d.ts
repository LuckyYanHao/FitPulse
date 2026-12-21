/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 生产/联调时可指定 API 基地址；默认同源（由网关或开发代理转发 /api） */
  readonly VITE_API_BASE_URL?: string;
  /** 开发态身份栏显式开关：仅 DEV 构建且设为 true 时显示并发送 X-User-Id */
  readonly VITE_ENABLE_DEV_IDENTITY?: string;
}

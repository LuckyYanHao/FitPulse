export type DependencyStatus = 'up' | 'down';

export interface DependencyCheck {
  status: DependencyStatus;
  latencyMs: number;
  /** 失败原因摘要，已脱敏，不含连接串、账号或业务数据 */
  detail?: string;
}

export interface ServiceHealthMeta {
  service: string;
  version: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
}

/** 存活探针：进程可服务即返回 200，用于容器 liveness / 负载均衡摘流判断 */
export interface LivenessReport extends ServiceHealthMeta {
  status: 'ok';
}

/** 就绪探针：任一必需依赖不可用即为 degraded，HTTP 503 */
export interface ReadinessReport extends ServiceHealthMeta {
  status: 'ok' | 'degraded';
  checks: Record<'postgres' | 'redis', DependencyCheck>;
}

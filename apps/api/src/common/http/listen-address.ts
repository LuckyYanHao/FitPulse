import type { AddressInfo } from 'node:net';

export interface ListenEndpoint {
  host: string;
  port: number;
}

/**
 * 解析实际监听地址：端口配置为 0 时由系统分配，只有 server.address() 能拿到真实值；
 * Unix socket 等非 TCP 场景回退到配置值。
 */
export function resolveListenEndpoint(
  address: AddressInfo | string | null,
  fallback: ListenEndpoint,
): ListenEndpoint {
  if (address && typeof address === 'object') {
    return { host: address.address, port: address.port };
  }
  return fallback;
}

/** IPv6 字面量需加方括号，返回值可直接拼进 URL */
export function formatListenEndpoint({ host, port }: ListenEndpoint): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

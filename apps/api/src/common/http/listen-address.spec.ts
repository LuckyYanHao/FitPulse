import { formatListenEndpoint, resolveListenEndpoint } from './listen-address';

describe('listen-address', () => {
  it('以 server.address() 返回的实际绑定地址为准（端口为 0 时由系统分配）', () => {
    const endpoint = resolveListenEndpoint(
      { address: '127.0.0.1', family: 'IPv4', port: 45123 },
      { host: '127.0.0.1', port: 0 },
    );

    expect(endpoint).toEqual({ host: '127.0.0.1', port: 45123 });
  });

  it('非 TCP 句柄（Unix socket）或未监听时回退到配置值', () => {
    const fallback = { host: '0.0.0.0', port: 3000 };

    expect(resolveListenEndpoint('/tmp/fitpulse.sock', fallback)).toEqual(fallback);
    expect(resolveListenEndpoint(null, fallback)).toEqual(fallback);
  });

  it('IPv4 与主机名直接拼接主机端口', () => {
    expect(formatListenEndpoint({ host: '0.0.0.0', port: 3000 })).toBe('0.0.0.0:3000');
    expect(formatListenEndpoint({ host: 'localhost', port: 8080 })).toBe('localhost:8080');
  });

  it('IPv6 字面量加方括号，保证拼出的 URL 合法', () => {
    expect(formatListenEndpoint({ host: '::', port: 3000 })).toBe('[::]:3000');
    expect(formatListenEndpoint({ host: '::1', port: 3000 })).toBe('[::1]:3000');
  });
});

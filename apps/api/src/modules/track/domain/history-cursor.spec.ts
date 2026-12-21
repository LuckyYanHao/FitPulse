import { decodeHistoryCursor, encodeHistoryCursor } from './history-cursor';

describe('训练历史游标', () => {
  const cursor = {
    startedAt: '2026-12-20T08:15:00.000Z',
    id: '0f1b6a3e-2a4a-4a5b-9a5a-0f1b6a3e2a4a',
  };

  it('编码后可无损解码，并保持时间规范化', () => {
    const encoded = encodeHistoryCursor(cursor);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeHistoryCursor(encoded)).toEqual(cursor);
  });

  it('接受带时区偏移的时间并归一化为 UTC', () => {
    const encoded = Buffer.from(`2026-12-20T16:15:00+08:00|${cursor.id}`).toString('base64url');
    expect(decodeHistoryCursor(encoded)).toEqual(cursor);
  });

  it('非法游标返回 null，不做宽容修复', () => {
    expect(decodeHistoryCursor('not-a-cursor')).toBeNull();
    expect(
      decodeHistoryCursor(Buffer.from('2026-12-20T08:15:00.000Z|not-a-uuid').toString('base64url')),
    ).toBeNull();
    expect(
      decodeHistoryCursor(
        Buffer.from('not-a-time|0f1b6a3e-2a4a-4a5b-9a5a-0f1b6a3e2a4a').toString('base64url'),
      ),
    ).toBeNull();
    expect(decodeHistoryCursor('')).toBeNull();
  });
});

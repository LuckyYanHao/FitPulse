/**
 * 训练历史游标（PRD HI-01）：`base64url(startedAt|id)`。
 *
 * 采用 keyset 分页而不是 offset：新增记录不会导致翻页重复/漏项。
 * 游标对端侧不透明，解析失败一律 400（由服务层转 VALIDATION_ERROR）。
 */
export interface HistoryCursor {
  startedAt: string;
  id: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function encodeHistoryCursor(cursor: HistoryCursor): string {
  return Buffer.from(`${cursor.startedAt}|${cursor.id}`, 'utf8').toString('base64url');
}

/** 非法/被篡改游标返回 null，由调用方转换为 400；不做宽容修复 */
export function decodeHistoryCursor(raw: string): HistoryCursor | null {
  let decoded: string;
  try {
    decoded = Buffer.from(raw, 'base64url').toString('utf8');
  } catch {
    return null;
  }

  const separator = decoded.lastIndexOf('|');
  if (separator <= 0) {
    return null;
  }
  const startedAtRaw = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  if (!UUID_PATTERN.test(id)) {
    return null;
  }

  const parsed = Date.parse(startedAtRaw);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return { startedAt: new Date(parsed).toISOString(), id: id.toLowerCase() };
}

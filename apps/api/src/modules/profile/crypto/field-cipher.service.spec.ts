import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/configuration';
import { FieldCipherService, sensitivePayloadAad } from './field-cipher.service';

const KEY_A = Buffer.alloc(32, 1).toString('base64');
const KEY_B = Buffer.alloc(32, 2).toString('base64');

function createCipher(overrides: Partial<AppConfig> = {}): FieldCipherService {
  const config = new ConfigService<AppConfig>({
    profileEncryptionKey: KEY_A,
    profileEncryptionKeyPrevious: null,
    profileEncryptionKeyVersion: 1,
    ...overrides,
  }) as unknown as ConfigService<AppConfig, true>;
  return new FieldCipherService(config);
}

describe('FieldCipherService', () => {
  const aad = sensitivePayloadAad('11111111-1111-4111-8111-111111111111');

  it('加密后可解密，且每次密文不同（随机 IV）', () => {
    const cipher = createCipher();
    const plaintext = JSON.stringify({ health: { conditions: [{ code: 'hypertension' }] } });

    const first = cipher.encrypt(plaintext, aad);
    const second = cipher.encrypt(plaintext, aad);

    expect(first).not.toBe(second);
    expect(first.startsWith('v1.1.')).toBe(true);
    expect(first).not.toContain('hypertension');
    expect(cipher.decrypt(first, aad)).toBe(plaintext);
  });

  it('AAD 不匹配（跨画像/跨字段搬运）时解密失败', () => {
    const cipher = createCipher();
    const envelope = cipher.encrypt('{"health":{}}', aad);

    expect(() => cipher.decrypt(envelope, sensitivePayloadAad('other-profile'))).toThrow(
      /解密失败/,
    );
  });

  it('密文被篡改时解密失败，且错误信息不包含密文内容', () => {
    const cipher = createCipher();
    const envelope = cipher.encrypt('{"health":{}}', aad);
    const parts = envelope.split('.');
    const ciphertext = parts[4] ?? '';
    parts[4] = `${ciphertext.slice(0, -2)}AA`;
    const tampered = parts.join('.');

    expect(() => cipher.decrypt(tampered, aad)).toThrow(/解密失败/);
    expect(() => cipher.decrypt(tampered, aad)).not.toThrow(tampered);
  });

  it('密文格式非法时快速失败', () => {
    const cipher = createCipher();

    expect(() => cipher.decrypt('not-an-envelope', aad)).toThrow(/格式非法/);
    expect(() => cipher.decrypt('v2.1.a.b.c', aad)).toThrow(/格式非法/);
  });

  it('缺少对应密钥版本时提示版本号（不含密钥）', () => {
    const cipher = createCipher();
    const envelope = cipher.encrypt('{}', aad);
    const parts = envelope.split('.');
    parts[1] = '9';

    expect(() => cipher.decrypt(parts.join('.'), aad)).toThrow(/密钥版本 9/);
  });

  it('密钥轮换期间可用上一版密钥解密旧数据', () => {
    const oldCipher = createCipher({ profileEncryptionKey: KEY_A, profileEncryptionKeyVersion: 1 });
    const envelope = oldCipher.encrypt('{"health":{"conditions":[]}}', aad);

    const rotated = createCipher({
      profileEncryptionKey: KEY_B,
      profileEncryptionKeyPrevious: KEY_A,
      profileEncryptionKeyVersion: 2,
    });

    expect(rotated.decrypt(envelope, aad)).toBe('{"health":{"conditions":[]}}');
    expect(rotated.encrypt('{}', aad).startsWith('v1.2.')).toBe(true);
  });
});

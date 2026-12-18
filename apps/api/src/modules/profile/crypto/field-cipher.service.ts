import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/configuration';

const ALGORITHM = 'aes-256-gcm';
const ENVELOPE_PREFIX = 'v1';
const IV_BYTES = 12;
const ENVELOPE_PARTS = 5;

/**
 * 字段级加密（ADR-001 D5）。
 *
 * - AES-256-GCM，随机 96-bit IV，128-bit 认证标签；
 * - envelope：`v1.<keyVersion>.<iv>.<tag>.<ciphertext>`（base64url）；
 * - AAD 绑定 `<profileId>:<字段名>`，防止密文跨用户/跨字段搬运；
 * - 支持用上一版密钥解密（轮换过渡），新写入始终使用当前密钥。
 *
 * 安全约束：任何异常信息都不得包含明文或密钥内容。
 */
@Injectable()
export class FieldCipherService {
  private readonly currentVersion: number;
  private readonly keys = new Map<number, Buffer>();

  constructor(config: ConfigService<AppConfig, true>) {
    this.currentVersion = config.get('profileEncryptionKeyVersion', { infer: true });
    const currentKey = String(config.get('profileEncryptionKey', { infer: true }));
    this.keys.set(this.currentVersion, Buffer.from(currentKey, 'base64'));

    const previous = config.get('profileEncryptionKeyPrevious', { infer: true });
    if (previous && this.currentVersion > 1) {
      this.keys.set(this.currentVersion - 1, Buffer.from(previous, 'base64'));
    }
  }

  get keyVersion(): number {
    return this.currentVersion;
  }

  encrypt(plaintext: string, aad: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.getKey(this.currentVersion), iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return [
      ENVELOPE_PREFIX,
      String(this.currentVersion),
      iv.toString('base64url'),
      tag.toString('base64url'),
      ciphertext.toString('base64url'),
    ].join('.');
  }

  decrypt(envelope: string, aad: string): string {
    const parts = envelope.split('.');
    if (parts.length !== ENVELOPE_PARTS || parts[0] !== ENVELOPE_PREFIX) {
      throw new Error('敏感数据密文格式非法');
    }

    const version = Number(parts[1]);
    if (!Number.isInteger(version) || version < 1) {
      throw new Error('敏感数据密文密钥版本非法');
    }

    const key = this.keys.get(version);
    if (!key) {
      throw new Error(`敏感数据缺少可用密钥版本 ${version}，请检查密钥轮换配置`);
    }

    const iv = Buffer.from(parts[2] ?? '', 'base64url');
    const tag = Buffer.from(parts[3] ?? '', 'base64url');
    const ciphertext = Buffer.from(parts[4] ?? '', 'base64url');

    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv);
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      // 不抛出底层错误，避免任何密文/密钥线索进入日志
      throw new Error('敏感数据解密失败（密钥不匹配或数据被篡改）');
    }
  }

  private getKey(version: number): Buffer {
    const key = this.keys.get(version);
    if (!key) {
      throw new Error(`密钥版本 ${version} 不可用`);
    }
    return key;
  }
}

/** 加密附加数据：绑定画像 ID 与字段名，防止密文被跨记录复用 */
export function sensitivePayloadAad(profileId: string, field = 'sensitive_payload'): string {
  return `${profileId}:${field}`;
}

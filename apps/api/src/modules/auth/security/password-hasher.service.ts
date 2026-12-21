import { Injectable } from '@nestjs/common';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';

/**
 * 密码慢哈希（argon2id）。
 * 参数取 OWASP 推荐的最小可用档：m=19MiB, t=2, p=1；
 * 编码串自带算法与参数，升级参数后旧哈希仍可验证。
 */
const ARGON2_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

/** 未知邮箱时用于对齐耗时的哑哈希原文（不是任何真实账号的密码） */
const DUMMY_PASSWORD = 'fitpulse-timing-equalizer-2026';

@Injectable()
export class PasswordHasher {
  private dummyHash: Promise<string> | null = null;

  hash(password: string): Promise<string> {
    return argon2Hash(password, ARGON2_OPTIONS);
  }

  async verify(encodedHash: string, password: string): Promise<boolean> {
    try {
      return await argon2Verify(encodedHash, password);
    } catch {
      // 哈希串损坏或算法不支持时按验证失败处理，不向调用方泄露细节
      return false;
    }
  }

  /**
   * 邮箱不存在时也执行一次等价耗时的校验，
   * 降低通过响应时间枚举已注册邮箱的风险。
   */
  async verifyAgainstDummy(password: string): Promise<void> {
    this.dummyHash ??= argon2Hash(DUMMY_PASSWORD, ARGON2_OPTIONS);
    const encoded = await this.dummyHash;
    await this.verify(encoded, password);
  }
}

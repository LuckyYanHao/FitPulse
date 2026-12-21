import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { ApiError } from '../../../common/errors/api-error';
import type { AppConfig } from '../../../config/configuration';

const ISSUER = 'fitpulse-api';
const AUDIENCE = 'fitpulse-client';
const ALGORITHM = 'HS256';
/** 允许端侧与服务端 5 秒时钟漂移，避免临界过期误判 */
const CLOCK_TOLERANCE_SEC = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface IssuedAccessToken {
  token: string;
  expiresAt: Date;
  expiresInSec: number;
}

export interface VerifiedAccessToken {
  userId: string;
  tokenId: string;
  expiresAt: Date;
}

/**
 * access token 签发与校验（JWT / HS256）。
 * - 密钥仅从环境变量读取（启动期已校验），不在代码中兜底；
 * - 校验固定算法白名单，拒绝 `alg=none` 与算法混淆；
 * - 任何失败（过期、篡改、签发方不符）统一抛 401 统一文案，不区分原因。
 */
@Injectable()
export class AccessTokenService {
  private readonly secret: string;
  private readonly ttlSec: number;

  constructor(config: ConfigService<AppConfig, true>) {
    this.secret = config.get('authJwtSecret', { infer: true });
    this.ttlSec = config.get('authAccessTokenTtlSec', { infer: true });
  }

  get accessTokenTtlSec(): number {
    return this.ttlSec;
  }

  issue(userId: string, now: Date = new Date()): IssuedAccessToken {
    const issuedAtSec = Math.floor(now.getTime() / 1000);
    const token = jwt.sign({ typ: 'access', iat: issuedAtSec }, this.secret, {
      algorithm: ALGORITHM,
      subject: userId,
      jwtid: randomUUID(),
      issuer: ISSUER,
      audience: AUDIENCE,
      expiresIn: this.ttlSec,
    });

    return {
      token,
      expiresAt: new Date((issuedAtSec + this.ttlSec) * 1000),
      expiresInSec: this.ttlSec,
    };
  }

  verify(token: string): VerifiedAccessToken {
    let payload: unknown;
    try {
      payload = jwt.verify(token, this.secret, {
        algorithms: [ALGORITHM],
        issuer: ISSUER,
        audience: AUDIENCE,
        clockTolerance: CLOCK_TOLERANCE_SEC,
      });
    } catch {
      throw ApiError.tokenInvalid();
    }

    if (typeof payload !== 'object' || payload === null) {
      throw ApiError.tokenInvalid();
    }

    const { sub, typ, jti, exp } = payload as Record<string, unknown>;
    if (
      typ !== 'access' ||
      typeof sub !== 'string' ||
      !UUID_PATTERN.test(sub) ||
      typeof jti !== 'string' ||
      typeof exp !== 'number'
    ) {
      throw ApiError.tokenInvalid();
    }

    return { userId: sub.toLowerCase(), tokenId: jti, expiresAt: new Date(exp * 1000) };
  }
}

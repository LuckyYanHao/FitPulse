import { IsEmail, IsString, Length, MaxLength } from 'class-validator';
import { PASSWORD_MAX_LENGTH } from '../domain/password-policy';

/**
 * 注册入参。
 * 密码强度细则（字母+数字、弱口令、含邮箱账号名）在 AuthService 内二次校验，
 * 以便返回与字段路径一致的明细，而不是仅一条类校验文案。
 */
export class RegisterDto {
  @IsEmail({}, { message: 'email 必须是合法邮箱' })
  @MaxLength(254, { message: 'email 最多 254 个字符' })
  email!: string;

  @IsString({ message: 'password 必须是字符串' })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: `password 最多 ${PASSWORD_MAX_LENGTH} 位` })
  password!: string;
}

/** 登录入参：不在此处暴露强度规则，失败统一由服务层返回 401 统一文案 */
export class LoginDto {
  @IsEmail({}, { message: 'email 必须是合法邮箱' })
  @MaxLength(254, { message: 'email 最多 254 个字符' })
  email!: string;

  @IsString({ message: 'password 必须是字符串' })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: `password 最多 ${PASSWORD_MAX_LENGTH} 位` })
  password!: string;
}

/** 刷新 / 登出入参：不透明串，只限制长度避免超长请求体 */
export class RefreshDto {
  @IsString({ message: 'refreshToken 必须是字符串' })
  @Length(20, 512, { message: 'refreshToken 长度不合法' })
  refreshToken!: string;
}

export class LogoutDto {
  @IsString({ message: 'refreshToken 必须是字符串' })
  @Length(20, 512, { message: 'refreshToken 长度不合法' })
  refreshToken!: string;
}

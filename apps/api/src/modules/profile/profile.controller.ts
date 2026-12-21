import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { RequestWithId } from '../../common/http/request-context';
import { CurrentUserId, IdentityGuard } from '../../common/identity/identity.guard';
import { ProfileQueryDto } from './dto/common.dto';
import { CreateProfileDto } from './dto/create-profile.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import type { ProfileView } from './domain/profile.presenter';
import { presentProfile } from './domain/profile.presenter';
import type { ProfileErasureReceipt } from './profile.repository';
import { ProfileService } from './profile.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 健康画像 HTTP 入口（契约见 docs/tech/R-PROFILE-001-profile-api.openapi.yaml）。
 * 所有路由强制 owner 校验，并对响应设置 `Cache-Control: no-store`，避免健康数据被缓存。
 * `DELETE /profiles/me` 为 F-11 撤回与删除：硬删画像并级联计划/训练数据，幂等返回删除回执。
 */
@Controller('profiles')
@UseGuards(IdentityGuard)
export class ProfileController {
  constructor(private readonly profiles: ProfileService) {}

  @Post()
  async create(
    @CurrentUserId() userId: string,
    @Body() dto: CreateProfileDto,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProfileView> {
    const profile = await this.profiles.create(userId, dto, requestIdOf(request));
    res.status(201);
    res.setHeader('Location', `/api/v1/profiles/${profile.id}`);
    res.setHeader('Cache-Control', 'no-store');
    return presentProfile(profile, false);
  }

  @Get('me')
  async getMine(
    @CurrentUserId() userId: string,
    @Query() query: ProfileQueryDto,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProfileView> {
    const includeSensitive = query.includeSensitive === true;
    const profile = await this.profiles.getMine(userId, includeSensitive, requestIdOf(request));
    res.setHeader('Cache-Control', 'no-store');
    return presentProfile(profile, includeSensitive);
  }

  @Delete('me')
  async eraseMine(
    @CurrentUserId() userId: string,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProfileErasureReceipt> {
    const receipt = await this.profiles.erase(userId, requestIdOf(request));
    res.setHeader('Cache-Control', 'no-store');
    return receipt;
  }

  @Get(':profileId')
  async getById(
    @CurrentUserId() userId: string,
    @Param('profileId') profileId: string,
    @Query() query: ProfileQueryDto,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProfileView> {
    assertProfileId(profileId);
    const includeSensitive = query.includeSensitive === true;
    const profile = await this.profiles.getById(
      userId,
      profileId,
      includeSensitive,
      requestIdOf(request),
    );
    res.setHeader('Cache-Control', 'no-store');
    return presentProfile(profile, includeSensitive);
  }

  @Patch(':profileId')
  async update(
    @CurrentUserId() userId: string,
    @Param('profileId') profileId: string,
    @Body() dto: UpdateProfileDto,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProfileView> {
    assertProfileId(profileId);
    const profile = await this.profiles.update(userId, profileId, dto, requestIdOf(request));
    res.setHeader('Cache-Control', 'no-store');
    return presentProfile(profile, false);
  }
}

function assertProfileId(profileId: string): void {
  if (!UUID_PATTERN.test(profileId)) {
    throw ApiError.validation([{ field: 'profileId', message: 'profileId 必须是 UUID' }]);
  }
}

function requestIdOf(request: RequestWithId): string | null {
  return request.requestId ?? null;
}

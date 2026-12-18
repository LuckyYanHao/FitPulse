import { Controller, Get, Header, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { HealthService } from './health.service';
import type { LivenessReport, ReadinessReport } from './health.types';

@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** 存活探针（默认路径，供人工与脚本快速自检） */
  @Get()
  @Header('Cache-Control', 'no-store')
  liveness(): LivenessReport {
    return this.health.liveness();
  }

  @Get('live')
  @Header('Cache-Control', 'no-store')
  live(): LivenessReport {
    return this.health.liveness();
  }

  /** 就绪探针：依赖不可用时返回 503，body 仍给出各依赖明细 */
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready(@Res({ passthrough: true }) res: Response): Promise<ReadinessReport> {
    const report = await this.health.readiness();
    res.status(report.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }
}

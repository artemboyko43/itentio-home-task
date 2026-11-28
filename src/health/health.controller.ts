import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/auth/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import {
  KAFKA_READINESS,
  type KafkaReadiness,
} from '../treasury/kafka-readiness';

type ReadyChecks = { database: 'up' | 'down'; kafka?: 'up' | 'down' };

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(KAFKA_READINESS) private readonly kafka: KafkaReadiness,
  ) {}

  @Public()
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Readiness says whether the database and Kafka are up, so it needs a token.
  // Liveness says only that the process answers, so a probe can reach it.
  @Get('ready')
  async ready(
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ status: string; checks: ReadyChecks }> {
    const checks: ReadyChecks = { database: 'up' };
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      checks.database = 'down';
    }
    if (this.kafka.enabled) {
      checks.kafka = this.kafka.isReady() ? 'up' : 'down';
    }
    if (checks.database === 'down' || checks.kafka === 'down') {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
      return { status: 'unavailable', checks };
    }
    return { status: 'ok', checks };
  }
}

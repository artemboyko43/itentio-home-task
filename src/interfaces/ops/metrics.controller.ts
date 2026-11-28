import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  METRICS_EXPORTER,
  type MetricsExporter,
} from '../../application/ports/metrics';

// Prometheus sends the bearer token with each scrape.
@Controller('metrics')
export class MetricsController {
  constructor(
    @Inject(METRICS_EXPORTER) private readonly metrics: MetricsExporter,
  ) {}

  @Get()
  async scrape(
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    response.type(this.metrics.contentType);
    return this.metrics.render();
  }
}

import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AuthModule } from './common/auth/auth.module';
import { resolveRequestId } from './common/http/request-id';
import { HealthModule } from './health/health.module';
import { PingController } from './ping/ping.controller';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        redact: ['req.headers.authorization'],
        genReqId: (req, res) =>
          resolveRequestId(req.headers, res.setHeader.bind(res)),
        customProps: (req) => ({ requestId: req.id }),
      },
    }),
    PrismaModule,
    AuthModule,
    HealthModule,
  ],
  controllers: [PingController],
})
export class AppModule {}

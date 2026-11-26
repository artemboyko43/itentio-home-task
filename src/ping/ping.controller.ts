import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../common/auth/current-user.decorator';
import type { AuthUser } from '../common/auth/jwt.strategy';

@Controller('v1')
export class PingController {
  @Get('ping')
  ping(@CurrentUser() user: AuthUser): { sub: string } {
    return { sub: user.sub };
  }
}

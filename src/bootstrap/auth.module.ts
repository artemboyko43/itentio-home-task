import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../interfaces/http/auth/jwt-auth.guard';
import { JwtStrategy } from '../interfaces/http/auth/jwt.strategy';
import { ProblemDetailsFilter } from '../interfaces/http/errors/problem-details.filter';

// Every route needs a bearer token unless it is marked @Public(). Every error
// leaves as problem+json.
@Module({
  imports: [PassportModule],
  providers: [
    JwtStrategy,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
export class AuthModule {}

import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Body,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../common/auth/current-user.decorator';
import type { AuthUser } from '../common/auth/jwt.strategy';
import { parseMinor } from '../common/money/money';
import { CapacityAccountService } from '../capacity/capacity-account.service';
import { CreateProgramDto } from './dto/create-program.dto';
import {
  AvailabilityResponseDto,
  ProgramResponseDto,
} from './dto/program.response';
import {
  presentAvailability,
  presentProgram,
  type AvailabilityView,
  type ProgramView,
} from './programs.presenter';

type RequestWithId = { id?: unknown };

@ApiTags('programs')
@ApiBearerAuth()
@Controller('v1/programs')
export class ProgramsController {
  constructor(private readonly accounts: CapacityAccountService) {}

  @Post()
  @ApiCreatedResponse({ type: ProgramResponseDto })
  async create(
    @Body() body: CreateProgramDto,
    @CurrentUser() user: AuthUser,
    @Req() request: RequestWithId,
  ): Promise<ProgramView> {
    const program = await this.accounts.openProgram({
      name: body.name,
      currency: body.currency,
      creditLimitMinor: parseMinor(body.creditLimitMinor),
      actorSubject: user.sub,
      correlationId: correlationId(request),
    });
    return presentProgram(program);
  }

  @Get(':programId')
  @ApiOkResponse({ type: ProgramResponseDto })
  async get(
    @Param('programId', ParseUUIDPipe) programId: string,
  ): Promise<ProgramView> {
    return presentProgram(await this.accounts.getProgram(programId));
  }

  @Get(':programId/availability')
  @ApiOkResponse({ type: AvailabilityResponseDto })
  async availability(
    @Param('programId', ParseUUIDPipe) programId: string,
  ): Promise<AvailabilityView> {
    return presentAvailability(await this.accounts.getProgram(programId));
  }
}

function correlationId(request: RequestWithId): string {
  return typeof request.id === 'string' && request.id.length > 0
    ? request.id
    : randomUUID();
}

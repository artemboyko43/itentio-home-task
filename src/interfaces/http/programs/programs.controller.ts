import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Body,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { OpenProgram } from '../../../application/capacity/open-program';
import { ProgramQueries } from '../../../application/capacity/program-queries';
import { parseMinor } from '../../../domain/money/money';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/jwt.strategy';
import { correlationIdFrom } from '../request-id';
import { CreateProgramDto } from './dto/create-program.dto';
import {
  ListProgramsQueryDto,
  ProgramPageDto,
} from './dto/list-programs.query';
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
  constructor(
    private readonly openProgram: OpenProgram,
    private readonly queries: ProgramQueries,
  ) {}

  @Post()
  @ApiCreatedResponse({ type: ProgramResponseDto })
  async create(
    @Body() body: CreateProgramDto,
    @CurrentUser() user: AuthUser,
    @Req() request: RequestWithId,
  ): Promise<ProgramView> {
    const program = await this.openProgram.execute({
      name: body.name,
      currency: body.currency,
      creditLimitMinor: parseMinor(body.creditLimitMinor),
      actorSubject: user.sub,
      correlationId: correlationIdFrom(request),
    });
    return presentProgram(program);
  }

  @Get()
  @ApiOkResponse({ type: ProgramPageDto })
  async list(
    @Query() query: ListProgramsQueryDto,
  ): Promise<{ data: ProgramView[]; nextCursor: string | null }> {
    const page = await this.queries.programs({
      limit: query.limit ?? 50,
      cursor: query.cursor,
    });
    return {
      data: page.programs.map(presentProgram),
      nextCursor: page.nextCursor,
    };
  }

  @Get(':programId')
  @ApiOkResponse({ type: ProgramResponseDto })
  async get(
    @Param('programId', ParseUUIDPipe) programId: string,
  ): Promise<ProgramView> {
    return presentProgram(await this.queries.program(programId));
  }

  @Get(':programId/availability')
  @ApiOkResponse({ type: AvailabilityResponseDto })
  async availability(
    @Param('programId', ParseUUIDPipe) programId: string,
  ): Promise<AvailabilityView> {
    return presentAvailability(await this.queries.program(programId));
  }
}

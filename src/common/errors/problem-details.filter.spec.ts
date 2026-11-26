import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
import { DomainException } from './domain.exception';
import { INTERNAL_DETAIL } from './problem-details';
import { ProblemDetailsFilter } from './problem-details.filter';

describe('ProblemDetailsFilter', () => {
  const filter = new ProblemDetailsFilter();

  function capture(exception: unknown) {
    const json = jest.fn<void, [Record<string, unknown>]>();
    const response = {
      status: jest.fn().mockReturnThis(),
      type: jest.fn().mockReturnThis(),
      json,
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/v1/programs/123/reservations?x=1',
          id: 'req-1',
          headers: {},
        }),
        getResponse: () => response,
      }),
    } as ArgumentsHost;

    filter.catch(exception, host);
    return {
      response,
      body: json.mock.calls[0]?.[0],
    };
  }

  it('renders a domain exception as problem+json', () => {
    const { response, body } = capture(
      new DomainException(
        409,
        'INSUFFICIENT_CAPACITY',
        'Insufficient capacity',
        'Limit exceeded.',
      ),
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.type).toHaveBeenCalledWith('application/problem+json');
    expect(body).toEqual({
      type: 'https://capacity-service.local/problems/insufficient-capacity',
      title: 'Insufficient capacity',
      status: 409,
      code: 'INSUFFICIENT_CAPACITY',
      detail: 'Limit exceeded.',
      instance: '/v1/programs/123/reservations',
      requestId: 'req-1',
    });
  });

  it('renders validation failures with their messages', () => {
    const { body } = capture(
      new BadRequestException(['creditLimitMinor must be a string']),
    );

    expect(body).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      detail: 'creditLimitMinor must be a string',
    });
  });

  it('hides unexpected error messages', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const { response, body } = capture(new Error('database password leaked'));

    expect(response.status).toHaveBeenCalledWith(500);
    expect(body).toMatchObject({
      status: 500,
      code: 'INTERNAL',
      detail: INTERNAL_DETAIL,
    });
    expect(JSON.stringify(body)).not.toContain('database password leaked');
  });
});

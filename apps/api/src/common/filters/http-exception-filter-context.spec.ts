import { ArgumentsHost, BadRequestException } from '@nestjs/common';
import { ErrorCode } from '@ruidong/shared';
import { HttpExceptionFilter } from './http-exception.filter';

it('preserves the original HTTP error when an adapter does not expose a request', async () => {
  const reply = {
    code: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
  };
  reply.code.mockReturnValue(reply);
  const host = {
    switchToHttp: () => ({ getResponse: () => reply }),
  } as unknown as ArgumentsHost;

  await new HttpExceptionFilter().catch(new BadRequestException('invalid input'), host);

  expect(reply.code).toHaveBeenCalledWith(400);
  expect(reply.send).toHaveBeenCalledWith({
    code: ErrorCode.VALIDATION_ERROR,
    message: 'invalid input',
    data: null,
  });
});

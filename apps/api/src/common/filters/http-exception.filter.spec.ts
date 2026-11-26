import { ArgumentsHost } from '@nestjs/common';
import { ErrorCode } from '@ruidong/shared';
import { HttpExceptionFilter } from './http-exception.filter';

function host() {
  const reply = {
    code: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
  };
  reply.code.mockReturnValue(reply);
  return {
    reply,
    value: {
      switchToHttp: () => ({ getResponse: () => reply }),
    } as unknown as ArgumentsHost,
  };
}

describe('HttpExceptionFilter', () => {
  it('preserves Fastify rate-limit plain objects as HTTP 429', () => {
    const response = host();
    new HttpExceptionFilter().catch({
      statusCode: 429,
      code: 429,
      message: '请求过于频繁，请 1 minute 后再试',
      retryAfter: '1 minute',
    }, response.value);

    expect(response.reply.header).toHaveBeenCalledWith('Retry-After', '1 minute');
    expect(response.reply.code).toHaveBeenCalledWith(429);
    expect(response.reply.send).toHaveBeenCalledWith({
      statusCode: 429,
      code: ErrorCode.RATE_LIMIT_EXCEEDED,
      message: '请求过于频繁，请 1 minute 后再试',
      data: null,
      retryAfter: '1 minute',
    });
  });
});

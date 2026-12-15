import {
  HttpExceptionFilter,
  GlobalExceptionFilter,
} from './http-exception.filter';
import { ArgumentsHost, HttpException, HttpStatus } from '@nestjs/common';

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;

  beforeEach(() => {
    filter = new HttpExceptionFilter();
  });

  it('should be defined', () => {
    expect(filter).toBeDefined();
    expect(new GlobalExceptionFilter()).toBeDefined();
  });

  it('should format HttpException into standard error response', () => {
    const statusFn = jest.fn().mockReturnThis();
    const jsonFn = jest.fn();

    const mockResponse = {
      status: statusFn,
      json: jsonFn,
    };

    const mockRequest = {
      method: 'GET',
      url: '/api/v1/products',
    };

    const mockHost: ArgumentsHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => mockRequest,
      }),
    } as unknown as ArgumentsHost;

    const exception = new HttpException(
      'Resource not found',
      HttpStatus.NOT_FOUND,
    );

    filter.catch(exception, mockHost);

    expect(statusFn).toHaveBeenCalledWith(404);
    expect(jsonFn).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: 'Resource not found',
        statusCode: 404,
        path: '/api/v1/products',
      }),
    );
  });

  it('should include optional structured error code when present', () => {
    const statusFn = jest.fn().mockReturnThis();
    const jsonFn = jest.fn();

    const mockHost: ArgumentsHost = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusFn, json: jsonFn }),
        getRequest: () => ({ method: 'POST', url: '/api/v1/auth/login-or-register' }),
      }),
    } as unknown as ArgumentsHost;

    const exception = new HttpException(
      { message: 'Invalid phone number or password', code: 'INVALID_CREDENTIALS' },
      HttpStatus.UNAUTHORIZED,
    );

    filter.catch(exception, mockHost);

    expect(statusFn).toHaveBeenCalledWith(401);
    expect(jsonFn).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        code: 'INVALID_CREDENTIALS',
        error: 'Invalid phone number or password',
        statusCode: 401,
      }),
    );
  });
});

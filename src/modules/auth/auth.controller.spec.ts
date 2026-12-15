import { Test, TestingModule } from '@nestjs/testing';
import { HttpStatus, ValidationPipe } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginOrRegisterDto } from './dto/login-or-register.dto';

describe('AuthController', () => {
  let controller: AuthController;
  let authServiceMock: any;

  beforeEach(async () => {
    authServiceMock = {
      loginOrRegister: jest.fn(),
      register: jest.fn(),
      login: jest.fn(),
      sendOtp: jest.fn(),
      verifyOtp: jest.fn(),
      submitKyc: jest.fn(),
      refresh: jest.fn(),
      logout: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: authServiceMock }],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('sets HTTP status from AuthService and returns payload on loginOrRegister', async () => {
    const mockRes = { status: jest.fn() } as any;
    const expectedBody = {
      success: true,
      data: {
        status: 'REGISTRATION_REQUIRED',
        requiresRegistration: true,
        phone: '01712345678',
        message: 'Account not found. Please complete registration.',
      },
    };
    authServiceMock.loginOrRegister.mockResolvedValueOnce({
      statusCode: HttpStatus.OK,
      body: expectedBody,
    });

    const res = await controller.loginOrRegister(
      { phone: '01712345678', password: 'password123' },
      mockRes,
    );

    expect(mockRes.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(res).toEqual(expectedBody);
  });

  describe('LoginOrRegisterDto ValidationPipe', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });

    const metadata = {
      type: 'body' as const,
      metatype: LoginOrRegisterDto,
    };

    it('accepts phone + password for initial check', async () => {
      const dto = await pipe.transform(
        { phone: ' 01712345678 ', password: 'password123' },
        metadata,
      );
      expect(dto.phone).toBe('01712345678');
      expect(dto.name).toBeUndefined();
      expect(dto.role).toBeUndefined();
    });

    it('accepts phone + password + name + FARMER/BUYER role', async () => {
      const dto = await pipe.transform(
        {
          phone: '01712345678',
          password: 'password123',
          name: 'Rafiq Ahmed',
          role: 'FARMER',
        },
        metadata,
      );
      expect(dto.role).toBe('FARMER');
      expect(dto.name).toBe('Rafiq Ahmed');
    });

    it('rejects ADMIN role and invalid role values', async () => {
      await expect(
        pipe.transform(
          {
            phone: '01712345678',
            password: 'password123',
            name: 'Admin User',
            role: 'ADMIN',
          },
          metadata,
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          {
            phone: '01712345678',
            password: 'password123',
            name: 'Unknown Role',
            role: 'SUPPLIER',
          },
          metadata,
        ),
      ).rejects.toThrow();
    });

    it('rejects unknown whitelisted fields and short passwords', async () => {
      await expect(
        pipe.transform(
          {
            phone: '01712345678',
            password: '123',
          },
          metadata,
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          {
            phone: '01712345678',
            password: 'password123',
            extraField: 'hack',
          },
          metadata,
        ),
      ).rejects.toThrow();
    });

    it('rejects partial registration fields (name without role or role without name)', async () => {
      await expect(
        pipe.transform(
          {
            phone: '01712345678',
            password: 'password123',
            name: 'Only Name',
          },
          metadata,
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          {
            phone: '01712345678',
            password: 'password123',
            role: 'BUYER',
          },
          metadata,
        ),
      ).rejects.toThrow();
    });
  });
});

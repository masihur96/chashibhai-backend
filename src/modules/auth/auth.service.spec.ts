import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { SupabaseService } from '../supabase/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RegistrationRole } from './dto/login-or-register.dto';

describe('AuthService', () => {
  let service: AuthService;
  let supabaseMock: any;
  let adminClientMock: any;
  let jwtServiceMock: any;
  let prismaMock: any;

  let profilesTableMock: any;
  let usersTableMock: any;

  beforeEach(async () => {
    profilesTableMock = {
      select: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
    };

    usersTableMock = {
      upsert: jest.fn().mockResolvedValue({ error: null }),
    };

    adminClientMock = {
      auth: {
        signInWithPassword: jest
          .fn()
          .mockResolvedValue({ data: { user: null }, error: { message: 'Invalid' } }),
        admin: {
          createUser: jest.fn(),
          deleteUser: jest.fn().mockResolvedValue({ error: null }),
        },
      },
      from: jest.fn((table: string) => {
        if (table === 'profiles') return profilesTableMock;
        if (table === 'users') return usersTableMock;
        return profilesTableMock;
      }),
    };

    supabaseMock = {
      getAdminClient: jest.fn(() => adminClientMock),
      getUserClient: jest.fn(() => adminClientMock),
      uploadFileWithCustomId: jest.fn(),
    };

    jwtServiceMock = {
      sign: jest
        .fn()
        .mockImplementation((_payload: any, opts?: { expiresIn?: string }) =>
          opts?.expiresIn === '7d' ? 'mock_refresh_token' : 'mock_access_token',
        ),
      verify: jest.fn(),
    };

    prismaMock = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: SupabaseService, useValue: supabaseMock },
        { provide: JwtService, useValue: jwtServiceMock },
        { provide: PrismaService, useValue: prismaMock },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  describe('loginOrRegister', () => {
    it('Case A1: existing phone + valid password returns 200 LOGIN_SUCCESS with tokens and user', async () => {
      prismaMock.$queryRaw.mockResolvedValueOnce([
        {
          id: 'user-uuid-1',
          phone: '8801712345678',
          email: '',
          is_valid: true,
        },
      ]);

      profilesTableMock.single.mockResolvedValueOnce({
        data: {
          id: 'user-uuid-1',
          name: 'Rafiq Ahmed',
          phone: '+8801712345678',
          role: 'farmer',
          is_verified: true,
          is_banned: false,
          nid_verified: false,
          wallet_balance: 500,
          avatar_url: null,
        },
        error: null,
      });

      const result = await service.loginOrRegister({
        phone: '01712345678',
        password: 'password123',
      });

      expect(result.statusCode).toBe(HttpStatus.OK);
      expect(result.body).toEqual({
        success: true,
        data: {
          status: 'LOGIN_SUCCESS',
          requiresRegistration: false,
          accessToken: 'mock_access_token',
          refreshToken: 'mock_refresh_token',
          user: {
            id: 'user-uuid-1',
            name: 'Rafiq Ahmed',
            phone: '+8801712345678',
            role: 'farmer',
            isVerified: true,
            nidVerified: false,
            walletBalance: 500,
            avatarUrl: null,
            createdAt: null,
            updatedAt: null,
            nidNumber: null,
            nidFrontUrl: null,
            nidBackUrl: null,
            isBanned: false,
            rating: 0,
            ratingCount: 0,
            district: null,
            fcmToken: null,
            deletedAt: null,
            latitude: null,
            longitude: null,
            address: null,
          },
        },
      });
      expect(adminClientMock.auth.admin.createUser).not.toHaveBeenCalled();
    });

    it('Case A2: existing phone + incorrect password throws UnauthorizedException INVALID_CREDENTIALS (never redirects to registration)', async () => {
      prismaMock.$queryRaw.mockResolvedValueOnce([
        {
          id: 'user-uuid-1',
          phone: '8801712345678',
          email: '',
          is_valid: false,
        },
      ]);

      await expect(
        service.loginOrRegister({
          phone: '01712345678',
          password: 'wrongpassword',
        }),
      ).rejects.toThrow(UnauthorizedException);

      try {
        prismaMock.$queryRaw.mockResolvedValueOnce([
          {
            id: 'user-uuid-1',
            phone: '8801712345678',
            email: '',
            is_valid: false,
          },
        ]);
        await service.loginOrRegister({
          phone: '01712345678',
          password: 'wrongpassword',
        });
      } catch (err: any) {
        expect(err.getResponse()).toMatchObject({
          code: 'INVALID_CREDENTIALS',
        });
      }
      expect(adminClientMock.auth.admin.createUser).not.toHaveBeenCalled();
    });

    it('Case A3: existing banned user is rejected with UnauthorizedException', async () => {
      prismaMock.$queryRaw.mockResolvedValueOnce([
        {
          id: 'user-banned-1',
          phone: '8801712345678',
          email: '',
          is_valid: true,
        },
      ]);

      profilesTableMock.single.mockResolvedValueOnce({
        data: {
          id: 'user-banned-1',
          name: 'Banned User',
          phone: '+8801712345678',
          role: 'buyer',
          is_verified: false,
          is_banned: true,
          nid_verified: false,
          wallet_balance: 0,
          avatar_url: null,
        },
        error: null,
      });

      await expect(
        service.loginOrRegister({
          phone: '01712345678',
          password: 'password123',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('Case B1: new phone with only phone & password returns 200 REGISTRATION_REQUIRED without creating account', async () => {
      const result = await service.loginOrRegister({
        phone: '01812345678',
        password: 'password123',
      });

      expect(result.statusCode).toBe(HttpStatus.OK);
      expect(result.body).toEqual({
        success: true,
        data: {
          status: 'REGISTRATION_REQUIRED',
          requiresRegistration: true,
          phone: '01812345678',
          message: 'Account not found. Please complete registration.',
        },
      });
      expect(adminClientMock.auth.admin.createUser).not.toHaveBeenCalled();
      expect(profilesTableMock.insert).not.toHaveBeenCalled();
    });

    it('Case B2: new phone + name + role creates account, stores hashed password via Supabase, and returns 201 REGISTRATION_SUCCESS with tokens', async () => {
      adminClientMock.auth.admin.createUser.mockResolvedValueOnce({
        data: {
          user: {
            id: 'new-user-uuid',
            phone: '+8801812345678',
            email: '',
          },
        },
        error: null,
      });

      const result = await service.loginOrRegister({
        phone: '01812345678',
        password: 'password123',
        name: 'Karim Uddin',
        role: RegistrationRole.FARMER,
      });

      expect(adminClientMock.auth.admin.createUser).toHaveBeenCalledWith({
        phone: '+8801812345678',
        password: 'password123',
        phone_confirm: false,
        user_metadata: { name: 'Karim Uddin', role: 'FARMER' },
      });
      expect(profilesTableMock.insert).toHaveBeenCalledWith({
        id: 'new-user-uuid',
        name: 'Karim Uddin',
        phone: '+8801812345678',
        role: 'farmer',
      });
      expect(usersTableMock.upsert).toHaveBeenCalled();

      expect(result.statusCode).toBe(HttpStatus.CREATED);
      expect(result.body).toEqual({
        success: true,
        data: {
          status: 'REGISTRATION_SUCCESS',
          requiresRegistration: false,
          accessToken: 'mock_access_token',
          refreshToken: 'mock_refresh_token',
          user: {
            id: 'new-user-uuid',
            name: 'Karim Uddin',
            phone: '+8801812345678',
            role: 'farmer',
            isVerified: false,
            nidVerified: false,
            walletBalance: 0,
            avatarUrl: null,
            createdAt: null,
            updatedAt: null,
            nidNumber: null,
            nidFrontUrl: null,
            nidBackUrl: null,
            isBanned: false,
            rating: 0,
            ratingCount: 0,
            district: null,
            fcmToken: null,
            deletedAt: null,
            latitude: null,
            longitude: null,
            address: null,
          },
        },
      });
    });

    it('Case C1: duplicate registration attempt for existing phone throws ConflictException PHONE_ALREADY_EXISTS', async () => {
      prismaMock.$queryRaw.mockResolvedValueOnce([
        {
          id: 'existing-uuid',
          phone: '8801712345678',
          email: '',
          is_valid: true,
        },
      ]);

      await expect(
        service.loginOrRegister({
          phone: '01712345678',
          password: 'password123',
          name: 'Duplicate User',
          role: RegistrationRole.BUYER,
        }),
      ).rejects.toThrow(ConflictException);
      expect(adminClientMock.auth.admin.createUser).not.toHaveBeenCalled();
    });

    it('Case C2: concurrent registration requests for the same phone only create one account and reject the duplicate with ConflictException', async () => {
      let createdUserExists = false;

      prismaMock.$queryRaw.mockImplementation(async () => {
        if (createdUserExists) {
          return [
            {
              id: 'concurrent-uuid',
              phone: '8801912345678',
              email: '',
              is_valid: true,
            },
          ];
        }
        return [];
      });

      adminClientMock.auth.admin.createUser.mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 15));
        createdUserExists = true;
        return {
          data: {
            user: {
              id: 'concurrent-uuid',
              phone: '+8801912345678',
              email: '',
            },
          },
          error: null,
        };
      });

      const results = await Promise.allSettled([
        service.loginOrRegister({
          phone: '01912345678',
          password: 'password123',
          name: 'User One',
          role: RegistrationRole.BUYER,
        }),
        service.loginOrRegister({
          phone: '01912345678',
          password: 'password123',
          name: 'User Two',
          role: RegistrationRole.BUYER,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
      expect(adminClientMock.auth.admin.createUser).toHaveBeenCalledTimes(1);
    });

    it('Case D1: partial registration payload (name without role) throws BadRequestException', async () => {
      await expect(
        service.loginOrRegister({
          phone: '01812345678',
          password: 'password123',
          name: 'Only Name',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('Case D2: invalid role throws BadRequestException', async () => {
      await expect(
        service.loginOrRegister({
          phone: '01812345678',
          password: 'password123',
          name: 'Admin Wannabe',
          role: 'ADMIN' as any,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('Case D3: rollback auth user if profile insert fails during registration', async () => {
      adminClientMock.auth.admin.createUser.mockResolvedValueOnce({
        data: {
          user: { id: 'rollback-uuid', phone: '+8801812345678', email: '' },
        },
        error: null,
      });
      profilesTableMock.insert.mockResolvedValueOnce({
        error: { code: '23505', message: 'duplicate key value' },
      });

      await expect(
        service.loginOrRegister({
          phone: '01812345678',
          password: 'password123',
          name: 'Test User',
          role: RegistrationRole.FARMER,
        }),
      ).rejects.toThrow(ConflictException);

      expect(adminClientMock.auth.admin.deleteUser).toHaveBeenCalledWith(
        'rollback-uuid',
      );
    });
  });

  describe('legacy login & register compatibility', () => {
    it('login returns accessToken, refreshToken, and user for valid credentials', async () => {
      prismaMock.$queryRaw.mockResolvedValueOnce([
        {
          id: 'legacy-user-1',
          phone: '8801712345678',
          email: '',
          is_valid: true,
        },
      ]);
      profilesTableMock.single.mockResolvedValueOnce({
        data: {
          id: 'legacy-user-1',
          name: 'Legacy User',
          phone: '+8801712345678',
          role: 'buyer',
          is_verified: false,
          is_banned: false,
          nid_verified: false,
          wallet_balance: 0,
          avatar_url: null,
        },
        error: null,
      });

      const res = await service.login({
        phone: '+8801712345678',
        password: 'password123',
      });

      expect(res.success).toBe(true);
      expect(res.data.accessToken).toBe('mock_access_token');
      expect(res.data.user.role).toBe('buyer');
    });

    it('register throws BadRequestException when phone already exists', async () => {
      prismaMock.$queryRaw.mockResolvedValueOnce([
        {
          id: 'existing-1',
          phone: '8801712345678',
          email: '',
          is_valid: true,
        },
      ]);

      await expect(
        service.register({
          name: 'Existing',
          phone: '01712345678',
          password: 'password123',
          role: 'BUYER' as any,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('submitKyc', () => {
    const mockFront = {
      originalname: 'front.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('front'),
    } as Express.Multer.File;

    const mockBack = {
      originalname: 'back.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('back'),
    } as Express.Multer.File;

    it('uploads both NID images via SupabaseService and updates profile', async () => {
      supabaseMock.uploadFileWithCustomId
        .mockResolvedValueOnce('https://cdn.example.com/front.jpg')
        .mockResolvedValueOnce('https://cdn.example.com/back.jpg');

      profilesTableMock.update = jest.fn().mockReturnValue({
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      const res = await service.submitKyc(
        'user-123',
        { nidNumber: '1234567890123' },
        mockFront,
        mockBack,
      );

      expect(supabaseMock.uploadFileWithCustomId).toHaveBeenNthCalledWith(
        1,
        'nid-front',
        mockFront,
        'kyc-docs',
        'user-123',
      );
      expect(supabaseMock.uploadFileWithCustomId).toHaveBeenNthCalledWith(
        2,
        'nid-back',
        mockBack,
        'kyc-docs',
        'user-123',
      );
      expect(profilesTableMock.update).toHaveBeenCalledWith({
        nid_number: '1234567890123',
        nid_front_url: 'https://cdn.example.com/front.jpg',
        nid_back_url: 'https://cdn.example.com/back.jpg',
        nid_verified: false,
      });
      expect(res).toEqual({
        success: true,
        message: 'KYC documents submitted. Verification in progress.',
      });
    });

    it('throws InternalServerErrorException when front image upload fails', async () => {
      supabaseMock.uploadFileWithCustomId.mockRejectedValueOnce(
        new InternalServerErrorException('Failed to upload file'),
      );

      await expect(
        service.submitKyc(
          'user-123',
          { nidNumber: '1234567890123' },
          mockFront,
          mockBack,
        ),
      ).rejects.toThrow('Failed to upload NID front image');
    });

    it('throws InternalServerErrorException when back image upload fails', async () => {
      supabaseMock.uploadFileWithCustomId
        .mockResolvedValueOnce('https://cdn.example.com/front.jpg')
        .mockRejectedValueOnce(
          new InternalServerErrorException('Failed to upload file'),
        );

      await expect(
        service.submitKyc(
          'user-123',
          { nidNumber: '1234567890123' },
          mockFront,
          mockBack,
        ),
      ).rejects.toThrow('Failed to upload NID back image');
    });
  });
});

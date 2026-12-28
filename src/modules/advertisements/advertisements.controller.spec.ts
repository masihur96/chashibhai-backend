import { Test, TestingModule } from '@nestjs/testing';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AdvertisementsController } from './advertisements.controller';
import { AdvertisementsService } from './advertisements.service';
import { AdvertisementType } from './dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';

describe('AdvertisementsController', () => {
  let controller: AdvertisementsController;
  let service: Partial<Record<keyof AdvertisementsService, jest.Mock>>;

  const mockAdminUser = {
    sub: '11111111-1111-1111-1111-111111111111',
    role: Role.ADMIN,
  };

  const mockAd = {
    id: '22222222-2222-2222-2222-222222222222',
    title: 'Fresh Boro Rice Offer',
    bannerUrl:
      'https://xyz.supabase.co/storage/v1/object/public/advertisement-banners/banners/ad.jpg',
    banner_url:
      'https://xyz.supabase.co/storage/v1/object/public/advertisement-banners/banners/ad.jpg',
    type: AdvertisementType.PRODUCT,
    productId: '33333333-3333-3333-3333-333333333333',
    product_id: '33333333-3333-3333-3333-333333333333',
    demandId: null,
    demand_id: null,
    targetId: '33333333-3333-3333-3333-333333333333',
    isActive: true,
    is_active: true,
    displayOrder: 0,
    display_order: 0,
    startDate: null,
    endDate: null,
    createdBy: mockAdminUser.sub,
    createdAt: '2026-12-28T10:00:00Z',
    updatedAt: '2026-12-28T10:00:00Z',
  };

  beforeEach(async () => {
    service = {
      create: jest.fn(),
      findAllActive: jest.fn(),
      findAllAdmin: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      uploadBanner: jest.fn(),
      remove: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdvertisementsController],
      providers: [
        {
          provide: AdvertisementsService,
          useValue: service,
        },
      ],
    }).compile();

    controller = module.get<AdvertisementsController>(AdvertisementsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('Auth and Role guards', () => {
    const getHandler = (methodName: keyof AdvertisementsController) =>
      Object.getOwnPropertyDescriptor(
        AdvertisementsController.prototype,
        methodName,
      )?.value as object;

    it('should leave public GET routes unguarded', () => {
      expect(
        Reflect.getMetadata(GUARDS_METADATA, AdvertisementsController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(GUARDS_METADATA, getHandler('findAll')),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(GUARDS_METADATA, getHandler('findOne')),
      ).toBeUndefined();
    });

    it('should protect admin routes with JwtAuthGuard, RolesGuard, and Role.ADMIN', () => {
      const adminMethods: Array<keyof AdvertisementsController> = [
        'create',
        'findAllAdmin',
        'update',
        'uploadBanner',
        'remove',
      ];

      for (const methodName of adminMethods) {
        const handler = getHandler(methodName);
        expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
          JwtAuthGuard,
          RolesGuard,
        ]);
        expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([Role.ADMIN]);
      }
    });
  });

  describe('POST /', () => {
    it('should create an advertisement using the "banner" multipart field', async () => {
      const mockFile = {
        originalname: 'banner.png',
        mimetype: 'image/png',
        buffer: Buffer.from('img'),
      } as Express.Multer.File;
      const dto = {
        title: 'Fresh Boro Rice Offer',
        type: AdvertisementType.PRODUCT,
        productId: '33333333-3333-3333-3333-333333333333',
      };
      service.create!.mockResolvedValue(mockAd);

      const result = await controller.create(mockAdminUser, dto, {
        banner: [mockFile],
      });

      expect(service.create).toHaveBeenCalledWith(
        mockAdminUser.sub,
        dto,
        mockFile,
      );
      expect(result).toEqual({ success: true, data: mockAd });
    });

    it('should accept the "file" multipart field as fallback', async () => {
      const mockFile = {
        originalname: 'banner.jpg',
        mimetype: 'image/jpeg',
        buffer: Buffer.from('img'),
      } as Express.Multer.File;
      const dto = {
        type: AdvertisementType.DEMAND,
        demandId: '44444444-4444-4444-4444-444444444444',
      };
      service.create!.mockResolvedValue(mockAd);

      await controller.create(mockAdminUser, dto, { file: [mockFile] });

      expect(service.create).toHaveBeenCalledWith(
        mockAdminUser.sub,
        dto,
        mockFile,
      );
    });

    it('should throw UnauthorizedException when user ID is missing', async () => {
      await expect(
        controller.create({}, { type: AdvertisementType.PRODUCT }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('GET /', () => {
    it('should return paginated active advertisements', async () => {
      const paginated = {
        data: [mockAd],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      };
      service.findAllActive!.mockResolvedValue(paginated);

      const res = await controller.findAll({
        type: AdvertisementType.PRODUCT,
        page: 1,
        limit: 20,
      });

      expect(service.findAllActive).toHaveBeenCalledWith({
        type: AdvertisementType.PRODUCT,
        page: 1,
        limit: 20,
      });
      expect(res).toEqual({ success: true, ...paginated });
    });
  });

  describe('GET /admin', () => {
    it('should return all advertisements for admin', async () => {
      const paginated = {
        data: [mockAd],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      };
      service.findAllAdmin!.mockResolvedValue(paginated);

      const res = await controller.findAllAdmin({ isActive: false });

      expect(service.findAllAdmin).toHaveBeenCalledWith({ isActive: false });
      expect(res).toEqual({ success: true, ...paginated });
    });
  });

  describe('GET /:id', () => {
    it('should return a single advertisement', async () => {
      service.findOne!.mockResolvedValue(mockAd);

      const res = await controller.findOne(mockAd.id);

      expect(service.findOne).toHaveBeenCalledWith(mockAd.id);
      expect(res).toEqual({ success: true, data: mockAd });
    });
  });

  describe('PATCH /:id', () => {
    it('should update advertisement and pass optional file', async () => {
      const dto = { isActive: false, displayOrder: 2 };
      service.update!.mockResolvedValue({ ...mockAd, isActive: false });

      const res = await controller.update(mockAd.id, dto);

      expect(service.update).toHaveBeenCalledWith(mockAd.id, dto, undefined);
      expect(res).toEqual({
        success: true,
        data: { ...mockAd, isActive: false },
      });
    });
  });

  describe('POST /:id/banner', () => {
    it('should upload a replacement banner file', async () => {
      const mockFile = {
        originalname: 'new-banner.webp',
        mimetype: 'image/webp',
        buffer: Buffer.from('img'),
      } as Express.Multer.File;
      service.uploadBanner!.mockResolvedValue(mockAd);

      const res = await controller.uploadBanner(mockAd.id, {
        banner: [mockFile],
      });

      expect(service.uploadBanner).toHaveBeenCalledWith(mockAd.id, mockFile);
      expect(res).toEqual({
        success: true,
        message: 'Advertisement banner uploaded successfully',
        data: mockAd,
      });
    });

    it('should throw BadRequestException if no banner file is provided', async () => {
      await expect(controller.uploadBanner(mockAd.id, {})).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('DELETE /:id', () => {
    it('should delete an advertisement', async () => {
      service.remove!.mockResolvedValue({
        success: true,
        message: 'Advertisement deleted successfully',
      });

      const res = await controller.remove(mockAd.id);

      expect(service.remove).toHaveBeenCalledWith(mockAd.id);
      expect(res).toEqual({
        success: true,
        message: 'Advertisement deleted successfully',
      });
    });
  });
});

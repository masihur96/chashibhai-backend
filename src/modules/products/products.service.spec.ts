import { Test, TestingModule } from '@nestjs/testing';
import { ProductsService } from './products.service';
import { SupabaseService } from '../supabase/supabase.service';
import {
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { TradeType, ProductGrade, CreateProductDto } from './dto/create-product.dto';
import { globalValidationPipe } from '../../common/pipes/validation.pipe';

describe('ProductsService', () => {
  let service: ProductsService;
  let supabaseMock: any;

  beforeEach(async () => {
    supabaseMock = {
      getAdminClient: jest.fn(),
      uploadProductImage: jest.fn(),
      deleteProductImage: jest.fn(),
      uploadFiles: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductsService,
        {
          provide: SupabaseService,
          useValue: supabaseMock,
        },
      ],
    }).compile();

    service = module.get<ProductsService>(ProductsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should successfully create a product listing', async () => {
      const mockProduct = {
        id: 'prod-123',
        farmer_id: 'farmer-uuid',
        product_name: 'Boro Rice',
        quantity: 500,
        unit: 'KG',
        minimum_price: 45.0,
        trade_type: 'both',
        category: 'rice',
        status: 'active',
        start_time: '2026-11-20T08:00:00.000Z',
        end_time: '2026-11-25T20:00:00.000Z',
        image_url: null,
        created_at: '2026-11-18T10:00:00.000Z',
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          insert: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: mockProduct, error: null }),
        }),
      });

      const result = await service.create('farmer-uuid', {
        productName: 'Boro Rice',
        quantity: 500,
        unit: 'KG',
        minimumPrice: 45.0,
        tradeType: TradeType.BOTH,
        category: 'rice',
        startTime: '2026-11-20T08:00:00Z',
        endTime: '2026-11-25T20:00:00Z',
      });

      expect(result).toBeDefined();
      expect(result.id).toBe('prod-123');
      expect(result.farmerId).toBe('farmer-uuid');
      expect(result.productName).toBe('Boro Rice');
      expect(result.quantity).toBe(500);
      expect(result.minimumPrice).toBe(45.0);
      expect(result.tradeType).toBe('both');
      expect(result.grade).toBeNull();
      expect(result.gradeDescription).toBeNull();
    });

    it('should persist grade and gradeDescription when creating a product', async () => {
      const mockProduct = {
        id: 'prod-grade-1',
        farmer_id: 'farmer-uuid',
        product_name: 'Boro Rice',
        quantity: 500,
        unit: 'KG',
        minimum_price: 45.0,
        trade_type: 'both',
        category: 'rice',
        grade: 'A',
        grade_description: 'Premium grain, <12% moisture',
        status: 'active',
        start_time: '2026-11-20T08:00:00.000Z',
        end_time: '2026-11-25T20:00:00.000Z',
        image_url: null,
        created_at: '2026-11-18T10:00:00.000Z',
      };

      const insertMock = jest.fn().mockReturnThis();
      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          insert: insertMock,
          select: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: mockProduct, error: null }),
        }),
      });

      const result = await service.create('farmer-uuid', {
        productName: 'Boro Rice',
        quantity: 500,
        unit: 'KG',
        minimumPrice: 45.0,
        tradeType: TradeType.BOTH,
        category: 'rice',
        grade: ProductGrade.A,
        gradeDescription: '  Premium grain, <12% moisture  ',
        startTime: '2026-11-20T08:00:00Z',
        endTime: '2026-11-25T20:00:00Z',
      });

      expect(insertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          grade: 'A',
          grade_description: 'Premium grain, <12% moisture',
        }),
      );
      expect(result.grade).toBe('A');
      expect(result.gradeDescription).toBe('Premium grain, <12% moisture');
      expect(result.grade_description).toBe('Premium grain, <12% moisture');
    });

    it('should validate grade values A, B, C and reject invalid grades in CreateProductDto', async () => {
      const validDto = await globalValidationPipe.transform(
        {
          productName: 'Boro Rice',
          quantity: 500,
          minimumPrice: 45,
          tradeType: 'both',
          category: 'rice',
          grade: 'b',
          grade_description: 'Standard quality',
          startTime: '2026-11-20T08:00:00Z',
          endTime: '2026-11-25T20:00:00Z',
        },
        { type: 'body', metatype: CreateProductDto },
      );
      expect(validDto.grade).toBe('B');

      await expect(
        globalValidationPipe.transform(
          {
            productName: 'Boro Rice',
            quantity: 500,
            minimumPrice: 45,
            tradeType: 'both',
            category: 'rice',
            grade: 'D',
            startTime: '2026-11-20T08:00:00Z',
            endTime: '2026-11-25T20:00:00Z',
          },
          { type: 'body', metatype: CreateProductDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException if endTime is before startTime', async () => {
      await expect(
        service.create('farmer-uuid', {
          productName: 'Boro Rice',
          quantity: 500,
          unit: 'KG',
          minimumPrice: 45.0,
          tradeType: TradeType.BOTH,
          category: 'rice',
          startTime: '2026-11-25T20:00:00Z',
          endTime: '2026-11-20T08:00:00Z',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should upload image to Supabase and update product image_url when file is provided', async () => {
      const mockProduct = {
        id: 'prod-123',
        farmer_id: 'farmer-uuid',
        product_name: 'Boro Rice',
        quantity: 500,
        unit: 'KG',
        minimum_price: 45.0,
        trade_type: 'both',
        category: 'rice',
        status: 'active',
        start_time: '2026-11-20T08:00:00.000Z',
        end_time: '2026-11-25T20:00:00.000Z',
        image_url: null,
        created_at: '2026-11-18T10:00:00.000Z',
      };

      const mockUpdated = {
        ...mockProduct,
        image_url: 'https://cdn.example.com/product-images/rice.jpg',
      };

      const mockFile = {
        originalname: 'rice.jpg',
        mimetype: 'image/jpeg',
        buffer: Buffer.from('rice-bytes'),
      } as Express.Multer.File;

      supabaseMock.uploadProductImage.mockResolvedValue(
        'https://cdn.example.com/product-images/rice.jpg',
      );

      const fromMock = jest.fn();
      // First call: insert
      fromMock.mockReturnValueOnce({
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockProduct, error: null }),
      });
      // Second call: update
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockUpdated, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.create(
        'farmer-uuid',
        {
          productName: 'Boro Rice',
          quantity: 500,
          unit: 'KG',
          minimumPrice: 45.0,
          tradeType: TradeType.BOTH,
          category: 'rice',
          startTime: '2026-11-20T08:00:00Z',
          endTime: '2026-11-25T20:00:00Z',
        },
        mockFile,
      );

      expect(supabaseMock.uploadProductImage).toHaveBeenCalledWith(
        'prod-123',
        mockFile,
      );
      expect(result.imageUrl).toBe(
        'https://cdn.example.com/product-images/rice.jpg',
      );
      expect(result.image_url).toBe(
        'https://cdn.example.com/product-images/rice.jpg',
      );
    });

    it('should rollback and delete product if file upload fails', async () => {
      const mockProduct = {
        id: 'prod-fail',
        farmer_id: 'farmer-uuid',
        product_name: 'Boro Rice',
        quantity: 500,
        unit: 'KG',
        minimum_price: 45.0,
        trade_type: 'both',
        category: 'rice',
        status: 'active',
        start_time: '2026-11-20T08:00:00.000Z',
        end_time: '2026-11-25T20:00:00.000Z',
        image_url: null,
      };

      const mockFile = {
        originalname: 'rice.jpg',
        mimetype: 'image/jpeg',
        buffer: Buffer.from('rice-bytes'),
      } as Express.Multer.File;

      supabaseMock.uploadProductImage.mockRejectedValue(
        new Error('Storage upload error'),
      );

      const fromMock = jest.fn();
      // First call: insert
      fromMock.mockReturnValueOnce({
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockProduct, error: null }),
      });
      // Second call: delete (rollback)
      fromMock.mockReturnValueOnce({
        delete: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      await expect(
        service.create(
          'farmer-uuid',
          {
            productName: 'Boro Rice',
            quantity: 500,
            unit: 'KG',
            minimumPrice: 45.0,
            tradeType: TradeType.BOTH,
            category: 'rice',
            startTime: '2026-11-20T08:00:00Z',
            endTime: '2026-11-25T20:00:00Z',
          },
          mockFile,
        ),
      ).rejects.toThrow();
    });
  });

  describe('findAll', () => {
    it('should return paginated active products with metadata', async () => {
      const mockList = [
        {
          id: 'prod-1',
          farmer_id: 'farmer-1',
          product_name: 'Potato',
          quantity: 200,
          unit: 'KG',
          minimum_price: 25.0,
          trade_type: 'auction',
          category: 'potato',
          status: 'active',
          start_time: '2026-11-20T08:00:00Z',
          end_time: '2026-11-25T20:00:00Z',
        },
      ];

      const chain: any = {};
      chain.select = jest.fn().mockReturnValue(chain);
      chain.eq = jest.fn().mockReturnValue(chain);
      chain.ilike = jest.fn().mockReturnValue(chain);
      chain.gte = jest.fn().mockReturnValue(chain);
      chain.lte = jest.fn().mockReturnValue(chain);
      chain.order = jest.fn().mockReturnValue(chain);
      chain.range = jest.fn().mockResolvedValue({
        data: mockList,
        count: 1,
        error: null,
      });

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue(chain),
      });

      const result = await service.findAll({
        page: 1,
        limit: 10,
        category: 'potato',
      });

      expect(result.data.length).toBe(1);
      expect(result.data[0].productName).toBe('Potato');
      expect(result.meta.total).toBe(1);
      expect(result.meta.page).toBe(1);
      expect(result.meta.totalPages).toBe(1);
    });
  });

  describe('findOne', () => {
    it('should return product details when product exists', async () => {
      const mockProduct = {
        id: 'prod-1',
        farmer_id: 'farmer-1',
        product_name: 'Boro Rice',
        quantity: 500,
        minimum_price: 45.0,
        trade_type: 'both',
        category: 'rice',
        status: 'active',
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: mockProduct, error: null }),
        }),
      });

      const result = await service.findOne('prod-1');
      expect(result.id).toBe('prod-1');
      expect(result.productName).toBe('Boro Rice');
    });

    it('should throw NotFoundException if product does not exist', async () => {
      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: null, error: { message: 'Not found' } }),
        }),
      });

      await expect(service.findOne('invalid-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('should update product if caller is owner', async () => {
      const existingProduct = {
        id: 'prod-1',
        farmer_id: 'farmer-owner-uuid',
        product_name: 'Old Name',
        minimum_price: 40.0,
        status: 'active',
        start_time: '2026-11-20T08:00:00Z',
        end_time: '2026-11-25T20:00:00Z',
      };

      const updatedProduct = {
        ...existingProduct,
        product_name: 'New Name',
        minimum_price: 50.0,
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: existingProduct, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: updatedProduct, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.update('prod-1', 'farmer-owner-uuid', {
        productName: 'New Name',
        minimumPrice: 50.0,
      });

      expect(result.productName).toBe('New Name');
      expect(result.minimumPrice).toBe(50.0);
    });

    it('should throw ForbiddenException if caller is not the owner', async () => {
      const existingProduct = {
        id: 'prod-1',
        farmer_id: 'different-farmer-uuid',
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: existingProduct, error: null }),
        }),
      });

      await expect(
        service.update('prod-1', 'intruder-uuid', { productName: 'Hacked' }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('remove', () => {
    it('should soft-delete product if caller is owner and preserve storage image', async () => {
      const existingProduct = {
        id: 'prod-1',
        farmer_id: 'farmer-owner-uuid',
        image_url: 'https://cdn.example.com/product-images/test.jpg',
      };

      const updateMock = jest.fn().mockReturnThis();
      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        is: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: existingProduct, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: updateMock,
        eq: jest.fn().mockReturnThis(),
        is: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.remove('prod-1', 'farmer-owner-uuid');

      expect(result).toEqual({
        success: true,
        message: 'Product deleted successfully',
      });
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'farmer-owner-uuid',
        }),
      );
      expect(supabaseMock.deleteProductImage).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException if caller is not owner on delete', async () => {
      const existingProduct = {
        id: 'prod-1',
        farmer_id: 'owner-uuid',
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: existingProduct, error: null }),
        }),
      });

      await expect(service.remove('prod-1', 'not-owner')).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('expireOverdueProducts', () => {
    it('should update active products with past end_time to expired', async () => {
      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          update: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          lt: jest.fn().mockReturnThis(),
          select: jest.fn().mockResolvedValue({
            data: [{ id: 'prod-1' }, { id: 'prod-2' }],
            error: null,
          }),
        }),
      });

      const expiredCount = await service.expireOverdueProducts();
      expect(expiredCount).toBe(2);
    });
  });

  describe('uploadFiles', () => {
    it('should delegate to supabaseService.uploadFiles', async () => {
      const mockFiles = [{ originalname: 'test.jpg' }] as Express.Multer.File[];
      const mockUrls = ['https://cdn.example.com/test.jpg'];
      supabaseMock.uploadFiles.mockResolvedValue(mockUrls);

      const result = await service.uploadFiles(mockFiles);

      expect(result).toEqual(mockUrls);
      expect(supabaseMock.uploadFiles).toHaveBeenCalledWith(
        mockFiles,
        'product-images',
        'products',
      );
    });
  });

  describe('deductQuantity', () => {
    it('should deduct requested quantity from active product and keep active if > 0', async () => {
      const existing = {
        id: 'prod-1',
        farmer_id: 'farmer-1',
        product_name: 'Boro Rice',
        quantity: 300,
        unit: 'KG',
        minimum_price: 45,
        trade_type: 'negotiation',
        category: 'rice',
        status: 'active',
        start_time: '2026-11-20T08:00:00Z',
        end_time: '2026-12-25T20:00:00Z',
      };
      const updated = { ...existing, quantity: 290, status: 'active' };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: existing, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: updated, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.deductQuantity('prod-1', 10);

      expect(result.quantity).toBe(290);
      expect(result.status).toBe('active');
    });

    it('should mark product as sold when remaining quantity reaches 0', async () => {
      const existing = {
        id: 'prod-1',
        farmer_id: 'farmer-1',
        product_name: 'Boro Rice',
        quantity: 10,
        unit: 'KG',
        minimum_price: 45,
        trade_type: 'negotiation',
        category: 'rice',
        status: 'active',
      };
      const updated = { ...existing, quantity: 0, status: 'sold' };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: existing, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: updated, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.deductQuantity('prod-1', 10);

      expect(result.quantity).toBe(0);
      expect(result.status).toBe('sold');
    });

    it('should throw BadRequestException if requested quantity exceeds available quantity', async () => {
      const existing = {
        id: 'prod-1',
        quantity: 5,
        unit: 'KG',
        status: 'active',
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({ data: existing, error: null }),
        }),
      });

      await expect(service.deductQuantity('prod-1', 10)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if product is not active', async () => {
      const existing = {
        id: 'prod-1',
        quantity: 100,
        status: 'sold',
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({ data: existing, error: null }),
        }),
      });

      await expect(service.deductQuantity('prod-1', 10)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('restoreQuantity', () => {
    it('should add quantity back and reactivate a sold product if not expired', async () => {
      const existing = {
        id: 'prod-1',
        farmer_id: 'farmer-1',
        product_name: 'Boro Rice',
        quantity: 0,
        unit: 'KG',
        minimum_price: 45,
        trade_type: 'negotiation',
        category: 'rice',
        status: 'sold',
        end_time: new Date(Date.now() + 86400000).toISOString(),
      };
      const updated = { ...existing, quantity: 10, status: 'active' };

      const updateMock = jest.fn().mockReturnThis();
      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: existing, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: updateMock,
        eq: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: updated, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.restoreQuantity('prod-1', 10);

      expect(updateMock).toHaveBeenCalledWith({
        quantity: 10,
        status: 'active',
      });
      expect(result?.quantity).toBe(10);
      expect(result?.status).toBe('active');
    });

    it('should mark restored sold product as expired if end_time is in the past', async () => {
      const existing = {
        id: 'prod-1',
        quantity: 0,
        status: 'sold',
        end_time: new Date(Date.now() - 86400000).toISOString(),
      };
      const updated = { ...existing, quantity: 10, status: 'expired' };

      const updateMock = jest.fn().mockReturnThis();
      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: existing, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: updateMock,
        eq: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: updated, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.restoreQuantity('prod-1', 10);

      expect(updateMock).toHaveBeenCalledWith({
        quantity: 10,
        status: 'expired',
      });
      expect(result?.status).toBe('expired');
    });
  });
});

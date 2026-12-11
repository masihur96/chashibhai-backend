import { Test, TestingModule } from '@nestjs/testing';
import { NegotiationsService } from './negotiations.service';
import { NegotiationsGateway } from './negotiations.gateway';
import { OrdersService } from '../orders/orders.service';
import { ProductsService } from '../products/products.service';
import { SupabaseService } from '../supabase/supabase.service';
import {
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';

describe('NegotiationsService', () => {
  let service: NegotiationsService;
  let supabaseMock: any;
  let ordersServiceMock: any;
  let productsServiceMock: any;
  let negotiationsGatewayMock: any;

  beforeEach(async () => {
    supabaseMock = {
      getAdminClient: jest.fn(),
    };

    ordersServiceMock = {
      create: jest.fn(),
      cancel: jest.fn(),
    };

    productsServiceMock = {
      deductQuantity: jest.fn(),
      restoreQuantity: jest.fn(),
    };

    negotiationsGatewayMock = {
      emitOfferReceived: jest.fn(),
      emitNegotiationAccepted: jest.fn(),
      emitNegotiationRejected: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NegotiationsService,
        {
          provide: SupabaseService,
          useValue: supabaseMock,
        },
        {
          provide: OrdersService,
          useValue: ordersServiceMock,
        },
        {
          provide: ProductsService,
          useValue: productsServiceMock,
        },
        {
          provide: NegotiationsGateway,
          useValue: negotiationsGatewayMock,
        },
      ],
    }).compile();

    service = module.get<NegotiationsService>(NegotiationsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('initiate', () => {
    const validProduct = {
      id: 'prod-1',
      farmer_id: 'farmer-1',
      trade_type: 'negotiation',
      status: 'active',
      minimum_price: 50.0,
    };

    it('should successfully initiate a negotiation on a product by a buyer', async () => {
      const fromMock = jest.fn();

      // Product lookup
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: validProduct, error: null }),
      });

      // Existing negotiation lookup
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        match: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: null }),
      });

      // Insert negotiation
      const mockCreated = {
        id: 'neg-1',
        product_id: 'prod-1',
        demand_id: null,
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        status: 'pending',
        created_at: new Date().toISOString(),
      };
      fromMock.mockReturnValueOnce({
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockCreated, error: null }),
      });

      // Insert initial offer
      const mockOffer = {
        id: 'off-1',
        negotiation_id: 'neg-1',
        sender_id: 'buyer-1',
        amount: 45.0,
        note: 'Initial offer',
        created_at: new Date().toISOString(),
      };
      fromMock.mockReturnValueOnce({
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockOffer, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.initiate('buyer-1', 'buyer', {
        productId: 'prod-1',
        amount: 45.0,
        note: 'Initial offer',
      });

      expect(result).toBeDefined();
      expect(result.id).toBe('neg-1');
      expect(result.buyerId).toBe('buyer-1');
      expect(result.farmerId).toBe('farmer-1');
      expect(result.status).toBe('pending');
      expect(negotiationsGatewayMock.emitOfferReceived).toHaveBeenCalledWith({
        negotiationId: 'neg-1',
        offerId: 'off-1',
        senderId: 'buyer-1',
        recipientId: 'farmer-1',
        amount: 45.0,
        note: 'Initial offer',
        timestamp: mockOffer.created_at,
      });
    });

    it('should throw BadRequestException if neither productId nor demandId is provided', async () => {
      await expect(service.initiate('buyer-1', 'buyer', {})).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw ForbiddenException if farmer negotiates on own product', async () => {
      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({
            data: { ...validProduct, farmer_id: 'same-user' },
            error: null,
          }),
        }),
      });

      await expect(
        service.initiate('same-user', 'farmer', { productId: 'prod-1' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should initiate negotiation with requested partial quantity (e.g. 10 kg out of 300 kg)', async () => {
      const fromMock = jest.fn();
      const productWith300Kg = {
        ...validProduct,
        quantity: 300,
        unit: 'KG',
      };

      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: productWith300Kg, error: null }),
      });

      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        match: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: null }),
      });

      const mockCreated = {
        id: 'neg-qty-1',
        product_id: 'prod-1',
        demand_id: null,
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        quantity: 10,
        status: 'pending',
        created_at: new Date().toISOString(),
      };
      fromMock.mockReturnValueOnce({
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockCreated, error: null }),
      });

      const mockOffer = {
        id: 'off-qty-1',
        negotiation_id: 'neg-qty-1',
        sender_id: 'buyer-1',
        amount: 45.0,
        quantity: 10,
        note: 'Need 10 kg',
        created_at: new Date().toISOString(),
      };
      fromMock.mockReturnValueOnce({
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockOffer, error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.initiate('buyer-1', 'buyer', {
        productId: 'prod-1',
        amount: 45.0,
        quantity: 10,
        note: 'Need 10 kg',
      });

      expect(result.quantity).toBe(10);
      expect(result.latestOffer?.quantity).toBe(10);
      expect(negotiationsGatewayMock.emitOfferReceived).toHaveBeenCalledWith({
        negotiationId: 'neg-qty-1',
        offerId: 'off-qty-1',
        senderId: 'buyer-1',
        recipientId: 'farmer-1',
        amount: 45.0,
        quantity: 10,
        note: 'Need 10 kg',
        timestamp: mockOffer.created_at,
      });
    });

    it('should throw BadRequestException if requested quantity exceeds available product quantity', async () => {
      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({
            data: { ...validProduct, quantity: 5, unit: 'KG' },
            error: null,
          }),
        }),
      });

      await expect(
        service.initiate('buyer-1', 'buyer', {
          productId: 'prod-1',
          amount: 45.0,
          quantity: 10,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findMyNegotiations', () => {
    it('should return negotiations for the user', async () => {
      const mockList = [
        {
          id: 'neg-1',
          product_id: 'prod-1',
          buyer_id: 'user-1',
          farmer_id: 'farmer-1',
          status: 'countered',
          created_at: new Date().toISOString(),
          negotiation_offers: [],
        },
      ];

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          or: jest.fn().mockReturnThis(),
          order: jest.fn().mockResolvedValue({ data: mockList, error: null }),
        }),
      });

      const result = await service.findMyNegotiations('user-1');

      expect(result.length).toBe(1);
      expect(result[0].id).toBe('neg-1');
    });

    it('should include sender name and avatar on offers and latestOffer', async () => {
      const mockList = [
        {
          id: 'neg-1',
          product_id: 'prod-1',
          buyer_id: 'buyer-1',
          farmer_id: 'farmer-1',
          status: 'countered',
          created_at: '2026-12-11T05:30:00Z',
          buyer: {
            id: 'buyer-1',
            name: 'Rafiq Buyer',
            avatar_url: 'https://cdn.example.com/buyer.jpg',
          },
          farmer: {
            id: 'farmer-1',
            name: 'Karim Farmer',
            avatar_url: 'https://cdn.example.com/farmer.jpg',
          },
          negotiation_offers: [
            {
              id: 'off-1',
              negotiation_id: 'neg-1',
              sender_id: 'buyer-1',
              amount: 30,
              note: 'Anaya',
              created_at: '2026-12-11T05:37:20.274046+00:00',
              sender: {
                id: 'buyer-1',
                name: 'Rafiq Buyer',
                avatar_url: 'https://cdn.example.com/buyer.jpg',
              },
            },
            {
              id: 'off-2',
              negotiation_id: 'neg-1',
              sender_id: 'farmer-1',
              amount: 35,
              note: 'Counter',
              created_at: '2026-12-11T05:40:00.000000+00:00',
            },
          ],
        },
      ];

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          or: jest.fn().mockReturnThis(),
          order: jest.fn().mockResolvedValue({ data: mockList, error: null }),
        }),
      });

      const result = await service.findMyNegotiations('buyer-1');

      expect(result[0].offers).toHaveLength(2);
      expect(result[0].offers?.[0]).toMatchObject({
        id: 'off-1',
        senderId: 'buyer-1',
        senderName: 'Rafiq Buyer',
        senderAvatar: 'https://cdn.example.com/buyer.jpg',
        sender: {
          id: 'buyer-1',
          name: 'Rafiq Buyer',
          avatarUrl: 'https://cdn.example.com/buyer.jpg',
        },
      });
      // Fallback to farmer profile when offer.sender is absent
      expect(result[0].offers?.[1]).toMatchObject({
        id: 'off-2',
        senderId: 'farmer-1',
        senderName: 'Karim Farmer',
        senderAvatar: 'https://cdn.example.com/farmer.jpg',
        sender: {
          id: 'farmer-1',
          name: 'Karim Farmer',
          avatarUrl: 'https://cdn.example.com/farmer.jpg',
        },
      });
      expect(result[0].latestOffer).toMatchObject({
        id: 'off-2',
        senderId: 'farmer-1',
        senderName: 'Karim Farmer',
        senderAvatar: 'https://cdn.example.com/farmer.jpg',
      });
    });
  });

  describe('findByProduct', () => {
    const mockNegotiationsList = [
      {
        id: 'neg-1',
        product_id: 'prod-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        status: 'pending',
        created_at: '2026-12-10T10:00:00Z',
        negotiation_offers: [],
      },
      {
        id: 'neg-2',
        product_id: 'prod-1',
        buyer_id: 'buyer-2',
        farmer_id: 'farmer-1',
        status: 'countered',
        created_at: '2026-12-10T11:00:00Z',
        negotiation_offers: [],
      },
    ];

    it('should return all negotiations for a product when called by the product owner (farmer)', async () => {
      const fromMock = jest.fn();
      const eqMock = jest.fn();
      const orderMock = jest
        .fn()
        .mockResolvedValue({ data: mockNegotiationsList, error: null });

      eqMock.mockReturnValue({
        eq: eqMock,
        order: orderMock,
      });

      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: { id: 'prod-1', farmer_id: 'farmer-1' },
          error: null,
        }),
      });
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: eqMock,
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.findByProduct(
        'prod-1',
        'farmer-1',
        'farmer',
      );

      expect(result).toHaveLength(2);
      expect(eqMock).toHaveBeenCalledTimes(1);
      expect(eqMock).toHaveBeenCalledWith('product_id', 'prod-1');
    });

    it('should filter by buyer_id when called by a buyer (non-owner)', async () => {
      const fromMock = jest.fn();
      const eqMock = jest.fn();
      const orderMock = jest
        .fn()
        .mockResolvedValue({ data: [mockNegotiationsList[0]], error: null });

      eqMock.mockReturnValue({
        eq: eqMock,
        order: orderMock,
      });

      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: { id: 'prod-1', farmer_id: 'farmer-1' },
          error: null,
        }),
      });
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: eqMock,
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.findByProduct('prod-1', 'buyer-1', 'buyer');

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('neg-1');
      expect(eqMock).toHaveBeenNthCalledWith(1, 'product_id', 'prod-1');
      expect(eqMock).toHaveBeenNthCalledWith(2, 'buyer_id', 'buyer-1');
    });

    it('should return all negotiations for a product when called by an ADMIN', async () => {
      const fromMock = jest.fn();
      const eqMock = jest.fn();
      const orderMock = jest
        .fn()
        .mockResolvedValue({ data: mockNegotiationsList, error: null });

      eqMock.mockReturnValue({
        eq: eqMock,
        order: orderMock,
      });

      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: { id: 'prod-1', farmer_id: 'farmer-1' },
          error: null,
        }),
      });
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: eqMock,
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.findByProduct('prod-1', 'admin-1', 'ADMIN');

      expect(result).toHaveLength(2);
      expect(eqMock).toHaveBeenCalledTimes(1);
      expect(eqMock).toHaveBeenCalledWith('product_id', 'prod-1');
    });

    it('should throw NotFoundException when product does not exist', async () => {
      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: null, error: { message: 'Not found' } }),
        }),
      });

      await expect(
        service.findByProduct('missing-prod', 'farmer-1', 'farmer'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('findOne', () => {
    it('should return negotiation details if caller is participant', async () => {
      const mockNegotiation = {
        id: 'neg-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        status: 'pending',
        negotiation_offers: [],
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: mockNegotiation, error: null }),
        }),
      });

      const result = await service.findOne('neg-1', 'buyer-1');
      expect(result.id).toBe('neg-1');
    });

    it('should throw ForbiddenException if caller is not a participant', async () => {
      const mockNegotiation = {
        id: 'neg-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
      };

      supabaseMock.getAdminClient.mockReturnValue({
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValue({ data: mockNegotiation, error: null }),
        }),
      });

      await expect(service.findOne('neg-1', 'intruder-id')).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('createOffer', () => {
    it('should create offer, update status to countered, and emit WebSocket event', async () => {
      const mockNegotiation = {
        id: 'neg-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        status: 'pending',
      };

      const mockOffer = {
        id: 'off-2',
        negotiation_id: 'neg-1',
        sender_id: 'farmer-1',
        amount: 48.0,
        note: 'Best price',
        created_at: new Date().toISOString(),
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockOffer, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.createOffer('neg-1', 'farmer-1', {
        amount: 48.0,
        note: 'Best price',
      });

      expect(result.success).toBe(true);
      expect(result.data.amount).toBe(48.0);
      expect(result.data.status).toBe('countered');
      expect(negotiationsGatewayMock.emitOfferReceived).toHaveBeenCalledWith({
        negotiationId: 'neg-1',
        offerId: 'off-2',
        senderId: 'farmer-1',
        recipientId: 'buyer-1',
        amount: 48.0,
        note: 'Best price',
        timestamp: mockOffer.created_at,
      });
    });
  });

  describe('acceptNegotiation', () => {
    it('should accept negotiation, create order with latest offer, and emit event', async () => {
      const mockNegotiation = {
        id: 'neg-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        product_id: 'prod-1',
        demand_id: null,
        status: 'countered',
        negotiation_offers: [
          {
            id: 'off-1',
            amount: 45.0,
            created_at: '2026-11-20T10:00:00Z',
          },
          {
            id: 'off-2',
            amount: 47.0,
            created_at: '2026-11-20T11:00:00Z',
          },
        ],
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      ordersServiceMock.create.mockResolvedValue({
        id: 'order-123',
        totalAmount: 47.0,
        status: 'confirmed',
      });

      const result = await service.acceptNegotiation('neg-1', 'buyer-1');

      expect(result.success).toBe(true);
      expect(result.data.finalAmount).toBe(47.0);
      expect(ordersServiceMock.create).toHaveBeenCalledWith({
        buyerId: 'buyer-1',
        farmerId: 'farmer-1',
        productId: 'prod-1',
        demandId: null,
        negotiationId: 'neg-1',
        totalAmount: 47.0,
        status: 'confirmed',
      });
      expect(
        negotiationsGatewayMock.emitNegotiationAccepted,
      ).toHaveBeenCalledWith({
        negotiationId: 'neg-1',
        acceptedBy: 'buyer-1',
        orderId: 'order-123',
        finalAmount: 47.0,
      });
    });

    it('should deduct requested quantity from product and create order with quantity & totalAmount', async () => {
      const mockNegotiation = {
        id: 'neg-qty',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        product_id: 'prod-1',
        demand_id: null,
        quantity: 10,
        status: 'pending',
        negotiation_offers: [
          {
            id: 'off-1',
            amount: 45.0,
            quantity: 10,
            created_at: '2026-11-20T10:00:00Z',
          },
        ],
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });
      productsServiceMock.deductQuantity.mockResolvedValue({
        id: 'prod-1',
        quantity: 290,
        status: 'active',
      });
      ordersServiceMock.create.mockResolvedValue({
        id: 'order-qty-1',
        totalAmount: 450.0,
        quantity: 10,
        finalPrice: 45.0,
        status: 'confirmed',
      });

      const result = await service.acceptNegotiation('neg-qty', 'farmer-1');

      expect(productsServiceMock.deductQuantity).toHaveBeenCalledWith(
        'prod-1',
        10,
      );
      expect(ordersServiceMock.create).toHaveBeenCalledWith({
        buyerId: 'buyer-1',
        farmerId: 'farmer-1',
        productId: 'prod-1',
        demandId: null,
        negotiationId: 'neg-qty',
        finalPrice: 45.0,
        quantity: 10,
        totalAmount: 450.0,
        status: 'confirmed',
      });
      expect(result.data.quantity).toBe(10);
      expect(result.data.totalAmount).toBe(450.0);
    });

    it('should restore product quantity if order creation fails after deduction', async () => {
      const mockNegotiation = {
        id: 'neg-fail',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        product_id: 'prod-1',
        demand_id: null,
        quantity: 10,
        status: 'pending',
        negotiation_offers: [
          {
            id: 'off-1',
            amount: 45.0,
            quantity: 10,
            created_at: '2026-11-20T10:00:00Z',
          },
        ],
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });
      productsServiceMock.deductQuantity.mockResolvedValue({
        id: 'prod-1',
        quantity: 290,
      });
      ordersServiceMock.create.mockRejectedValue(
        new Error('Order creation failed'),
      );

      await expect(
        service.acceptNegotiation('neg-fail', 'farmer-1'),
      ).rejects.toThrow('Order creation failed');

      expect(productsServiceMock.restoreQuantity).toHaveBeenCalledWith(
        'prod-1',
        10,
      );
    });
  });

  describe('rejectNegotiation', () => {
    it('should set status to rejected without changing product quantity for pending negotiation', async () => {
      const mockNegotiation = {
        id: 'neg-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        product_id: 'prod-1',
        quantity: 10,
        status: 'pending',
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.rejectNegotiation('neg-1', 'farmer-1');

      expect(result.success).toBe(true);
      expect(result.data.status).toBe('rejected');
      expect(productsServiceMock.restoreQuantity).not.toHaveBeenCalled();
      expect(ordersServiceMock.cancel).not.toHaveBeenCalled();
      expect(
        negotiationsGatewayMock.emitNegotiationRejected,
      ).toHaveBeenCalledWith({
        negotiationId: 'neg-1',
        rejectedBy: 'farmer-1',
      });
    });

    it('should cancel linked order and restore product quantity when rejecting an accepted negotiation', async () => {
      const mockNegotiation = {
        id: 'neg-acc',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        product_id: 'prod-1',
        quantity: 10,
        status: 'accepted',
      };

      const linkedOrder = {
        id: 'ord-1',
        supply_id: 'prod-1',
        negotiation_id: 'neg-acc',
        quantity: 10,
        status: 'confirmed',
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest
          .fn()
          .mockResolvedValue({ data: linkedOrder, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });
      ordersServiceMock.cancel.mockResolvedValue({
        id: 'ord-1',
        status: 'cancelled',
      });

      const result = await service.rejectNegotiation('neg-acc', 'farmer-1');

      expect(ordersServiceMock.cancel).toHaveBeenCalledWith(
        'ord-1',
        'farmer-1',
        undefined,
      );
      expect(result.data.status).toBe('rejected');
      expect(result.data.restoredQuantity).toBe(10);
    });

    it('should restore product quantity directly when rejecting an accepted negotiation with no linked order', async () => {
      const mockNegotiation = {
        id: 'neg-acc-no-order',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        product_id: 'prod-1',
        quantity: 10,
        status: 'accepted',
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
      });
      fromMock.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ error: null }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      const result = await service.rejectNegotiation(
        'neg-acc-no-order',
        'farmer-1',
      );

      expect(productsServiceMock.restoreQuantity).toHaveBeenCalledWith(
        'prod-1',
        10,
      );
      expect(result.data.status).toBe('rejected');
      expect(result.data.restoredQuantity).toBe(10);
    });

    it('should throw BadRequestException if accepted negotiation order is already delivered', async () => {
      const mockNegotiation = {
        id: 'neg-del',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        product_id: 'prod-1',
        quantity: 10,
        status: 'accepted',
      };

      const fromMock = jest.fn();
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: mockNegotiation, error: null }),
      });
      fromMock.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({
          data: { id: 'ord-1', status: 'delivered' },
          error: null,
        }),
      });

      supabaseMock.getAdminClient.mockReturnValue({ from: fromMock });

      await expect(
        service.rejectNegotiation('neg-del', 'farmer-1'),
      ).rejects.toThrow(BadRequestException);
    });
  });
});

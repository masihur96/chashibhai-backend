import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { SupabaseService } from '../supabase/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsGateway } from './notifications.gateway';
import { FirebaseService } from './firebase.service';
import { DeviceType } from './dto';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let clientMock: any;
  let supabaseMock: any;
  let prismaMock: any;
  let notificationsGatewayMock: any;
  let firebaseServiceMock: any;

  const USER_UUID = '11111111-1111-4111-8111-111111111111';
  const OTHER_UUID = '22222222-2222-4222-8222-222222222222';

  beforeEach(async () => {
    clientMock = {
      from: jest.fn(),
    };

    supabaseMock = {
      getAdminClient: jest.fn().mockReturnValue(clientMock),
    };

    prismaMock = {};

    notificationsGatewayMock = {
      emitNewNotification: jest.fn(),
    };

    firebaseServiceMock = {
      isConfigured: jest.fn().mockReturnValue(true),
      subscribeToTopic: jest
        .fn()
        .mockImplementation(async (_tokens, topic) => ({
          topic,
          successCount: _tokens.length,
          failureCount: 0,
          errors: [],
        })),
      unsubscribeFromTopic: jest.fn(),
      sendToToken: jest.fn(),
      sendToTokens: jest.fn(),
      sendToTopic: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsService,
        {
          provide: SupabaseService,
          useValue: supabaseMock,
        },
        {
          provide: PrismaService,
          useValue: prismaMock,
        },
        {
          provide: NotificationsGateway,
          useValue: notificationsGatewayMock,
        },
        {
          provide: FirebaseService,
          useValue: firebaseServiceMock,
        },
      ],
    }).compile();

    service = module.get<NotificationsService>(NotificationsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ─── 1. sendTopicNotification (POST /notifications/send) ────────────────────

  describe('sendTopicNotification', () => {
    it('should throw BadRequestException if required fields are blank', async () => {
      await expect(
        service.sendTopicNotification({
          receiver_uuid: '   ',
          title: 'Hello',
          message: 'World',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should send via topic without DB insert when receiver_uuid is a topic name', async () => {
      firebaseServiceMock.sendToTopic.mockResolvedValue({
        messageId: 'msg-1',
        target: 'topic',
        topic: 'farmer',
      });

      const result = await service.sendTopicNotification({
        receiver_uuid: 'farmer',
        title: 'Market Update',
        message: 'Paddy prices updated.',
        additional_data: { path: '/market', uuid: '123' },
        image: 'https://example.com/banner.png',
      });

      expect(firebaseServiceMock.sendToTopic).toHaveBeenCalledWith('farmer', {
        title: 'Market Update',
        body: 'Paddy prices updated.',
        imageUrl: 'https://example.com/banner.png',
        data: { path: '/market', uuid: '123' },
      });
      expect(clientMock.from).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Notification sent successfully',
        data: {
          messageId: 'msg-1',
          target: 'topic',
          topic: 'farmer',
        },
      });
    });

    it('should send via topic AND save notification to DB when receiver_uuid is a valid user UUID', async () => {
      firebaseServiceMock.sendToTopic.mockResolvedValue({
        messageId: 'msg-2',
        target: 'topic',
        topic: USER_UUID,
      });

      const mockInserted = {
        id: 'notif-1',
        user_id: USER_UUID,
        title: 'New Order',
        message: 'You have an order',
        type: 'order',
        is_read: false,
        metadata: {
          type: 'order',
          path: '/orders/1',
          image: 'https://example.com/img.png',
        },
        created_at: '2026-12-24T10:00:00Z',
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: { id: USER_UUID }, error: null }),
          };
        }
        if (table === 'notifications') {
          return {
            insert: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockInserted, error: null }),
          };
        }
        return {};
      });

      const result = await service.sendTopicNotification({
        receiver_uuid: USER_UUID,
        title: 'New Order',
        message: 'You have an order',
        additional_data: { type: 'order', path: '/orders/1' },
        image: 'https://example.com/img.png',
      });

      expect(firebaseServiceMock.sendToTopic).toHaveBeenCalledWith(USER_UUID, {
        title: 'New Order',
        body: 'You have an order',
        imageUrl: 'https://example.com/img.png',
        data: { type: 'order', path: '/orders/1' },
      });
      expect(notificationsGatewayMock.emitNewNotification).toHaveBeenCalledWith(
        USER_UUID,
        expect.objectContaining({ id: 'notif-1', type: 'order' }),
      );
      expect(result.data.notification).toMatchObject({
        id: 'notif-1',
        userId: USER_UUID,
        title: 'New Order',
      });
    });

    it('should skip DB insert if UUID does not belong to an existing profile', async () => {
      firebaseServiceMock.sendToTopic.mockResolvedValue({
        messageId: 'msg-3',
        target: 'topic',
        topic: USER_UUID,
      });

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: null, error: null }),
          };
        }
        return {};
      });

      const result = await service.sendTopicNotification({
        receiver_uuid: USER_UUID,
        title: 'Group Topic',
        message: 'Hello group',
      });

      expect(result.data.notification).toBeUndefined();
      expect(
        notificationsGatewayMock.emitNewNotification,
      ).not.toHaveBeenCalled();
    });
  });

  // ─── 2. sendTestNotification (POST /notifications/send-test) ────────────────

  describe('sendTestNotification', () => {
    it('should send a test notification to the test topic', async () => {
      firebaseServiceMock.sendToTopic.mockResolvedValue({
        messageId: 'msg-test',
        target: 'topic',
        topic: 'test',
      });

      const result = await service.sendTestNotification();

      expect(firebaseServiceMock.sendToTopic).toHaveBeenCalledWith(
        'test',
        expect.objectContaining({
          title: 'Test Notification',
          body: expect.any(String),
        }),
      );
      expect(result).toEqual({
        success: true,
        message: 'Test notification sent successfully',
        data: { messageId: 'msg-test', target: 'topic', topic: 'test' },
      });
    });
  });

  // ─── 3. registerToken (POST /notifications/fcm-token) ──────────────────────

  describe('registerToken', () => {
    it('should register a new token and subscribe to userId, all, role, sanitized district, and custom topics', async () => {
      const upsertMock = jest.fn().mockResolvedValue({ error: null });
      const eqUpdateMock = jest.fn().mockResolvedValue({ error: null });
      const updateMock = jest.fn().mockReturnValue({ eq: eqUpdateMock });

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: {
                id: USER_UUID,
                role: 'farmer',
                district: "Cox's Bazar",
                fcm_token: null,
              },
              error: null,
            }),
            update: updateMock,
          };
        }
        if (table === 'fcm_tokens') {
          return {
            upsert: upsertMock,
          };
        }
        return {};
      });

      const result = await service.registerToken(USER_UUID, {
        token: 'fcm-token-android-1',
        deviceType: DeviceType.ANDROID,
        topics: ['market-alerts', 'test'],
      });

      expect(upsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: USER_UUID,
          token: 'fcm-token-android-1',
          device_type: DeviceType.ANDROID,
        }),
        { onConflict: 'token' },
      );
      expect(eqUpdateMock).toHaveBeenCalledWith('id', USER_UUID);

      const expectedTopics = [
        USER_UUID,
        'all',
        'farmer',
        'district_cox_s_bazar',
        'market-alerts',
        'test',
      ];
      expect(result.data.topics).toEqual(expectedTopics);
      for (const topic of expectedTopics) {
        expect(firebaseServiceMock.subscribeToTopic).toHaveBeenCalledWith(
          ['fcm-token-android-1'],
          topic,
        );
      }
      expect(result.success).toBe(true);
      expect(result.data.tokenRegistered).toBe(true);
      expect(result.data.tokenCount).toBe(1);
    });

    it('should update topic subscriptions for all existing tokens when token is omitted', async () => {
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: {
                id: USER_UUID,
                role: 'buyer',
                district: 'Bogura',
                fcm_token: 'legacy-token-1',
              },
              error: null,
            }),
          };
        }
        if (table === 'fcm_tokens') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockResolvedValue({
              data: [
                { token: 'device-token-1' },
                { token: 'legacy-token-1' },
                { token: 'device-token-2' },
              ],
              error: null,
            }),
          };
        }
        return {};
      });

      const result = await service.registerToken(USER_UUID, {
        topics: ['rice-bids'],
      });

      expect(result.data.tokenRegistered).toBe(false);
      expect(result.data.tokenCount).toBe(3);
      expect(firebaseServiceMock.subscribeToTopic).toHaveBeenCalledWith(
        ['device-token-1', 'legacy-token-1', 'device-token-2'],
        'district_bogura',
      );
      expect(firebaseServiceMock.subscribeToTopic).toHaveBeenCalledWith(
        ['device-token-1', 'legacy-token-1', 'device-token-2'],
        'rice-bids',
      );
    });

    it('should throw BadRequestException if no token provided and user has no stored tokens', async () => {
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: {
                id: USER_UUID,
                role: 'buyer',
                district: null,
                fcm_token: null,
              },
              error: null,
            }),
          };
        }
        if (table === 'fcm_tokens') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockResolvedValue({ data: [], error: null }),
          };
        }
        return {};
      });

      await expect(service.registerToken(USER_UUID, {})).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw ForbiddenException if non-admin targets another userId', async () => {
      await expect(
        service.registerToken(
          USER_UUID,
          { userId: OTHER_UUID, token: 'tok-1' },
          'farmer',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should allow admin to register token for another userId', async () => {
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: {
                id: OTHER_UUID,
                role: 'farmer',
                district: 'Dhaka',
                fcm_token: null,
              },
              error: null,
            }),
            update: jest.fn().mockReturnValue({
              eq: jest.fn().mockResolvedValue({ error: null }),
            }),
          };
        }
        if (table === 'fcm_tokens') {
          return {
            upsert: jest.fn().mockResolvedValue({ error: null }),
          };
        }
        return {};
      });

      const result = await service.registerToken(
        USER_UUID,
        { userId: OTHER_UUID, token: 'tok-other' },
        'admin',
      );

      expect(result.data.userId).toBe(OTHER_UUID);
      expect(firebaseServiceMock.subscribeToTopic).toHaveBeenCalledWith(
        ['tok-other'],
        OTHER_UUID,
      );
    });

    it('should throw NotFoundException if target profile does not exist', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
      });

      await expect(
        service.registerToken(USER_UUID, { token: 'tok-1' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should gracefully skip Firebase subscription when Firebase is not configured', async () => {
      firebaseServiceMock.isConfigured.mockReturnValue(false);
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: {
                id: USER_UUID,
                role: 'farmer',
                district: null,
                fcm_token: null,
              },
              error: null,
            }),
            update: jest.fn().mockReturnValue({
              eq: jest.fn().mockResolvedValue({ error: null }),
            }),
          };
        }
        if (table === 'fcm_tokens') {
          return {
            upsert: jest.fn().mockResolvedValue({ error: null }),
          };
        }
        return {};
      });

      const result = await service.registerToken(USER_UUID, {
        token: 'tok-1',
      });

      expect(result.success).toBe(true);
      expect((result.data as any).firebaseConfigured).toBe(false);
      expect(firebaseServiceMock.subscribeToTopic).not.toHaveBeenCalled();
    });
  });

  // ─── 4. getMyNotifications (GET /notifications) ────────────────────────────

  describe('getMyNotifications', () => {
    it('should return notification history for logged-in user', async () => {
      const mockRows = [
        {
          id: 'notif-1',
          user_id: USER_UUID,
          title: 'Welcome',
          message: 'Hello!',
          type: 'alert',
          is_read: false,
          metadata: {},
          created_at: '2026-11-20T10:00:00Z',
        },
      ];

      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockResolvedValue({ data: mockRows, error: null }),
      });

      const result = await service.getMyNotifications(USER_UUID);

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('notif-1');
    });
  });

  // ─── 5. markAsRead (PATCH /notifications/:id/read) ──────────────────────────

  describe('markAsRead', () => {
    it('should throw NotFoundException if notification does not exist', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: null, error: { message: 'Not found' } }),
      });

      await expect(service.markAsRead('missing-id', USER_UUID)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ForbiddenException if user is not the owner', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: { id: 'notif-1', user_id: OTHER_UUID },
          error: null,
        }),
      });

      await expect(service.markAsRead('notif-1', USER_UUID)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('should set is_read = true and return updated notification', async () => {
      const mockNotif = { id: 'notif-1', user_id: USER_UUID, is_read: false };
      const mockUpdated = { id: 'notif-1', user_id: USER_UUID, is_read: true };

      clientMock.from.mockImplementation(() => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValueOnce({ data: mockNotif, error: null }),
        update: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            select: jest.fn().mockReturnValue({
              single: jest
                .fn()
                .mockResolvedValue({ data: mockUpdated, error: null }),
            }),
          }),
        }),
      }));

      const result = await service.markAsRead('notif-1', USER_UUID);

      expect(result.isRead).toBe(true);
    });
  });

  // ─── 6. Internal send & sendNotification ────────────────────────────────────

  describe('send & sendNotification (internal)', () => {
    it('should throw BadRequestException if title or message is missing', async () => {
      await expect(
        service.send(USER_UUID, { title: '', message: 'Test' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should store notification, emit via Socket.IO, and send FCM to single token', async () => {
      const mockInserted = {
        id: 'notif-1',
        user_id: USER_UUID,
        title: 'Order Dispatched',
        message: 'Your order is on the way',
        type: 'order',
        is_read: false,
        metadata: { orderId: 'ord-1' },
        created_at: new Date().toISOString(),
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'notifications') {
          return {
            insert: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockInserted, error: null }),
          };
        }
        if (table === 'fcm_tokens') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockResolvedValue({ data: [], error: null }),
          };
        }
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: { fcm_token: 'fcm-token-12345' },
              error: null,
            }),
          };
        }
        return {};
      });

      const result = await service.send(USER_UUID, {
        title: 'Order Dispatched',
        message: 'Your order is on the way',
        type: 'order',
        metadata: { orderId: 'ord-1' },
      });

      expect(result.id).toBe('notif-1');
      expect(result.type).toBe('order');
      expect(notificationsGatewayMock.emitNewNotification).toHaveBeenCalledWith(
        USER_UUID,
        expect.objectContaining({ id: 'notif-1' }),
      );
      expect(firebaseServiceMock.sendToToken).toHaveBeenCalledWith(
        'fcm-token-12345',
        {
          title: 'Order Dispatched',
          body: 'Your order is on the way',
          data: { orderId: 'ord-1' },
        },
      );
    });

    it('should multicast when user has multiple tokens across devices', async () => {
      const mockInserted = {
        id: 'notif-2',
        user_id: USER_UUID,
        title: 'Payment Confirmed',
        message: 'Escrow released',
        type: 'payment',
        is_read: false,
        metadata: { amount: 500 },
        created_at: new Date().toISOString(),
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'notifications') {
          return {
            insert: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockInserted, error: null }),
          };
        }
        if (table === 'fcm_tokens') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockResolvedValue({
              data: [{ token: 'tok-a' }, { token: 'tok-b' }],
              error: null,
            }),
          };
        }
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: { fcm_token: 'tok-a' },
              error: null,
            }),
          };
        }
        return {};
      });

      const result = await service.sendNotification(
        USER_UUID,
        'Payment Confirmed',
        'Escrow released',
        'payment',
        { amount: 500 },
      );

      expect(result.id).toBe('notif-2');
      expect(firebaseServiceMock.sendToTokens).toHaveBeenCalledWith(
        ['tok-a', 'tok-b'],
        {
          title: 'Payment Confirmed',
          body: 'Escrow released',
          data: { amount: 500 },
        },
      );
    });
  });
});

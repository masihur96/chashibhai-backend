import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DeviceType, RegisterFcmTokenDto, SendNotificationDto } from './dto';

describe('NotificationsController', () => {
  let controller: NotificationsController;
  let notificationsService: Partial<
    Record<keyof NotificationsService, jest.Mock>
  >;

  beforeEach(async () => {
    notificationsService = {
      sendTopicNotification: jest.fn(),
      sendTestNotification: jest.fn(),
      registerToken: jest.fn(),
      getMyNotifications: jest.fn(),
      markAsRead: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [
        {
          provide: NotificationsService,
          useValue: notificationsService,
        },
      ],
    }).compile();

    controller = module.get<NotificationsController>(NotificationsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('Auth guard metadata', () => {
    it('should keep POST /send and POST /send-test public', () => {
      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        NotificationsController,
      );
      const sendGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        NotificationsController.prototype.sendNotification,
      );
      const sendTestGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        NotificationsController.prototype.sendTestNotification,
      );

      expect(classGuards).toBeUndefined();
      expect(sendGuards).toBeUndefined();
      expect(sendTestGuards).toBeUndefined();
    });

    it('should require JwtAuthGuard on fcm-token, GET /, and PATCH /:id/read', () => {
      for (const handler of [
        NotificationsController.prototype.registerToken,
        NotificationsController.prototype.getMyNotifications,
        NotificationsController.prototype.markAsRead,
      ]) {
        const guards = Reflect.getMetadata(GUARDS_METADATA, handler);
        expect(guards).toContain(JwtAuthGuard);
      }
    });
  });

  describe('POST /send', () => {
    it('should send notification via topic', async () => {
      const dto: SendNotificationDto = {
        receiver_uuid: 'market-alerts',
        title: 'Price Alert',
        message: 'Boro rice price updated',
        additional_data: { path: '/home', uuid: '123' },
        image: 'https://example.com/image.png',
      };
      const mockResult = {
        success: true,
        message: 'Notification sent successfully',
        data: { messageId: 'msg-1', target: 'topic', topic: 'market-alerts' },
      };
      (
        notificationsService.sendTopicNotification as jest.Mock
      ).mockResolvedValue(mockResult);

      const result = await controller.sendNotification(dto);

      expect(result).toEqual(mockResult);
      expect(notificationsService.sendTopicNotification).toHaveBeenCalledWith(
        dto,
      );
    });
  });

  describe('POST /send-test', () => {
    it('should send public test notification', async () => {
      const mockResult = {
        success: true,
        message: 'Test notification sent successfully',
        data: { messageId: 'msg-test', target: 'topic', topic: 'test' },
      };
      (
        notificationsService.sendTestNotification as jest.Mock
      ).mockResolvedValue(mockResult);

      const result = await controller.sendTestNotification();

      expect(result).toEqual(mockResult);
      expect(notificationsService.sendTestNotification).toHaveBeenCalled();
    });
  });

  describe('POST /fcm-token', () => {
    it('should register FCM token and subscribe to topics', async () => {
      const dto: RegisterFcmTokenDto = {
        token: 'fcm-token-1',
        deviceType: DeviceType.ANDROID,
        topics: ['market-alerts'],
      };
      const mockResult = {
        success: true,
        message: 'FCM token registered and subscribed to topics successfully',
        data: {
          userId: 'user-1',
          tokenRegistered: true,
          tokenCount: 1,
          topics: ['user-1', 'all', 'farmer', 'market-alerts'],
          subscriptions: [],
        },
      };
      (notificationsService.registerToken as jest.Mock).mockResolvedValue(
        mockResult,
      );

      const result = await controller.registerToken(
        { sub: 'user-1', role: 'farmer' },
        dto,
      );

      expect(result).toEqual(mockResult);
      expect(notificationsService.registerToken).toHaveBeenCalledWith(
        'user-1',
        dto,
        'farmer',
      );
    });

    it('should throw UnauthorizedException if user identifier is missing', async () => {
      await expect(controller.registerToken({}, {})).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('GET /', () => {
    it('should return notification history for logged-in user', async () => {
      const mockResult = {
        success: true,
        data: [{ id: 'notif-1', title: 'Order update', isRead: false }],
      };
      (notificationsService.getMyNotifications as jest.Mock).mockResolvedValue(
        mockResult,
      );

      const result = await controller.getMyNotifications({ sub: 'user-1' });

      expect(result).toEqual(mockResult);
      expect(notificationsService.getMyNotifications).toHaveBeenCalledWith(
        'user-1',
      );
    });

    it('should throw UnauthorizedException if no user in token', async () => {
      await expect(controller.getMyNotifications({})).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('PATCH /:id/read', () => {
    it('should mark a specific notification as read', async () => {
      const mockNotif = { id: 'notif-1', isRead: true };
      (notificationsService.markAsRead as jest.Mock).mockResolvedValue(
        mockNotif,
      );

      const result = await controller.markAsRead('notif-1', { sub: 'user-1' });

      expect(result).toEqual({
        success: true,
        data: mockNotif,
      });
      expect(notificationsService.markAsRead).toHaveBeenCalledWith(
        'notif-1',
        'user-1',
      );
    });
  });
});

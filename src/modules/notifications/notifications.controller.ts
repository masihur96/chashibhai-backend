import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UnauthorizedException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import {
  QueryNotificationDto,
  RegisterFcmTokenDto,
  TopicSubscriptionDto,
  SendFirebaseNotificationDto,
} from './dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Role } from '@prisma/client';

@ApiTags('Notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  private extractUser(user: any): { userId: string; role?: string } {
    const userId = user?.supabaseId || user?.sub || user?.id;
    if (!userId) {
      throw new UnauthorizedException('User identifier not found in token');
    }
    return { userId, role: user?.role };
  }

  // ─── 1. GET /unread-count (Must precede /:id) ───────────────────────────────

  @Get('unread-count')
  @ApiOperation({
    summary: 'Get total unread notifications count for authenticated user',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Unread notification count.',
    schema: {
      example: {
        success: true,
        count: 4,
      },
    },
  })
  async getUnreadCount(@CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const result = await this.notificationsService.getUnreadCount(userId);
    return {
      success: true,
      count: result.count,
    };
  }

  // ─── Firebase Cloud Messaging (FCM) Endpoints ───────────────────────────────

  @Post('fcm/token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Register or update the authenticated user FCM device token',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'FCM token registered successfully.',
  })
  async registerFcmToken(
    @CurrentUser() user: any,
    @Body() dto: RegisterFcmTokenDto,
  ) {
    const { userId } = this.extractUser(user);
    return this.notificationsService.registerFcmToken(userId, dto.token);
  }

  @Post('fcm/topics/subscribe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Subscribe device token(s) to a Firebase topic (defaults to userId)',
    description:
      'Subscribes the provided token(s) — or the user stored fcm_token if omitted — to the specified Firebase topic. If topic is omitted, subscribes to a topic named after userId.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Subscribed to Firebase topic.',
  })
  async subscribeToTopic(
    @CurrentUser() user: any,
    @Body() dto: TopicSubscriptionDto,
  ) {
    const { userId } = this.extractUser(user);
    return this.notificationsService.subscribeToTopic(userId, dto);
  }

  @Post('fcm/topics/unsubscribe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Unsubscribe device token(s) from a Firebase topic (defaults to userId)',
    description:
      'Unsubscribes the provided token(s) — or the user stored fcm_token if omitted — from the specified Firebase topic. If topic is omitted, unsubscribes from the topic named after userId.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Unsubscribed from Firebase topic.',
  })
  async unsubscribeFromTopic(
    @CurrentUser() user: any,
    @Body() dto: TopicSubscriptionDto,
  ) {
    const { userId } = this.extractUser(user);
    return this.notificationsService.unsubscribeFromTopic(userId, dto);
  }

  @Post('fcm/send')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send a Firebase push notification (Admin only)',
    description:
      'Sends a push notification via Firebase Cloud Messaging to a topic, single token, list of tokens, or userId.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Firebase notification sent successfully.',
  })
  async sendFirebaseNotification(@Body() dto: SendFirebaseNotificationDto) {
    return this.notificationsService.sendFirebaseNotification(dto);
  }

  // ─── 2. PATCH /read-all (Must precede /:id/read) ────────────────────────────

  @Patch('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark all notifications as read for authenticated user',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'All notifications marked as read.',
  })
  async markAllAsRead(@CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const result = await this.notificationsService.markAllAsRead(userId);
    return result;
  }

  // ─── 3. GET / (List notifications, paginated) ───────────────────────────────

  @Get()
  @ApiOperation({
    summary:
      'List notifications for authenticated user with filters and pagination',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Paginated user notifications.',
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'notif-uuid',
            userId: 'user-uuid',
            title: 'Order Delivered 📦',
            message: 'Your order #123 has been confirmed delivered.',
            type: 'order',
            isRead: false,
            metadata: { orderId: 'ord-uuid' },
            createdAt: '2026-11-20T10:00:00Z',
          },
        ],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
        },
      },
    },
  })
  async findAll(
    @CurrentUser() user: any,
    @Query() query: QueryNotificationDto,
  ) {
    const { userId } = this.extractUser(user);
    const result = await this.notificationsService.findAll(userId, query);
    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }

  // ─── 4. PATCH /:id/read (Mark single notification as read) ──────────────────

  @Patch(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a specific notification as read' })
  @ApiParam({ name: 'id', description: 'Notification UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Notification marked as read.',
  })
  async markAsRead(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const notification = await this.notificationsService.markAsRead(id, userId);
    return {
      success: true,
      data: notification,
    };
  }

  // ─── 5. DELETE /:id (Delete notification) ───────────────────────────────────

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a notification' })
  @ApiParam({ name: 'id', description: 'Notification UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Notification deleted successfully.',
  })
  async delete(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const result = await this.notificationsService.delete(id, userId);
    return result;
  }
}

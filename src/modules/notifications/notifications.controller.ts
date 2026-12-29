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
import { RegisterFcmTokenDto, SendNotificationDto } from './dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

interface AuthenticatedUser {
  supabaseId?: string;
  sub?: string;
  id?: string;
  role?: string;
}

@ApiTags('Notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  private extractUser(user?: AuthenticatedUser): {
    userId: string;
    role?: string;
  } {
    const userId = user?.supabaseId || user?.sub || user?.id;
    if (!userId) {
      throw new UnauthorizedException('User identifier not found in token');
    }
    return { userId, role: user?.role };
  }

  @Post('send')
  @ApiOperation({ summary: 'Send a notification via topic' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Notification sent successfully.',
  })
  async sendNotification(@Body() dto: SendNotificationDto) {
    return this.notificationsService.sendTopicNotification(dto);
  }

  @Post('send-test')
  @ApiOperation({ summary: 'Send a test notification (Public)' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Test notification sent successfully.',
  })
  async sendTestNotification() {
    return this.notificationsService.sendTestNotification();
  }

  @Post('fcm-token')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary:
      'Register FCM token and subscribe to topics (User, Role, District, etc.)',
    description:
      'Registers the device token and subscribes the user to relevant topics. If no token is provided, it updates subscriptions for all existing tokens of the user.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'FCM token registered and topics subscribed.',
  })
  async registerToken(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RegisterFcmTokenDto,
  ) {
    const { userId, role } = this.extractUser(user);
    return this.notificationsService.registerToken(userId, dto, role);
  }

  @Get()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Get notification history for the logged-in user',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Notification history for the logged-in user.',
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'notif-uuid',
            userId: 'user-uuid',
            title: 'Order Delivered',
            message: 'Your order #123 has been confirmed delivered.',
            type: 'order',
            isRead: false,
            metadata: { orderId: 'ord-uuid' },
            createdAt: '2026-11-20T10:00:00Z',
          },
        ],
      },
    },
  })
  async getMyNotifications(@CurrentUser() user: AuthenticatedUser) {
    const { userId } = this.extractUser(user);
    return this.notificationsService.getMyNotifications(userId);
  }

  @Patch(':id/read')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a notification as read' })
  @ApiParam({ name: 'id', description: 'Notification UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Notification marked as read.',
  })
  async markAsRead(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { userId } = this.extractUser(user);
    const notification = await this.notificationsService.markAsRead(id, userId);
    return {
      success: true,
      data: notification,
    };
  }

  @Delete('fcm-token')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Soft-delete a registered FCM device token for the logged-in user',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'FCM token soft-deleted successfully.',
  })
  async removeFcmToken(
    @CurrentUser() user: AuthenticatedUser,
    @Body('token') bodyToken?: string,
    @Query('token') queryToken?: string,
  ) {
    const { userId, role } = this.extractUser(user);
    return this.notificationsService.removeFcmToken(
      userId,
      bodyToken ?? queryToken ?? '',
      role,
    );
  }

  @Delete(':id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Soft-delete a notification (Owner or Admin)',
  })
  @ApiParam({ name: 'id', description: 'Notification UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Notification soft-deleted successfully.',
  })
  async remove(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { userId, role } = this.extractUser(user);
    return this.notificationsService.remove(id, userId, role);
  }
}

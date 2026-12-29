import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  InternalServerErrorException,
  Logger,
  Optional,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsGateway } from './notifications.gateway';
import { FirebaseService } from './firebase.service';
import {
  NotificationType,
  RegisterFcmTokenDto,
  SendNotificationDto,
} from './dto';
import {
  buildSoftDeletePayload,
  excludeSoftDeleted,
} from '../../common/soft-delete/soft-delete.helper';

export interface FormattedNotification {
  id: string;
  userId: string;
  title: string;
  message: string;
  type: string;
  isRead: boolean;
  metadata: Record<string, unknown>;
  createdAt: string;
}

interface NotificationRow {
  id: string;
  user_id: string;
  title: string;
  message: string;
  type?: string | null;
  is_read?: boolean | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
}

interface ProfileRow {
  id: string;
  role?: string | null;
  district?: string | null;
  fcm_token?: string | null;
}

interface FcmTokenRow {
  token?: string | null;
}

interface PostgrestErrorLike {
  code?: string;
  message?: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly prisma: PrismaService,
    private readonly notificationsGateway: NotificationsGateway,
    @Optional() private readonly firebaseService?: FirebaseService,
  ) {}

  private formatNotification(raw: NotificationRow): FormattedNotification {
    return {
      id: raw.id,
      userId: raw.user_id,
      title: raw.title,
      message: raw.message,
      type: raw.type ?? 'alert',
      isRead: Boolean(raw.is_read),
      metadata: raw.metadata ?? {},
      createdAt: raw.created_at,
    };
  }

  private normalizeType(type?: string): string {
    if (!type) return 'alert';
    const lower = type.toLowerCase();
    if (['order', 'payment', 'alert', 'promo'].includes(lower)) {
      return lower;
    }
    if (
      lower.includes('order') ||
      lower.includes('bid') ||
      lower.includes('demand')
    ) {
      return 'order';
    }
    if (
      lower.includes('wallet') ||
      lower.includes('escrow') ||
      lower.includes('pay')
    ) {
      return 'payment';
    }
    if (lower.includes('promo') || lower.includes('discount')) {
      return 'promo';
    }
    return 'alert';
  }

  private isMissingTableError(error: PostgrestErrorLike | null): boolean {
    if (!error) return false;
    const msg = String(error.message ?? '');
    return (
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      /fcm_tokens.*(does not exist|schema cache)/i.test(msg)
    );
  }

  private formatTopicSegment(value: string): string {
    return value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\-_.~%]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  private buildAutoTopics(
    userId: string,
    profile: { role?: string | null; district?: string | null },
    extraTopics?: string[],
  ): string[] {
    const topicSet = new Set<string>();
    topicSet.add(userId);
    topicSet.add('all');

    if (profile.role) {
      const roleTopic = this.formatTopicSegment(profile.role);
      if (roleTopic) topicSet.add(roleTopic);
    }

    if (profile.district) {
      const districtTopic = this.formatTopicSegment(profile.district);
      if (districtTopic) topicSet.add(`district_${districtTopic}`);
    }

    if (Array.isArray(extraTopics)) {
      for (const rawTopic of extraTopics) {
        const clean = rawTopic?.trim();
        if (clean) topicSet.add(clean);
      }
    }

    return Array.from(topicSet);
  }

  /**
   * Collect all unique FCM tokens for a user from `fcm_tokens` and `profiles.fcm_token`.
   */
  private async getStoredTokens(
    userId: string,
    knownProfileToken?: string | null,
  ): Promise<string[]> {
    const client = this.supabaseService.getAdminClient();
    const collected = new Set<string>();

    const tokenRes = await excludeSoftDeleted(
      client.from('fcm_tokens').select('token').eq('user_id', userId),
    );
    const tokenRows = tokenRes.data as FcmTokenRow[] | null;
    const tokenErr = tokenRes.error as PostgrestErrorLike | null;

    if (tokenErr) {
      if (this.isMissingTableError(tokenErr)) {
        this.logger.warn(
          'fcm_tokens table not found; falling back to profiles.fcm_token. Please apply the fcm_tokens migration.',
        );
      } else {
        throw new InternalServerErrorException(
          `Failed to load user FCM tokens: ${tokenErr.message}`,
        );
      }
    } else if (Array.isArray(tokenRows)) {
      for (const row of tokenRows) {
        const t = typeof row?.token === 'string' ? row.token.trim() : '';
        if (t) collected.add(t);
      }
    }

    if (knownProfileToken !== undefined) {
      const trimmed = knownProfileToken?.trim();
      if (trimmed) collected.add(trimmed);
      return Array.from(collected);
    }

    const profileRes = await excludeSoftDeleted(
      client.from('profiles').select('fcm_token').eq('id', userId),
    ).maybeSingle();
    const profile = profileRes.data as Pick<ProfileRow, 'fcm_token'> | null;
    const profileErr = profileRes.error as PostgrestErrorLike | null;

    if (profileErr) {
      throw new InternalServerErrorException(
        `Failed to look up user FCM token: ${profileErr.message}`,
      );
    }

    const legacyToken =
      typeof profile?.fcm_token === 'string' ? profile.fcm_token.trim() : '';
    if (legacyToken) {
      collected.add(legacyToken);
    }

    return Array.from(collected);
  }

  private async saveNotificationRecord(
    userId: string,
    title: string,
    message: string,
    type: string,
    metadata: Record<string, unknown>,
  ): Promise<FormattedNotification> {
    const client = this.supabaseService.getAdminClient();

    const insertRes = await client
      .from('notifications')
      .insert({
        user_id: userId,
        title,
        message,
        type,
        is_read: false,
        metadata,
        created_at: new Date().toISOString(),
      })
      .select('*')
      .single();
    const inserted = insertRes.data as NotificationRow | null;
    const error = insertRes.error;

    if (error || !inserted) {
      this.logger.error(
        `Failed to store notification for user ${userId}`,
        error,
      );
      throw new InternalServerErrorException('Failed to create notification');
    }

    const formatted = this.formatNotification(inserted);
    this.notificationsGateway.emitNewNotification(userId, formatted);
    return formatted;
  }

  // ─── 1. POST /notifications/send (Topic + Optional User DB History) ─────────

  async sendTopicNotification(dto: SendNotificationDto) {
    if (!this.firebaseService) {
      throw new InternalServerErrorException('FirebaseService is unavailable');
    }

    const topic = dto.receiver_uuid?.trim();
    const title = dto.title?.trim();
    const message = dto.message?.trim();
    const image = dto.image?.trim() || undefined;

    if (!topic || !title || !message) {
      throw new BadRequestException(
        'receiver_uuid, title, and message are required',
      );
    }

    const fcmResult = await this.firebaseService.sendToTopic(topic, {
      title,
      body: message,
      imageUrl: image,
      data: dto.additional_data,
    });

    let savedNotification: FormattedNotification | undefined;
    if (UUID_REGEX.test(topic)) {
      const client = this.supabaseService.getAdminClient();
      const profileRes = await excludeSoftDeleted(
        client.from('profiles').select('id').eq('id', topic),
      ).maybeSingle();
      const profile = profileRes.data;
      const profileErr = profileRes.error;

      if (profileErr) {
        this.logger.warn(
          `Could not verify profile for receiver_uuid ${topic}: ${profileErr.message}`,
        );
      } else if (profile) {
        const metadata: Record<string, unknown> = {
          ...(dto.additional_data ?? {}),
          ...(image ? { image } : {}),
        };
        const rawType = dto.additional_data?.type;
        const type = this.normalizeType(
          typeof rawType === 'string' ? rawType : undefined,
        );
        savedNotification = await this.saveNotificationRecord(
          topic,
          title,
          message,
          type,
          metadata,
        );
      }
    }

    return {
      success: true,
      message: 'Notification sent successfully',
      data: {
        ...fcmResult,
        ...(savedNotification ? { notification: savedNotification } : {}),
      },
    };
  }

  // ─── 2. POST /notifications/send-test (Public Test Push) ────────────────────

  async sendTestNotification() {
    if (!this.firebaseService) {
      throw new InternalServerErrorException('FirebaseService is unavailable');
    }

    const result = await this.firebaseService.sendToTopic('test', {
      title: 'Test Notification',
      body: 'This is a test notification from ChashiBhai Backend!',
      data: {
        type: 'alert',
        test: 'true',
        timestamp: new Date().toISOString(),
      },
    });

    return {
      success: true,
      message: 'Test notification sent successfully',
      data: result,
    };
  }

  // ─── 3. POST /notifications/fcm-token (Register & Subscribe Topics) ────────

  async registerToken(
    authUserId: string,
    dto: RegisterFcmTokenDto,
    authRole?: string,
  ) {
    const targetUserId = dto.userId?.trim() || authUserId;

    if (targetUserId !== authUserId && authRole?.toLowerCase() !== 'admin') {
      throw new ForbiddenException(
        'Access denied: You can only register FCM tokens for your own account',
      );
    }

    const client = this.supabaseService.getAdminClient();
    const profileRes = await excludeSoftDeleted(
      client
        .from('profiles')
        .select('id, role, district, fcm_token')
        .eq('id', targetUserId),
    ).maybeSingle();
    const profile = profileRes.data as ProfileRow | null;
    const profileErr = profileRes.error as PostgrestErrorLike | null;

    if (profileErr) {
      this.logger.error(
        `Failed to fetch profile for ${targetUserId}: ${profileErr.message}`,
      );
      throw new InternalServerErrorException('Failed to fetch user profile');
    }

    if (!profile) {
      throw new NotFoundException(`User with ID "${targetUserId}" not found`);
    }

    const trimmedToken = dto.token?.trim();
    let tokensToSubscribe: string[];

    if (trimmedToken) {
      const now = new Date().toISOString();

      const upsertRes = await client.from('fcm_tokens').upsert(
        {
          user_id: targetUserId,
          token: trimmedToken,
          device_type: dto.deviceType ?? null,
          updated_at: now,
          deleted_at: null,
          deleted_by: null,
        },
        { onConflict: 'token' },
      );
      const upsertErr = upsertRes.error as PostgrestErrorLike | null;

      if (upsertErr) {
        if (this.isMissingTableError(upsertErr)) {
          this.logger.warn(
            'fcm_tokens table not found; storing token only in profiles.fcm_token. Please apply the fcm_tokens migration.',
          );
        } else {
          this.logger.error(`Failed to upsert FCM token: ${upsertErr.message}`);
          throw new InternalServerErrorException(
            'Failed to register FCM token',
          );
        }
      }

      const profileUpdateRes = await client
        .from('profiles')
        .update({ fcm_token: trimmedToken, updated_at: now })
        .eq('id', targetUserId);
      const profileUpdateErr =
        profileUpdateRes.error as PostgrestErrorLike | null;

      if (profileUpdateErr) {
        this.logger.error(
          `Failed to update profiles.fcm_token: ${profileUpdateErr.message}`,
        );
        throw new InternalServerErrorException('Failed to register FCM token');
      }

      tokensToSubscribe = [trimmedToken];
    } else {
      tokensToSubscribe = await this.getStoredTokens(
        targetUserId,
        profile.fcm_token ?? null,
      );

      if (tokensToSubscribe.length === 0) {
        throw new BadRequestException(
          'No FCM token provided and no existing FCM tokens found for this user',
        );
      }
    }

    const topics = this.buildAutoTopics(targetUserId, profile, dto.topics);

    if (!this.firebaseService?.isConfigured()) {
      this.logger.warn(
        `Firebase not configured; skipping topic subscription for user ${targetUserId}`,
      );
      return {
        success: true,
        message: trimmedToken
          ? 'FCM token registered (Firebase not configured; topic subscription skipped)'
          : 'Topic subscription skipped (Firebase not configured)',
        data: {
          userId: targetUserId,
          tokenRegistered: Boolean(trimmedToken),
          tokenCount: tokensToSubscribe.length,
          topics,
          subscriptions: [],
          firebaseConfigured: false,
        },
      };
    }

    const subscriptions = await Promise.all(
      topics.map((topic) =>
        this.firebaseService!.subscribeToTopic(tokensToSubscribe, topic),
      ),
    );

    return {
      success: true,
      message: trimmedToken
        ? 'FCM token registered and subscribed to topics successfully'
        : 'Topic subscriptions updated for all existing tokens',
      data: {
        userId: targetUserId,
        tokenRegistered: Boolean(trimmedToken),
        tokenCount: tokensToSubscribe.length,
        topics,
        subscriptions,
      },
    };
  }

  // ─── 4. GET /notifications (History for Logged-in User) ────────────────────

  async getMyNotifications(userId: string) {
    const client = this.supabaseService.getAdminClient();

    const res = await excludeSoftDeleted(
      client.from('notifications').select('*').eq('user_id', userId),
    ).order('created_at', { ascending: false });
    const rows = res.data as NotificationRow[] | null;

    if (res.error) {
      this.logger.error(
        `Failed to list notifications for ${userId}`,
        res.error,
      );
      throw new InternalServerErrorException(
        'Failed to retrieve notifications',
      );
    }

    return {
      success: true,
      data: (rows || []).map((row) => this.formatNotification(row)),
    };
  }

  // ─── 5. PATCH /notifications/:id/read (Mark Notification as Read) ───────────

  async markAsRead(id: string, userId: string): Promise<FormattedNotification> {
    const client = this.supabaseService.getAdminClient();

    const notifRes = await excludeSoftDeleted(
      client.from('notifications').select('*').eq('id', id),
    ).single();
    const notification = notifRes.data as NotificationRow | null;

    if (notifRes.error || !notification) {
      throw new NotFoundException(`Notification with ID "${id}" not found`);
    }

    if (notification.user_id !== userId) {
      throw new ForbiddenException(
        'Access denied: You do not own this notification',
      );
    }

    const updateRes = await excludeSoftDeleted(
      client.from('notifications').update({ is_read: true }).eq('id', id),
    )
      .select('*')
      .single();
    const updated = updateRes.data as NotificationRow | null;

    if (updateRes.error || !updated) {
      this.logger.error(
        `Failed to mark notification ${id} as read`,
        updateRes.error,
      );
      throw new InternalServerErrorException('Failed to update notification');
    }

    return this.formatNotification(updated);
  }

  // ─── 6. DELETE /notifications/:id (Soft-Delete Notification) ────────────────

  async remove(
    id: string,
    userId: string,
    userRole?: string,
  ): Promise<{ success: boolean; message: string }> {
    const client = this.supabaseService.getAdminClient();

    const notifRes = await excludeSoftDeleted(
      client.from('notifications').select('*').eq('id', id),
    ).single();
    const notification = notifRes.data as NotificationRow | null;

    if (notifRes.error || !notification) {
      throw new NotFoundException(`Notification with ID "${id}" not found`);
    }

    const isOwner = notification.user_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Access denied: You do not own this notification',
      );
    }

    const { error: deleteErr } = await excludeSoftDeleted(
      client
        .from('notifications')
        .update(buildSoftDeletePayload(userId, { table: 'notifications' }))
        .eq('id', id),
    );

    if (deleteErr) {
      this.logger.error(`Failed to soft-delete notification ${id}`, deleteErr);
      throw new InternalServerErrorException('Failed to delete notification');
    }

    return {
      success: true,
      message: 'Notification deleted successfully',
    };
  }

  // ─── 7. DELETE /notifications/fcm-token (Soft-Delete FCM Token) ─────────────

  async removeFcmToken(
    userId: string,
    token: string,
    userRole?: string,
  ): Promise<{ success: boolean; message: string }> {
    const trimmedToken = token?.trim();
    if (!trimmedToken) {
      throw new BadRequestException('FCM token is required');
    }

    const client = this.supabaseService.getAdminClient();

    const tokenRes = await excludeSoftDeleted(
      client
        .from('fcm_tokens')
        .select('id, user_id, token')
        .eq('token', trimmedToken),
    ).maybeSingle();
    const existing = tokenRes.data as {
      id: string;
      user_id: string;
      token: string;
    } | null;

    if (tokenRes.error || !existing) {
      throw new NotFoundException('FCM token not found');
    }

    const isOwner = existing.user_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Access denied: You can only remove your own FCM tokens',
      );
    }

    const { error: deleteErr } = await excludeSoftDeleted(
      client
        .from('fcm_tokens')
        .update(buildSoftDeletePayload(userId, { table: 'fcm_tokens' }))
        .eq('id', existing.id),
    );

    if (deleteErr) {
      this.logger.error(`Failed to soft-delete FCM token`, deleteErr);
      throw new InternalServerErrorException('Failed to delete FCM token');
    }

    return {
      success: true,
      message: 'FCM token removed successfully',
    };
  }

  // ─── Internal Notification Dispatch (Used by Domain Modules) ────────────────

  async send(
    userId: string,
    payload: {
      title: string;
      message: string;
      type?: NotificationType | string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<FormattedNotification> {
    const title = payload.title?.trim();
    const message = payload.message?.trim();
    const type = this.normalizeType(payload.type);
    const metadata = payload.metadata ?? {};

    if (!title || !message) {
      throw new BadRequestException(
        'Notification title and message are required',
      );
    }

    const formatted = await this.saveNotificationRecord(
      userId,
      title,
      message,
      type,
      metadata,
    );

    if (this.firebaseService?.isConfigured()) {
      try {
        const tokens = await this.getStoredTokens(userId);
        if (tokens.length === 1) {
          await this.firebaseService.sendToToken(tokens[0], {
            title,
            body: message,
            data: metadata,
          });
        } else if (tokens.length > 1) {
          await this.firebaseService.sendToTokens(tokens, {
            title,
            body: message,
            data: metadata,
          });
        }
      } catch (e: unknown) {
        const errMsg = e instanceof Error ? e.message : String(e);
        this.logger.warn(
          `Failed to dispatch FCM push for user ${userId}: ${errMsg}`,
        );
      }
    }

    return formatted;
  }

  /**
   * Backwards-compatible alias for existing modules
   * (e.g. OrdersService, DemandsService, GroupsService, ReviewsService, WalletService, EscrowService, BidsService, AdminService)
   */
  async sendNotification(
    userId: string,
    title: string,
    message: string,
    dataOrType?: string | Record<string, unknown>,
    metadata?: Record<string, unknown>,
  ) {
    let type = 'alert';
    let meta: Record<string, unknown> = metadata ?? {};

    if (typeof dataOrType === 'string') {
      type = dataOrType;
    } else if (typeof dataOrType === 'object' && dataOrType !== null) {
      meta = dataOrType;
      if (typeof dataOrType.type === 'string') {
        type = dataOrType.type;
      }
    }

    return this.send(userId, {
      title,
      message,
      type,
      metadata: meta,
    });
  }
}

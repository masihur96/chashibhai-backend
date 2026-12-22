import {
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
} from 'firebase-admin/app';
import { getMessaging, Notification } from 'firebase-admin/messaging';

export interface FcmPayload {
  title: string;
  body: string;
  data?: Record<string, any>;
  imageUrl?: string;
}

@Injectable()
export class FirebaseService implements OnModuleInit {
  private readonly logger = new Logger(FirebaseService.name);
  private configured = false;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    this.initializeFirebase();
  }

  private initializeFirebase() {
    if (getApps().length > 0) {
      this.configured = true;
      return;
    }

    const serviceAccountJson = this.configService.get<string>(
      'FIREBASE_SERVICE_ACCOUNT_JSON',
    );
    const projectId = this.configService.get<string>('FIREBASE_PROJECT_ID');
    const clientEmail = this.configService.get<string>('FIREBASE_CLIENT_EMAIL');
    const privateKey = this.configService.get<string>('FIREBASE_PRIVATE_KEY');
    const googleAppCreds = this.configService.get<string>(
      'GOOGLE_APPLICATION_CREDENTIALS',
    );

    try {
      if (serviceAccountJson) {
        const parsed = JSON.parse(serviceAccountJson);
        if (parsed.private_key && typeof parsed.private_key === 'string') {
          parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
        }
        initializeApp({
          credential: cert(parsed),
        });
        this.configured = true;
        this.logger.log(
          'Firebase Admin SDK initialized via FIREBASE_SERVICE_ACCOUNT_JSON',
        );
        return;
      }

      if (projectId && clientEmail && privateKey) {
        initializeApp({
          credential: cert({
            projectId,
            clientEmail,
            privateKey: privateKey.replace(/\\n/g, '\n'),
          }),
        });
        this.configured = true;
        this.logger.log(
          `Firebase Admin SDK initialized for project [${projectId}]`,
        );
        return;
      }

      if (googleAppCreds) {
        initializeApp({
          credential: applicationDefault(),
        });
        this.configured = true;
        this.logger.log(
          'Firebase Admin SDK initialized via GOOGLE_APPLICATION_CREDENTIALS',
        );
        return;
      }

      this.logger.warn(
        'Firebase credentials not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) to enable FCM.',
      );
    } catch (error: any) {
      this.logger.error(
        `Failed to initialize Firebase Admin SDK: ${error.message}`,
      );
      this.configured = false;
    }
  }

  isConfigured(): boolean {
    return this.configured && getApps().length > 0;
  }

  private ensureConfigured() {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(
        'Firebase is not configured. Please set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) in your environment.',
      );
    }
  }

  private stringifyData(
    data?: Record<string, any>,
  ): Record<string, string> | undefined {
    if (!data || Object.keys(data).length === 0) return undefined;
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined || value === null) continue;
      result[key] =
        typeof value === 'string' ? value : JSON.stringify(value);
    }
    return Object.keys(result).length > 0 ? result : undefined;
  }

  private buildNotification(payload: FcmPayload): Notification {
    return {
      title: payload.title,
      body: payload.body,
      ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}),
    };
  }

  async subscribeToTopic(tokens: string[], topic: string) {
    this.ensureConfigured();
    const response = await getMessaging().subscribeToTopic(tokens, topic);
    return {
      topic,
      successCount: response.successCount,
      failureCount: response.failureCount,
      errors: response.errors.map((e) => ({
        index: e.index,
        code: e.error.code,
        message: e.error.message,
      })),
    };
  }

  async unsubscribeFromTopic(tokens: string[], topic: string) {
    this.ensureConfigured();
    const response = await getMessaging().unsubscribeFromTopic(tokens, topic);
    return {
      topic,
      successCount: response.successCount,
      failureCount: response.failureCount,
      errors: response.errors.map((e) => ({
        index: e.index,
        code: e.error.code,
        message: e.error.message,
      })),
    };
  }

  async sendToToken(token: string, payload: FcmPayload) {
    this.ensureConfigured();
    const messageId = await getMessaging().send({
      token,
      notification: this.buildNotification(payload),
      data: this.stringifyData(payload.data),
    });
    return { messageId, target: 'token' };
  }

  async sendToTokens(tokens: string[], payload: FcmPayload) {
    this.ensureConfigured();
    const response = await getMessaging().sendEachForMulticast({
      tokens,
      notification: this.buildNotification(payload),
      data: this.stringifyData(payload.data),
    });
    return {
      target: 'tokens',
      successCount: response.successCount,
      failureCount: response.failureCount,
      responses: response.responses.map((r, index) => ({
        index,
        success: r.success,
        messageId: r.messageId,
        error: r.error
          ? { code: r.error.code, message: r.error.message }
          : undefined,
      })),
    };
  }

  async sendToTopic(topic: string, payload: FcmPayload) {
    this.ensureConfigured();
    const messageId = await getMessaging().send({
      topic,
      notification: this.buildNotification(payload),
      data: this.stringifyData(payload.data),
    });
    return { messageId, target: 'topic', topic };
  }
}

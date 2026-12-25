import { existsSync, readFileSync } from 'fs';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
  ServiceAccount,
} from 'firebase-admin/app';
import { getMessaging, Notification } from 'firebase-admin/messaging';

export interface FcmPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  imageUrl?: string;
}

interface RawServiceAccount extends ServiceAccount {
  private_key?: string;
}

interface FirebaseErrorLike {
  code?: string;
  message?: string;
  stack?: string;
  errorInfo?: { code?: string };
}

@Injectable()
export class FirebaseService implements OnModuleInit {
  private readonly logger = new Logger(FirebaseService.name);
  private configured = false;
  private initError?: string;

  constructor(@Optional() private readonly configService?: ConfigService) {}

  onModuleInit() {
    this.initializeFirebase();
  }

  private getEnvValue(key: string): string | undefined {
    const value = this.configService?.get<string>(key) ?? process.env[key];
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private stripOuterQuotes(value: string): string {
    const trimmed = value.trim();
    if (
      trimmed.length >= 2 &&
      ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ) {
      return trimmed.slice(1, -1);
    }
    return value.replace(/^[ \t]+|[ \t]+$/g, '');
  }

  private normalizePrivateKey(rawKey: string): string {
    return this.stripOuterQuotes(rawKey)
      .replace(/\\\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\r\n/g, '\n');
  }

  private escapeControlNewlinesInJsonStrings(input: string): string {
    let result = '';
    let inString = false;
    let escaped = false;

    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (inString) {
        if (escaped) {
          result += ch;
          escaped = false;
        } else if (ch === '\\') {
          result += ch;
          escaped = true;
        } else if (ch === '"') {
          result += ch;
          inString = false;
        } else if (ch === '\n') {
          result += '\\n';
        } else if (ch === '\r') {
          continue;
        } else {
          result += ch;
        }
      } else {
        if (ch === '"') {
          inString = true;
        }
        result += ch;
      }
    }

    return result;
  }

  private tryParseJsonObject(raw: string): RawServiceAccount | null {
    const tryParse = (candidate: string): RawServiceAccount | null => {
      try {
        const parsed: unknown = JSON.parse(candidate);
        if (typeof parsed === 'string') {
          const inner: unknown = JSON.parse(parsed);
          if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
            return inner;
          }
          return null;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed;
        }
        return null;
      } catch {
        return null;
      }
    };

    return (
      tryParse(raw) ?? tryParse(this.escapeControlNewlinesInJsonStrings(raw))
    );
  }

  private parseServiceAccountJson(rawValue: string): RawServiceAccount {
    const unquoted = this.stripOuterQuotes(rawValue);

    let parsed: RawServiceAccount | null = null;
    if (
      unquoted.length > 0 &&
      unquoted.length < 1024 &&
      !unquoted.startsWith('{') &&
      existsSync(unquoted)
    ) {
      const fileContents = readFileSync(unquoted, 'utf8');
      parsed = this.tryParseJsonObject(fileContents);
    }

    if (!parsed) {
      parsed =
        this.tryParseJsonObject(rawValue) ?? this.tryParseJsonObject(unquoted);
    }

    if (!parsed && !/^[\s{[]/.test(unquoted)) {
      const decoded = Buffer.from(unquoted, 'base64').toString('utf8');
      parsed = this.tryParseJsonObject(decoded);
    }

    if (!parsed) {
      throw new Error(
        'Invalid FIREBASE_SERVICE_ACCOUNT_JSON: expected valid JSON, base64-encoded JSON, or a readable JSON file path',
      );
    }

    if (typeof parsed.private_key === 'string') {
      parsed.private_key = this.normalizePrivateKey(parsed.private_key);
    }
    if (typeof parsed.privateKey === 'string') {
      parsed.privateKey = this.normalizePrivateKey(parsed.privateKey);
    }

    return parsed;
  }

  private initializeFirebase() {
    this.initError = undefined;

    if (getApps().length > 0) {
      this.configured = true;
      return;
    }

    const serviceAccountJson = this.getEnvValue(
      'FIREBASE_SERVICE_ACCOUNT_JSON',
    );
    const projectIdRaw = this.getEnvValue('FIREBASE_PROJECT_ID');
    const clientEmailRaw = this.getEnvValue('FIREBASE_CLIENT_EMAIL');
    const privateKeyRaw = this.getEnvValue('FIREBASE_PRIVATE_KEY');
    const googleAppCredsRaw = this.getEnvValue(
      'GOOGLE_APPLICATION_CREDENTIALS',
    );

    try {
      if (serviceAccountJson) {
        const parsed = this.parseServiceAccountJson(serviceAccountJson);
        initializeApp({
          credential: cert(parsed),
        });
        this.configured = true;
        this.logger.log(
          'Firebase Admin SDK initialized via FIREBASE_SERVICE_ACCOUNT_JSON',
        );
        return;
      }

      if (projectIdRaw && clientEmailRaw && privateKeyRaw) {
        const projectId = this.stripOuterQuotes(projectIdRaw).trim();
        const clientEmail = this.stripOuterQuotes(clientEmailRaw).trim();
        const privateKey = this.normalizePrivateKey(privateKeyRaw);

        initializeApp({
          credential: cert({
            projectId,
            clientEmail,
            privateKey,
          }),
        });
        this.configured = true;
        this.logger.log(
          `Firebase Admin SDK initialized for project [${projectId}]`,
        );
        return;
      }

      if (googleAppCredsRaw) {
        const credsPath = this.stripOuterQuotes(googleAppCredsRaw);
        initializeApp({
          credential: existsSync(credsPath)
            ? cert(credsPath)
            : applicationDefault(),
        });
        this.configured = true;
        this.logger.log(
          'Firebase Admin SDK initialized via GOOGLE_APPLICATION_CREDENTIALS',
        );
        return;
      }

      const missingIndividual = [
        !projectIdRaw ? 'FIREBASE_PROJECT_ID' : null,
        !clientEmailRaw ? 'FIREBASE_CLIENT_EMAIL' : null,
        !privateKeyRaw ? 'FIREBASE_PRIVATE_KEY' : null,
      ].filter((v): v is string => v !== null);

      if (missingIndividual.length > 0 && missingIndividual.length < 3) {
        this.initError = `Missing environment variable(s): ${missingIndividual.join(', ')}`;
      }

      this.logger.warn(
        'Firebase credentials not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) to enable FCM.',
      );
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.initError = msg;
      this.logger.error(`Failed to initialize Firebase Admin SDK: ${msg}`);
      this.configured = false;
    }
  }

  isConfigured(): boolean {
    return this.configured && getApps().length > 0;
  }

  private ensureConfigured() {
    if (!this.isConfigured()) {
      if (this.initError) {
        throw new ServiceUnavailableException(
          `Firebase is not configured (${this.initError}). Please verify FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) in your environment.`,
        );
      }
      throw new ServiceUnavailableException(
        'Firebase is not configured. Please set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) in your environment.',
      );
    }
  }

  private handleFcmError(error: unknown, context: string): never {
    const err = error as FirebaseErrorLike | undefined;
    const code = err?.code ?? err?.errorInfo?.code;
    const message = err?.message ?? 'Firebase Cloud Messaging error';
    this.logger.error(`${context}: ${message}`, err?.stack);

    if (
      code === 'messaging/invalid-argument' ||
      code === 'messaging/invalid-registration-token'
    ) {
      throw new BadRequestException(message);
    }

    throw new InternalServerErrorException(message);
  }

  private stringifyData(
    data?: Record<string, unknown>,
  ): Record<string, string> | undefined {
    if (!data || Object.keys(data).length === 0) return undefined;
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined || value === null) continue;
      result[key] = typeof value === 'string' ? value : JSON.stringify(value);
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
    try {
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
    } catch (error: unknown) {
      this.handleFcmError(
        error,
        `Failed to subscribe tokens to topic "${topic}"`,
      );
    }
  }

  async unsubscribeFromTopic(tokens: string[], topic: string) {
    this.ensureConfigured();
    try {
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
    } catch (error: unknown) {
      this.handleFcmError(
        error,
        `Failed to unsubscribe tokens from topic "${topic}"`,
      );
    }
  }

  async sendToToken(token: string, payload: FcmPayload) {
    this.ensureConfigured();
    try {
      const messageId = await getMessaging().send({
        token,
        notification: this.buildNotification(payload),
        data: this.stringifyData(payload.data),
      });
      return { messageId, target: 'token' };
    } catch (error: unknown) {
      this.handleFcmError(error, 'Failed to send FCM message to token');
    }
  }

  async sendToTokens(tokens: string[], payload: FcmPayload) {
    this.ensureConfigured();
    try {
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
    } catch (error: unknown) {
      this.handleFcmError(error, 'Failed to send multicast FCM message');
    }
  }

  async sendToTopic(topic: string, payload: FcmPayload) {
    this.ensureConfigured();
    try {
      const messageId = await getMessaging().send({
        topic,
        notification: this.buildNotification(payload),
        data: this.stringifyData(payload.data),
      });
      return { messageId, target: 'topic', topic };
    } catch (error: unknown) {
      this.handleFcmError(
        error,
        `Failed to send FCM message to topic "${topic}"`,
      );
    }
  }
}

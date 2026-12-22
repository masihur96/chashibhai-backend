import {
  IsArray,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegisterFcmTokenDto {
  @ApiProperty({
    description: 'Firebase Cloud Messaging (FCM) device registration token',
    example: 'dK9xYz...fcm-device-token',
  })
  @IsNotEmpty()
  @IsString()
  token!: string;
}

export class TopicSubscriptionDto {
  @ApiPropertyOptional({
    description:
      'Firebase topic name (defaults to the userId if omitted). Allowed characters: a-z, A-Z, 0-9, -, _, ., ~, %',
    example: 'user-uuid',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(/^[a-zA-Z0-9\-_.~%]+$/, {
    message:
      'Topic may only contain letters, numbers, and - _ . ~ % characters',
  })
  topic?: string;

  @ApiPropertyOptional({
    description:
      'Target user UUID (defaults to authenticated user). Used as the topic name when topic is omitted, and to look up fcm_token when token/tokens are omitted.',
    example: 'user-uuid',
  })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({
    description:
      'Single FCM device token. If omitted (along with tokens), the user stored fcm_token is used.',
    example: 'dK9xYz...fcm-device-token',
  })
  @IsOptional()
  @IsString()
  token?: string;

  @ApiPropertyOptional({
    description: 'List of FCM device tokens to subscribe/unsubscribe',
    type: [String],
    example: ['fcm-token-1', 'fcm-token-2'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tokens?: string[];
}

export class SendFirebaseNotificationDto {
  @ApiProperty({
    description: 'Push notification title',
    example: 'Fresh Harvest Available 🌾',
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(150)
  title!: string;

  @ApiProperty({
    description: 'Push notification body message',
    example: 'New Boro Rice batch is now live in Bogura district.',
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(1000)
  body!: string;

  @ApiPropertyOptional({
    description: 'Target Firebase topic name (e.g. "market-alerts")',
    example: 'market-alerts',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9\-_.~%]+$/, {
    message:
      'Topic may only contain letters, numbers, and - _ . ~ % characters',
  })
  topic?: string;

  @ApiPropertyOptional({
    description: 'Target single FCM device token',
    example: 'dK9xYz...fcm-device-token',
  })
  @IsOptional()
  @IsString()
  token?: string;

  @ApiPropertyOptional({
    description: 'Target multiple FCM device tokens',
    type: [String],
    example: ['fcm-token-1', 'fcm-token-2'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tokens?: string[];

  @ApiPropertyOptional({
    description:
      'Target user UUID (looks up fcm_token from profiles table in database)',
    example: 'user-uuid',
  })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Optional image URL to display in the push notification',
    example: 'https://example.com/banner.jpg',
  })
  @IsOptional()
  @IsString()
  imageUrl?: string;

  @ApiPropertyOptional({
    description:
      'Optional custom key-value payload (non-string values are JSON-stringified for FCM)',
    example: { type: 'promo', productId: 'prod-123' },
  })
  @IsOptional()
  @IsObject()
  data?: Record<string, any>;
}

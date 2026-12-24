import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum NotificationType {
  ORDER = 'order',
  PAYMENT = 'payment',
  ALERT = 'alert',
  PROMO = 'promo',
}

export class SendNotificationDto {
  @ApiProperty({
    description: 'Target user UUID or Firebase topic name',
    example: 'user-uuid-or-topic-name',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsNotEmpty()
  @IsString()
  @MaxLength(200)
  @Matches(/^[a-zA-Z0-9\-_.~%]+$/, {
    message:
      'receiver_uuid may only contain letters, numbers, and - _ . ~ % characters',
  })
  receiver_uuid!: string;

  @ApiProperty({
    description: 'Notification title',
    example: 'Notification Title',
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(150)
  title!: string;

  @ApiProperty({
    description: 'Notification body message',
    example: 'Notification Body Message',
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(1000)
  message!: string;

  @ApiPropertyOptional({
    description:
      'Optional custom key-value payload included in FCM data and stored in notification metadata',
    example: { path: '/home', uuid: '123' },
  })
  @IsOptional()
  @IsObject()
  additional_data?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Optional image URL to display in the push notification',
    example: 'https://example.com/image.png',
  })
  @IsOptional()
  @IsString()
  image?: string;
}

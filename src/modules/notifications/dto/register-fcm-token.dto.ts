import {
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export enum DeviceType {
  ANDROID = 'android',
  IOS = 'ios',
  WEB = 'web',
}

export class RegisterFcmTokenDto {
  @ApiPropertyOptional({
    description: 'Optional if token already registered',
    example: 'fcm_registration_token_here',
  })
  @IsOptional()
  @IsString()
  token?: string;

  @ApiPropertyOptional({
    description: 'Device platform type',
    enum: DeviceType,
    example: DeviceType.ANDROID,
  })
  @IsOptional()
  @IsString()
  @IsIn(['android', 'ios', 'web'])
  deviceType?: DeviceType | string;

  @ApiPropertyOptional({
    description: 'Explicit user ID to subscribe (defaults to logged-in user)',
    example: 'user-uuid',
  })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({
    description:
      'Additional custom Firebase topics to subscribe to (userId, role, district, and "all" are subscribed automatically)',
    type: [String],
    example: ['market-alerts', 'rice-bids'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  @Matches(/^[a-zA-Z0-9\-_.~%]+$/, {
    each: true,
    message:
      'Each topic may only contain letters, numbers, and - _ . ~ % characters',
  })
  topics?: string[];
}

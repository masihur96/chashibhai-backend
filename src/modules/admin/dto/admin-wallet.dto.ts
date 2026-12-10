import {
  IsOptional,
  IsString,
  IsInt,
  Min,
  Max,
  IsIn,
  IsNotEmpty,
  MaxLength,
  IsUUID,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AdminWalletRequestFilterDto {
  @ApiPropertyOptional({
    description: 'Filter by request type',
    enum: ['deposit', 'withdrawal', 'all'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['deposit', 'withdrawal', 'all'])
  type?: string;

  @ApiPropertyOptional({
    description: 'Filter by status',
    enum: ['pending', 'approved', 'rejected', 'all'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['pending', 'approved', 'rejected', 'all'])
  status?: string;

  @ApiPropertyOptional({
    description: 'Filter by user UUID',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Search by transaction ID or account number',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Page number', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Items per page', default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class VerifyWalletRequestDto {
  @ApiProperty({
    description: 'Verification decision',
    enum: ['approved', 'rejected'],
    example: 'approved',
  })
  @IsNotEmpty()
  @IsString()
  @IsIn(['approved', 'rejected'])
  status!: 'approved' | 'rejected';

  @ApiPropertyOptional({
    description:
      'External payout/payment transaction ID (e.g. set when disbursing a withdrawal or confirming a deposit)',
    example: 'BKASH-PAYOUT-12345',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  transactionId?: string;

  @ApiPropertyOptional({
    description: 'Admin verification or rejection note',
    example: 'Verified with bKash statement.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminNote?: string;
}

export class AdminWalletFilterDto {
  @ApiPropertyOptional({
    description: 'Filter by wallet status',
    enum: ['active', 'frozen', 'all'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['active', 'frozen', 'all'])
  status?: string;

  @ApiPropertyOptional({ description: 'Page number', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Items per page', default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

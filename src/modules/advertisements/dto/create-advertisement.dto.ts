import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsIn,
  IsUUID,
  IsUrl,
  IsBoolean,
  IsInt,
  Min,
  IsDateString,
  MaxLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum AdvertisementType {
  PRODUCT = 'product',
  DEMAND = 'demand',
}

export const emptyToUndefined = ({ value }: { value: unknown }) => {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
};

export const normalizeAdType = ({ value }: { value: unknown }) => {
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
};

export const parseOptionalBoolean = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return value;
};

export class CreateAdvertisementDto {
  @ApiPropertyOptional({
    description: 'Optional advertisement title or headline',
    example: 'Fresh Boro Rice Harvest Offer',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiProperty({
    description: 'Target entity type for this advertisement banner',
    enum: AdvertisementType,
    example: AdvertisementType.PRODUCT,
  })
  @Transform(normalizeAdType)
  @IsNotEmpty()
  @IsIn([AdvertisementType.PRODUCT, AdvertisementType.DEMAND])
  type!: AdvertisementType;

  @ApiPropertyOptional({
    description: 'Product UUID (required when type is "product")',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({
    description: 'Alias for productId (snake_case)',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsUUID()
  product_id?: string;

  @ApiPropertyOptional({
    description: 'Demand UUID (required when type is "demand")',
    example: '223e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsUUID()
  demandId?: string;

  @ApiPropertyOptional({
    description: 'Alias for demandId (snake_case)',
    example: '223e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsUUID()
  demand_id?: string;

  @ApiPropertyOptional({
    description:
      'Pre-uploaded banner image URL (required if no banner image file is uploaded)',
    example:
      'https://xyz.supabase.co/storage/v1/object/public/advertisement-banners/banners/ad-1.jpg',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @IsUrl()
  bannerUrl?: string;

  @ApiPropertyOptional({
    description: 'Alias for bannerUrl (snake_case)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @IsUrl()
  banner_url?: string;

  @ApiPropertyOptional({
    description: 'Whether the banner is active (defaults to true)',
    default: true,
  })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Alias for isActive (snake_case)',
    default: true,
  })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  is_active?: boolean;

  @ApiPropertyOptional({
    description: 'Display sort order (lower numbers appear first)',
    default: 0,
    example: 0,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  displayOrder?: number;

  @ApiPropertyOptional({
    description: 'Alias for displayOrder (snake_case)',
    default: 0,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  display_order?: number;

  @ApiPropertyOptional({
    description: 'Optional schedule start timestamp (ISO 8601)',
    example: '2026-12-28T00:00:00Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Alias for startDate (snake_case)',
    example: '2026-12-28T00:00:00Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  start_date?: string;

  @ApiPropertyOptional({
    description: 'Optional schedule end timestamp (ISO 8601)',
    example: '2027-01-31T23:59:59Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    description: 'Alias for endDate (snake_case)',
    example: '2027-01-31T23:59:59Z',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  end_date?: string;
}

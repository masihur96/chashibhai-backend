import {
  IsString,
  IsOptional,
  IsIn,
  IsUUID,
  IsUrl,
  IsBoolean,
  IsInt,
  Min,
  IsDateString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  AdvertisementType,
  emptyToUndefined,
  normalizeAdType,
  parseOptionalBoolean,
} from './create-advertisement.dto';

export class UpdateAdvertisementDto {
  @ApiPropertyOptional({
    description: 'Updated advertisement title (pass null to clear)',
    example: 'Updated Rice Harvest Banner',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(200)
  title?: string | null;

  @ApiPropertyOptional({
    description: 'Target entity type ("product" or "demand")',
    enum: AdvertisementType,
  })
  @IsOptional()
  @Transform(normalizeAdType)
  @IsIn([AdvertisementType.PRODUCT, AdvertisementType.DEMAND])
  type?: AdvertisementType;

  @ApiPropertyOptional({
    description: 'Product UUID (when type is "product")',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID()
  productId?: string | null;

  @ApiPropertyOptional({
    description: 'Alias for productId (snake_case)',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID()
  product_id?: string | null;

  @ApiPropertyOptional({
    description: 'Demand UUID (when type is "demand")',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID()
  demandId?: string | null;

  @ApiPropertyOptional({
    description: 'Alias for demandId (snake_case)',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID()
  demand_id?: string | null;

  @ApiPropertyOptional({
    description: 'Replacement banner image URL',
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
    description: 'Active status toggle',
  })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Alias for isActive (snake_case)',
  })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  is_active?: boolean;

  @ApiPropertyOptional({
    description: 'Display sort order (lower numbers appear first)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  displayOrder?: number;

  @ApiPropertyOptional({
    description: 'Alias for displayOrder (snake_case)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  display_order?: number;

  @ApiPropertyOptional({
    description: 'Schedule start timestamp (ISO 8601, pass null to clear)',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsDateString()
  startDate?: string | null;

  @ApiPropertyOptional({
    description: 'Alias for startDate (snake_case)',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsDateString()
  start_date?: string | null;

  @ApiPropertyOptional({
    description: 'Schedule end timestamp (ISO 8601, pass null to clear)',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsDateString()
  endDate?: string | null;

  @ApiPropertyOptional({
    description: 'Alias for endDate (snake_case)',
    nullable: true,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsDateString()
  end_date?: string | null;
}

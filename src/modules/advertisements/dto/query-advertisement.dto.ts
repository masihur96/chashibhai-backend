import {
  IsOptional,
  IsIn,
  IsInt,
  Min,
  Max,
  IsBoolean,
  IsString,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  AdvertisementType,
  normalizeAdType,
  parseOptionalBoolean,
} from './create-advertisement.dto';

export class QueryAdvertisementDto {
  @ApiPropertyOptional({
    description: 'Filter banners by target type',
    enum: AdvertisementType,
    example: AdvertisementType.PRODUCT,
  })
  @IsOptional()
  @Transform(normalizeAdType)
  @IsIn([AdvertisementType.PRODUCT, AdvertisementType.DEMAND])
  type?: AdvertisementType;

  @ApiPropertyOptional({
    description: 'Page number (starts from 1)',
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Items per page',
    default: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class AdminQueryAdvertisementDto extends QueryAdvertisementDto {
  @ApiPropertyOptional({
    description: 'Filter by active status',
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
    description: 'Search by advertisement title',
    example: 'Rice',
  })
  @IsOptional()
  @IsString()
  search?: string;
}

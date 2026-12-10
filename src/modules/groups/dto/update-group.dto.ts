import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsOptional,
  IsDateString,
  IsUrl,
  ValidateIf,
  MaxLength,
  Min,
  IsIn,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateGroupDto {
  @ApiPropertyOptional({
    description: 'Name of the buying group',
    example: 'Dhaka Potato Bulk Buy',
  })
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description: 'Name of the product to purchase in bulk',
    example: 'Potatoes (Diamant)',
  })
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  @MaxLength(120)
  productName?: string;

  @ApiPropertyOptional({
    description: 'Alias for productName (snake_case)',
    example: 'Potatoes (Diamant)',
  })
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  @MaxLength(120)
  product_name?: string;

  @ApiPropertyOptional({
    description: 'Product category',
    example: 'vegetables',
  })
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  category?: string;

  @ApiPropertyOptional({
    description: 'Target bulk quantity to gather (e.g. KG)',
    example: 1000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  @Min(1)
  targetQuantity?: number;

  @ApiPropertyOptional({
    description: 'Alias for targetQuantity (snake_case)',
    example: 1000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  @Min(1)
  target_quantity?: number;

  @ApiPropertyOptional({
    description: 'Offered price per KG (BDT)',
    example: 25.0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  pricePerKg?: number;

  @ApiPropertyOptional({
    description: 'Alias for pricePerKg (snake_case)',
    example: 25.0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  price_per_kg?: number;

  @ApiPropertyOptional({
    description: 'Bulk delivery location',
    example: 'Mirpur-10, Dhaka',
  })
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  deliveryLocation?: string;

  @ApiPropertyOptional({
    description: 'Alias for deliveryLocation (snake_case)',
    example: 'Mirpur-10, Dhaka',
  })
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  delivery_location?: string;

  @ApiPropertyOptional({
    description: 'Group expiry date (ISO format)',
    example: '2026-12-01T18:00:00.000Z',
  })
  @IsOptional()
  @IsDateString()
  expiryDate?: string;

  @ApiPropertyOptional({
    description: 'Alias for expiryDate (snake_case)',
    example: '2026-12-01T18:00:00.000Z',
  })
  @IsOptional()
  @IsDateString()
  expiry_date?: string;

  @ApiPropertyOptional({
    description: 'Group status',
    enum: ['open', 'active', 'fulfilled', 'cancelled'],
    example: 'open',
  })
  @IsOptional()
  @IsString()
  @IsIn(['open', 'active', 'fulfilled', 'cancelled'])
  status?: string;

  @ApiPropertyOptional({
    description: 'Public URL for the buying group avatar / image',
    example: 'https://cdn.example.com/groups/potato-group.jpg',
  })
  @IsOptional()
  @ValidateIf((o: UpdateGroupDto) => !!o.groupImage)
  @IsString()
  @IsUrl()
  groupImage?: string | null;

  @ApiPropertyOptional({
    description: 'Alias for groupImage (snake_case)',
    example: 'https://cdn.example.com/groups/potato-group.jpg',
  })
  @IsOptional()
  @ValidateIf((o: UpdateGroupDto) => !!o.group_image)
  @IsString()
  @IsUrl()
  group_image?: string | null;
}

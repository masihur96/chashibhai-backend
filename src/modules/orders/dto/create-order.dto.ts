import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsPositive, IsUUID } from 'class-validator';

export class CreateOrderDto {
  @ApiPropertyOptional({
    description: 'Product (supply) UUID to order',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({
    description: 'Alias for productId (supply_id)',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @IsUUID()
  supplyId?: string;

  @ApiPropertyOptional({
    description: 'Order quantity (defaults to 1)',
    example: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  quantity?: number;

  @ApiPropertyOptional({
    description: 'Unit price override (defaults to product minimum_price)',
    example: 120,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  finalPrice?: number;
}

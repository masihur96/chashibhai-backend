import { IsOptional, IsString, IsInt, Min, Max, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryOrderDto {
  @ApiPropertyOptional({
    description: 'Filter by order status',
    enum: [
      'confirmed',
      'dispatched',
      'delivered',
      'completed',
      'cancelled',
      'rejected',
      'disputed',
      'all',
    ],
    example: 'confirmed',
  })
  @IsOptional()
  @IsString()
  @IsIn([
    'confirmed',
    'dispatched',
    'delivered',
    'completed',
    'cancelled',
    'rejected',
    'disputed',
    'all',
  ])
  status?: string;

  @ApiPropertyOptional({ description: 'Page number', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Items per page', default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}

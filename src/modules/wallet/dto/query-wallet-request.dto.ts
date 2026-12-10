import { IsOptional, IsString, IsInt, Min, Max, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryWalletRequestDto {
  @ApiPropertyOptional({
    description: 'Filter by request type',
    enum: ['deposit', 'withdrawal', 'all'],
    example: 'deposit',
  })
  @IsOptional()
  @IsString()
  @IsIn(['deposit', 'withdrawal', 'all'])
  type?: string;

  @ApiPropertyOptional({
    description: 'Filter by request verification status',
    enum: ['pending', 'approved', 'rejected', 'all'],
    example: 'pending',
  })
  @IsOptional()
  @IsString()
  @IsIn(['pending', 'approved', 'rejected', 'all'])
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

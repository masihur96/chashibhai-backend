import {
  IsString,
  IsOptional,
  IsUrl,
  MaxLength,
  IsNumber,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateProfileDto {
  @ApiPropertyOptional({
    description: 'Full name of the user',
    example: 'Rafiq Ahmed',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    description: 'Avatar image URL',
    example: 'https://cdn.example.com/avatar.jpg',
  })
  @IsOptional()
  @IsString()
  @IsUrl()
  avatarUrl?: string;

  @ApiPropertyOptional({
    description: 'Avatar image URL (snake_case alias)',
    example: 'https://cdn.example.com/avatar.jpg',
  })
  @IsOptional()
  @IsString()
  @IsUrl()
  avatar_url?: string;

  @ApiPropertyOptional({
    description: 'Avatar image URL (legacy alias)',
    example: 'https://cdn.example.com/avatar.jpg',
  })
  @IsOptional()
  @IsString()
  @IsUrl()
  avatar?: string;

  @ApiPropertyOptional({
    description: 'District / Region of the user',
    example: 'Bogura',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  district?: string;

  @ApiPropertyOptional({
    description: 'Full street/village address of the user',
    example: 'Sherpur Road, Bogura Sadar, Bogura',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({
    description: 'Geographic latitude (-90 to 90)',
    example: 24.8465,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({
    description: 'Geographic latitude alias (-90 to 90)',
    example: 24.8465,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({
    description: 'Geographic longitude (-180 to 180)',
    example: 89.3773,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiPropertyOptional({
    description: 'Geographic longitude alias (-180 to 180)',
    example: 89.3773,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;

  @ApiPropertyOptional({
    description: 'Geographic longitude alias (-180 to 180)',
    example: 89.3773,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  long?: number;
}

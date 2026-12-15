import {
  IsString,
  IsNotEmpty,
  IsEnum,
  Matches,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum RegistrationRole {
  FARMER = 'FARMER',
  BUYER = 'BUYER',
}

export class LoginOrRegisterDto {
  @ApiProperty({ example: '01712345678' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'phone should not be empty' })
  @Matches(/^(?:\+88)?01[3-9]\d{8}$/, {
    message: 'phone must be a valid Bangladeshi mobile number',
  })
  phone!: string;

  @ApiProperty({ example: '12345678', minLength: 8 })
  @IsString()
  @IsNotEmpty({ message: 'password should not be empty' })
  @MinLength(8, { message: 'password must be at least 8 characters long' })
  password!: string;

  @ApiPropertyOptional({ example: 'User Name' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf((o) => o.name != null || o.role != null)
  @IsString({ message: 'name must be a string' })
  @IsNotEmpty({ message: 'name is required to complete registration' })
  @MinLength(2, { message: 'name must be at least 2 characters long' })
  name?: string;

  @ApiPropertyOptional({
    enum: RegistrationRole,
    example: RegistrationRole.FARMER,
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @ValidateIf((o) => o.name != null || o.role != null)
  @IsEnum(RegistrationRole, {
    message: 'role must be either FARMER or BUYER',
  })
  role?: RegistrationRole;
}

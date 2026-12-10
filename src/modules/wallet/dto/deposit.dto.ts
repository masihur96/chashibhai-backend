import {
  IsNumber,
  IsPositive,
  Min,
  Max,
  IsOptional,
  IsString,
  MaxLength,
  IsNotEmpty,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class DepositDto {
  @ApiProperty({
    description: 'Amount to deposit into wallet (BDT)',
    example: 1000.0,
    minimum: 10,
    maximum: 100000,
  })
  @IsNotEmpty()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  @Min(10, { message: 'Minimum deposit amount is 10 BDT' })
  @Max(100000, { message: 'Maximum deposit amount is 100,000 BDT' })
  amount!: number;

  @ApiProperty({
    description:
      'Payment transaction ID submitted by user for admin verification',
    example: 'TRX987654321',
  })
  @ValidateIf((o) => !o.referenceId)
  @IsNotEmpty({ message: 'transactionId is required for deposit requests' })
  @IsString()
  @MaxLength(100)
  transactionId?: string;

  @ApiPropertyOptional({
    description: 'Payment gateway / method (e.g. bkash, nagad, rocket, bank)',
    example: 'bkash',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  paymentMethod?: string;

  @ApiPropertyOptional({
    description: 'Sender mobile or bank account number',
    example: '01712345678',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  accountNumber?: string;

  @ApiPropertyOptional({
    description:
      'Alias for transactionId (external payment transaction reference ID)',
    example: 'TRX987654321',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  referenceId?: string;

  @ApiPropertyOptional({
    description: 'Optional note or remark',
    example: 'Deposit via bKash',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}

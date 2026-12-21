import {
  Controller,
  Get,
  Param,
  UseGuards,
  UnauthorizedException,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { WalletService } from './wallet.service';
import { EscrowService } from './escrow.service';

@ApiTags('Escrow')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('escrow')
export class EscrowController {
  constructor(
    private readonly walletService: WalletService,
    private readonly escrowService: EscrowService,
  ) {}

  private extractUser(user: any): { userId: string; role?: string } {
    const userId = user?.supabaseId || user?.sub || user?.id;
    if (!userId) {
      throw new UnauthorizedException('User identifier not found in token');
    }
    return { userId, role: user?.role };
  }

  @Get()
  @ApiOperation({ summary: 'List escrow accounts for authenticated user' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'List of escrow accounts.',
  })
  async listEscrow(@CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const locks = await this.walletService.getEscrowLocks(userId);
    return {
      success: true,
      data: locks,
    };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get escrow account details and immutable escrow transaction history',
  })
  @ApiParam({ name: 'id', description: 'Escrow UUID or Order UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Escrow account details.',
  })
  async getEscrow(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const data = await this.escrowService.getEscrowByIdOrOrderId(
      id,
      userId,
      role,
    );
    return {
      success: true,
      data,
    };
  }
}

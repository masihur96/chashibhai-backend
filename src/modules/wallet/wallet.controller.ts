import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UnauthorizedException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { WalletService } from './wallet.service';
import { DepositDto } from './dto/deposit.dto';
import { WithdrawDto } from './dto/withdraw.dto';
import { QueryTransactionDto } from './dto/query-transaction.dto';
import { QueryWalletRequestDto } from './dto/query-wallet-request.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Wallet & Escrow')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('wallet')
export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  private extractUser(user: any): { userId: string; role?: string } {
    const userId = user?.supabaseId || user?.sub || user?.id;
    if (!userId) {
      throw new UnauthorizedException('User identifier not found in token');
    }
    return { userId, role: user?.role };
  }

  // ─── 1. GET / (Full wallet info) ────────────────────────────────────────────

  @Get()
  @ApiOperation({
    summary: 'Get authenticated user wallet details, totals, and pending sums',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Wallet details retrieved successfully.',
  })
  async getWallet(@CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const wallet = await this.walletService.getWallet(userId);
    return {
      success: true,
      data: wallet,
    };
  }

  @Get('summary')
  @ApiOperation({
    summary:
      'Get wallet financial summary (total, available, reserved, escrow_locked balances and active counts)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Wallet summary retrieved successfully.',
  })
  async getSummary(@CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const summary = await this.walletService.getWalletSummary(userId);
    return {
      success: true,
      data: summary,
    };
  }

  // ─── 2. GET /balance (Get wallet balance) ──────────────────────────────────

  @Get('balance')
  @ApiOperation({ summary: 'Get authenticated user wallet balance' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Current wallet balance retrieved successfully.',
    schema: {
      example: {
        success: true,
        data: {
          walletId: 'wallet-uuid',
          userId: 'c56a4180-65aa-42ec-a945-5fd21dec0538',
          name: 'Rafiq Ahmed',
          balance: 15400.0,
          availableBalance: 15400.0,
          pendingDeposits: 0,
          pendingWithdrawals: 0,
          totalDeposited: 20000.0,
          totalWithdrawn: 4600.0,
          status: 'active',
        },
      },
    },
  })
  async getBalance(@CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const balance = await this.walletService.getBalance(userId);
    return {
      success: true,
      data: balance,
    };
  }

  // ─── 3. POST /deposit (Request deposit with transaction ID) ────────────────

  @Post('deposit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Submit a deposit request with payment transaction ID (pending admin verification)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'Deposit request submitted successfully and awaiting admin verification.',
    schema: {
      example: {
        success: true,
        data: {
          requestId: 'req-uuid',
          walletId: 'wallet-uuid',
          userId: 'c56a4180-65aa-42ec-a945-5fd21dec0538',
          type: 'deposit',
          amount: 5000.0,
          transactionId: 'TRX987654321',
          paymentMethod: 'bkash',
          accountNumber: '01712345678',
          status: 'pending',
          currentBalance: 15400.0,
          message:
            'Deposit request of ৳5000 submitted and pending admin verification.',
        },
      },
    },
  })
  async deposit(@CurrentUser() user: any, @Body() dto: DepositDto) {
    const { userId } = this.extractUser(user);
    const result = await this.walletService.deposit(userId, dto);
    return {
      success: true,
      data: result,
    };
  }

  // ─── 4. POST /withdraw (Request withdrawal) ────────────────────────────────

  @Post('withdraw')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Submit a withdrawal request from wallet (pending admin verification)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'Withdrawal request submitted successfully and awaiting admin verification.',
    schema: {
      example: {
        success: true,
        data: {
          requestId: 'req-uuid',
          walletId: 'wallet-uuid',
          userId: 'c56a4180-65aa-42ec-a945-5fd21dec0538',
          type: 'withdrawal',
          amount: 2000.0,
          transactionId: null,
          paymentMethod: 'bkash',
          accountNumber: '01712345678',
          status: 'pending',
          currentBalance: 15400.0,
          availableBalance: 13400.0,
          message:
            'Withdrawal request of ৳2000 submitted and pending admin verification.',
        },
      },
    },
  })
  async withdraw(@CurrentUser() user: any, @Body() dto: WithdrawDto) {
    const { userId } = this.extractUser(user);
    const result = await this.walletService.withdraw(userId, dto);
    return {
      success: true,
      data: result,
    };
  }

  // ─── 5. GET /requests (Deposit & withdrawal request history) ───────────────

  @Get('requests')
  @ApiOperation({
    summary:
      'Get paginated deposit and withdrawal requests with status for authenticated user',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Paginated wallet requests list.',
  })
  async getMyWalletRequests(
    @CurrentUser() user: any,
    @Query() query: QueryWalletRequestDto,
  ) {
    const { userId } = this.extractUser(user);
    const result = await this.walletService.getMyWalletRequests(userId, query);
    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }

  // ─── 6. GET /requests/:id (Single request details) ─────────────────────────

  @Get('requests/:id')
  @ApiOperation({ summary: 'Get details of a specific wallet request' })
  @ApiParam({ name: 'id', description: 'Wallet request UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Wallet request details.',
  })
  async getWalletRequestById(
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    const { userId, role } = this.extractUser(user);
    const request = await this.walletService.getWalletRequestById(
      id,
      userId,
      role,
    );
    return {
      success: true,
      data: request,
    };
  }

  // ─── 6b. DELETE /requests/:id (Soft-delete wallet request) ─────────────────

  @Delete('requests/:id')
  @ApiOperation({
    summary:
      'Soft-delete a pending or rejected wallet deposit/withdrawal request (Owner or Admin)',
  })
  @ApiParam({ name: 'id', description: 'Wallet request UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Wallet request soft-deleted successfully.',
  })
  async removeWalletRequest(
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    const { userId, role } = this.extractUser(user);
    return this.walletService.removeWalletRequest(id, userId, role);
  }

  // ─── 7. GET /transactions (Transaction history) ────────────────────────────

  @Get('transactions')
  @ApiOperation({ summary: 'Get paginated transaction history' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Paginated transactions list.',
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'trx-uuid',
            userId: 'user-uuid',
            orderId: 'ord-uuid',
            type: 'escrow',
            amount: 5000.0,
            transactionId: null,
            status: 'completed',
            note: 'Escrow hold for order #ord-uuid',
            createdAt: '2026-11-20T10:00:00Z',
          },
        ],
        meta: {
          page: 1,
          limit: 10,
          total: 1,
          totalPages: 1,
        },
      },
    },
  })
  async getTransactions(
    @CurrentUser() user: any,
    @Query() query: QueryTransactionDto,
  ) {
    const { userId } = this.extractUser(user);
    const result = await this.walletService.getTransactions(userId, query);
    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }

  // ─── 8. GET /escrow (Active escrow locks for buyer) ─────────────────────────

  @Get('escrow')
  @ApiOperation({ summary: 'List active escrow locks for authenticated user' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'List of escrow locks.',
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'escrow-uuid',
            orderId: 'order-uuid',
            buyerId: 'buyer-uuid',
            amount: 4500.0,
            status: 'locked',
            createdAt: '2026-11-20T10:00:00Z',
          },
        ],
      },
    },
  })
  async getEscrowLocks(@CurrentUser() user: any) {
    const { userId } = this.extractUser(user);
    const locks = await this.walletService.getEscrowLocks(userId);
    return {
      success: true,
      data: locks,
    };
  }

  // ─── 9. GET /escrow/:orderId (Escrow details for specific order) ───────────

  @Get('escrow/:orderId')
  @ApiOperation({
    summary:
      'Get escrow lock details and transaction history for an order (buyer and farmer only)',
  })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Escrow lock details for the specified order.',
  })
  async getEscrowByOrderId(
    @Param('orderId') orderId: string,
    @CurrentUser() user: any,
  ) {
    const { userId, role } = this.extractUser(user);
    const escrowDetails = await this.walletService.getEscrowByOrderId(
      orderId,
      userId,
      role,
    );
    return {
      success: true,
      data: escrowDetails,
    };
  }
}

import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SupabaseService } from '../supabase/supabase.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EscrowService } from './escrow.service';
import { DepositDto } from './dto/deposit.dto';
import { WithdrawDto } from './dto/withdraw.dto';
import { QueryTransactionDto } from './dto/query-transaction.dto';
import { QueryWalletRequestDto } from './dto/query-wallet-request.dto';
import {
  AdminWalletFilterDto,
  AdminWalletRequestFilterDto,
  VerifyWalletRequestDto,
} from '../admin/dto/admin-wallet.dto';
import {
  buildSoftDeletePayload,
  excludeSoftDeleted,
} from '../../common/soft-delete/soft-delete.helper';

export interface FormattedTransaction {
  id: string;
  userId: string;
  orderId: string | null;
  type: string;
  amount: number;
  transactionId: string | null;
  status: string;
  note: string | null;
  createdAt: string;
}

export interface FormattedEscrowLock {
  id: string;
  orderId: string;
  buyerId: string;
  amount: number;
  status: string;
  createdAt: string;
}

export interface FormattedWalletRequest {
  id: string;
  walletId: string | null;
  userId: string;
  type: 'deposit' | 'withdrawal';
  amount: number;
  transactionId: string | null;
  paymentMethod: string | null;
  accountNumber: string | null;
  status: 'pending' | 'approved' | 'rejected';
  note: string | null;
  adminNote: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  ledgerTransactionId: string | null;
  createdAt: string;
  updatedAt: string;
  user?: {
    id: string;
    name: string;
    phone?: string | null;
    role?: string;
    walletBalance?: number;
  };
}

export interface FormattedWallet {
  id: string | null;
  userId: string;
  name: string;
  balance: number;
  totalBalance: number;
  availableBalance: number;
  reservedBalance: number;
  escrowLockedBalance: number;
  pendingDeposits: number;
  pendingWithdrawals: number;
  totalDeposited: number;
  totalWithdrawn: number;
  status: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  user?: {
    id: string;
    name: string;
    phone?: string | null;
    role?: string;
  };
}

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly escrowService?: EscrowService,
  ) {}

  // ─── Formatting Helpers ─────────────────────────────────────────────────────

  private formatTransaction(raw: any): FormattedTransaction {
    return {
      id: raw.id,
      userId: raw.user_id,
      orderId: raw.order_id ?? null,
      type: raw.type,
      amount: Number(raw.amount),
      transactionId: raw.transaction_id ?? null,
      status: raw.status ?? 'completed',
      note: raw.note ?? null,
      createdAt: raw.created_at,
    };
  }

  private formatEscrow(raw: any): FormattedEscrowLock {
    return {
      id: raw.id,
      orderId: raw.order_id,
      buyerId: raw.buyer_id,
      amount: Number(raw.amount),
      status: raw.status ?? 'locked',
      createdAt: raw.created_at,
    };
  }

  private formatWalletRequest(raw: any): FormattedWalletRequest {
    return {
      id: raw.id,
      walletId: raw.wallet_id ?? null,
      userId: raw.user_id,
      type: raw.type,
      amount: Number(raw.amount),
      transactionId: raw.transaction_id ?? null,
      paymentMethod: raw.payment_method ?? null,
      accountNumber: raw.account_number ?? null,
      status: raw.status ?? 'pending',
      note: raw.note ?? null,
      adminNote: raw.admin_note ?? null,
      verifiedBy: raw.verified_by ?? null,
      verifiedAt: raw.verified_at ?? null,
      ledgerTransactionId: raw.ledger_transaction_id ?? null,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at ?? raw.created_at,
      user: raw.user
        ? {
            id: raw.user.id,
            name: raw.user.name,
            phone: raw.user.phone ?? null,
            role: raw.user.role,
            walletBalance:
              raw.user.wallet_balance !== undefined
                ? Number(raw.user.wallet_balance)
                : undefined,
          }
        : undefined,
    };
  }

  // ─── Internal Helpers ───────────────────────────────────────────────────────

  /**
   * Batch-fetch user profiles by IDs without relying on PostgREST FK schema cache joins.
   */
  private async fetchProfilesMap(
    userIds: string[],
    columns = 'id, name, phone, role',
  ): Promise<Map<string, any>> {
    const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
      return new Map();
    }

    const client = this.supabaseService.getAdminClient();
    const { data, error } = await excludeSoftDeleted(
      client.from('profiles').select(columns).in('id', uniqueIds),
    );

    if (error || !data) {
      this.logger.warn(
        `Failed to fetch profiles for wallet enrichment: ${error?.message ?? 'no data'}`,
      );
      return new Map();
    }

    return new Map(data.map((profile: any) => [profile.id, profile]));
  }

  private async sendNotificationSafely(
    userId: string,
    title: string,
    message: string,
    type = 'payment',
    metadata?: Record<string, any>,
  ): Promise<void> {
    if (!this.notificationsService) return;
    try {
      await this.notificationsService.sendNotification(
        userId,
        title,
        message,
        type,
        metadata,
      );
    } catch (err: any) {
      this.logger.warn(
        `Failed to send wallet notification to ${userId}: ${err.message}`,
      );
    }
  }

  /**
   * Ensure a user profile exists and retrieve/initialize their wallet row.
   */
  private async ensureWallet(userId: string): Promise<{
    profile: { id: string; name: string; wallet_balance: number };
    wallet: any | null;
  }> {
    const client = this.supabaseService.getAdminClient();

    const { data: profile, error: profErr } = await excludeSoftDeleted(
      client
        .from('profiles')
        .select('id, name, wallet_balance')
        .eq('id', userId),
    ).single();

    if (profErr || !profile) {
      throw new NotFoundException(`User profile for "${userId}" not found`);
    }

    const currentBalance = Number(profile.wallet_balance ?? 0.0);

    try {
      const { data: existingWallet, error: walletErr } =
        await excludeSoftDeleted(
          client.from('wallets').select('*').eq('user_id', userId),
        ).maybeSingle();

      if (walletErr) {
        return { profile, wallet: null };
      }

      if (existingWallet) {
        return { profile, wallet: existingWallet };
      }

      const { data: createdWallet } = await client
        .from('wallets')
        .insert({
          user_id: userId,
          balance: currentBalance,
          total_balance: currentBalance,
          available_balance: currentBalance,
          reserved_balance: 0,
          escrow_locked_balance: 0,
          total_deposited: 0,
          total_withdrawn: 0,
          status: 'active',
        })
        .select('*')
        .single();

      return { profile, wallet: createdWallet ?? null };
    } catch {
      return { profile, wallet: null };
    }
  }

  /**
   * Sum pending request amounts for a user by request type.
   */
  private async getPendingSums(userId: string): Promise<{
    pendingDeposits: number;
    pendingWithdrawals: number;
  }> {
    const client = this.supabaseService.getAdminClient();

    try {
      const { data, error } = await excludeSoftDeleted(
        client
          .from('wallet_requests')
          .select('type, amount')
          .eq('user_id', userId)
          .eq('status', 'pending'),
      );

      if (error || !data) {
        return { pendingDeposits: 0, pendingWithdrawals: 0 };
      }

      let pendingDeposits = 0;
      let pendingWithdrawals = 0;

      for (const row of data) {
        const amt = Number(row.amount ?? 0);
        if (row.type === 'deposit') {
          pendingDeposits += amt;
        } else if (row.type === 'withdrawal') {
          pendingWithdrawals += amt;
        }
      }

      return {
        pendingDeposits: Number(pendingDeposits.toFixed(2)),
        pendingWithdrawals: Number(pendingWithdrawals.toFixed(2)),
      };
    } catch {
      return { pendingDeposits: 0, pendingWithdrawals: 0 };
    }
  }

  /**
   * Ensure wallets.available_balance and total_balance stay synced with profiles.wallet_balance
   * after the Supabase update_wallet_balance RPC completes.
   */
  private async syncWalletsAfterRpc(
    userId: string,
    newBalance: number,
  ): Promise<void> {
    try {
      const client = this.supabaseService.getAdminClient();
      const { data: existingWallet } = await client
        .from('wallets')
        .select('id, reserved_balance, escrow_locked_balance')
        .eq('user_id', userId)
        .maybeSingle();

      if (!existingWallet) {
        return;
      }

      const curReserved = Number(existingWallet.reserved_balance ?? 0);
      const curEscrow = Number(existingWallet.escrow_locked_balance ?? 0);
      const nextTotal = Number(
        (newBalance + curReserved + curEscrow).toFixed(2),
      );

      await client
        .from('wallets')
        .update({
          balance: newBalance,
          available_balance: newBalance,
          total_balance: nextTotal,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', userId);
    } catch (err: any) {
      this.logger.warn(
        `Best-effort wallet sync after RPC failed for ${userId}: ${err.message}`,
      );
    }
  }

  /**
   * Atomically update wallet balance (via RPC with direct query fallback) and log to transactions.
   */
  private async applyBalanceChange(
    userId: string,
    delta: number,
    type: string,
    options: {
      orderId?: string | null;
      note?: string;
      transactionId?: string | null;
      clampZeroOnDebit?: boolean;
    } = {},
  ): Promise<{
    previousBalance: number;
    newBalance: number;
    transactionId: string | null;
  }> {
    const client = this.supabaseService.getAdminClient();
    const orderId = options.orderId ?? null;
    const note = options.note ?? null;
    const externalTrxId = options.transactionId ?? null;

    // 1. Try Supabase atomic RPC first
    try {
      const rpcParams: Record<string, any> = {
        p_user_id: userId,
        p_amount: delta,
        p_type: type,
        p_order_id: orderId,
        p_note: note,
      };
      if (externalTrxId) {
        rpcParams.p_transaction_id = externalTrxId;
      }

      const { data: rpcResult, error: rpcError } = await client.rpc(
        'update_wallet_balance',
        rpcParams,
      );

      if (!rpcError && rpcResult) {
        const newBalance = Number(rpcResult.newBalance);
        await this.syncWalletsAfterRpc(userId, newBalance);
        return {
          previousBalance: Number(rpcResult.previousBalance ?? 0),
          newBalance,
          transactionId: rpcResult.transactionId ?? null,
        };
      }
      if (rpcError) {
        // Propagate business errors from RPC (like insufficient funds) immediately
        if (
          typeof rpcError.message === 'string' &&
          rpcError.message.toLowerCase().includes('insufficient wallet balance')
        ) {
          throw new BadRequestException(rpcError.message);
        }
        this.logger.warn(
          `RPC update_wallet_balance returned error, using direct fallback: ${rpcError.message}`,
        );
      }
    } catch (e: any) {
      if (e instanceof BadRequestException) {
        throw e;
      }
      this.logger.warn(
        `RPC update_wallet_balance failed, using direct query fallback: ${e.message}`,
      );
    }

    // 2. Direct fallback updating profiles, wallets, and transactions
    const { data: profile, error: profErr } = await client
      .from('profiles')
      .select('wallet_balance')
      .eq('id', userId)
      .single();

    if (profErr || !profile) {
      throw new NotFoundException(`User profile for "${userId}" not found`);
    }

    const currentBalance = Number(profile.wallet_balance ?? 0.0);
    let newBalance = currentBalance + delta;

    if (delta < 0 && newBalance < 0) {
      if (options.clampZeroOnDebit) {
        newBalance = 0;
      } else {
        throw new BadRequestException(
          `Insufficient wallet balance. Current: ৳${currentBalance}, requested debit: ৳${Math.abs(delta)}`,
        );
      }
    }

    const now = new Date().toISOString();

    const { error: updateProfErr } = await client
      .from('profiles')
      .update({ wallet_balance: newBalance })
      .eq('id', userId);

    if (updateProfErr) {
      this.logger.error(
        `Failed to update wallet_balance on profile ${userId}`,
        updateProfErr,
      );
      throw new InternalServerErrorException('Failed to update wallet balance');
    }

    // Best-effort sync with wallets table
    try {
      const { data: existingWallet } = await client
        .from('wallets')
        .select(
          'id, total_balance, available_balance, reserved_balance, escrow_locked_balance, total_deposited, total_withdrawn',
        )
        .eq('user_id', userId)
        .maybeSingle();

      const depositDelta = type === 'deposit' && delta > 0 ? delta : 0;
      const withdrawDelta =
        type === 'withdrawal' && delta < 0 ? Math.abs(delta) : 0;

      if (existingWallet) {
        const curReserved = Number(existingWallet.reserved_balance ?? 0);
        const curEscrow = Number(existingWallet.escrow_locked_balance ?? 0);
        const curTotal = Number(
          existingWallet.total_balance ?? currentBalance + curReserved + curEscrow,
        );

        let nextReserved = curReserved;
        let nextEscrow = curEscrow;
        let nextTotal = curTotal;

        if (type === 'escrow' && delta < 0) {
          nextEscrow = Number((curEscrow + Math.abs(delta)).toFixed(2));
        } else if (type === 'refund' && delta > 0) {
          const deducted = Math.min(curEscrow, delta);
          nextEscrow = Number((curEscrow - deducted).toFixed(2));
          if (delta > deducted) {
            nextTotal = Number((curTotal + (delta - deducted)).toFixed(2));
          }
        } else if (type === 'bid_reserve' && delta < 0) {
          nextReserved = Number((curReserved + Math.abs(delta)).toFixed(2));
        } else if (type === 'bid_release' && delta > 0) {
          const deducted = Math.min(curReserved, delta);
          nextReserved = Number((curReserved - deducted).toFixed(2));
          if (delta > deducted) {
            nextTotal = Number((curTotal + (delta - deducted)).toFixed(2));
          }
        } else {
          nextTotal = Number(Math.max(0, curTotal + delta).toFixed(2));
        }

        await client
          .from('wallets')
          .update({
            balance: newBalance,
            available_balance: newBalance,
            total_balance: nextTotal,
            reserved_balance: nextReserved,
            escrow_locked_balance: nextEscrow,
            total_deposited:
              Number(existingWallet.total_deposited ?? 0) + depositDelta,
            total_withdrawn:
              Number(existingWallet.total_withdrawn ?? 0) + withdrawDelta,
            updated_at: now,
          })
          .eq('user_id', userId);
      } else {
        await client.from('wallets').insert({
          user_id: userId,
          balance: newBalance,
          total_balance: newBalance,
          available_balance: newBalance,
          reserved_balance: 0,
          escrow_locked_balance: 0,
          total_deposited: depositDelta,
          total_withdrawn: withdrawDelta,
          status: 'active',
          updated_at: now,
        });
      }
    } catch (syncErr: any) {
      this.logger.warn(`Failed to sync wallets table: ${syncErr.message}`);
    }

    const trxPayload: Record<string, any> = {
      user_id: userId,
      type,
      amount: Math.abs(delta),
      note,
      created_at: now,
    };
    if (orderId) {
      trxPayload.order_id = orderId;
    }
    if (externalTrxId) {
      trxPayload.transaction_id = externalTrxId;
    }

    const { data: trx } = await client
      .from('transactions')
      .insert(trxPayload)
      .select()
      .single();

    return {
      previousBalance: currentBalance,
      newBalance,
      transactionId: trx?.id ?? null,
    };
  }

  // ─── 1. Get Wallet & Balance ────────────────────────────────────────────────

  async getWallet(userId: string): Promise<FormattedWallet> {
    const { profile, wallet } = await this.ensureWallet(userId);
    const { pendingDeposits, pendingWithdrawals } =
      await this.getPendingSums(userId);

    const balance = Number(
      wallet?.available_balance ??
        wallet?.balance ??
        profile.wallet_balance ??
        0.0,
    );
    const reservedBalance = Number(wallet?.reserved_balance ?? 0.0);
    const escrowLockedBalance = Number(wallet?.escrow_locked_balance ?? 0.0);
    const totalBalance = Number(
      wallet?.total_balance ??
        balance + reservedBalance + escrowLockedBalance,
    );
    const availableBalance = Number(
      Math.max(0, balance - pendingWithdrawals).toFixed(2),
    );

    return {
      id: wallet?.id ?? null,
      userId: profile.id,
      name: profile.name,
      balance,
      totalBalance,
      availableBalance,
      reservedBalance,
      escrowLockedBalance,
      pendingDeposits,
      pendingWithdrawals,
      totalDeposited: Number(wallet?.total_deposited ?? 0.0),
      totalWithdrawn: Number(wallet?.total_withdrawn ?? 0.0),
      status: wallet?.status ?? 'active',
      createdAt: wallet?.created_at ?? null,
      updatedAt: wallet?.updated_at ?? null,
    };
  }

  async getBalance(userId: string) {
    const walletInfo = await this.getWallet(userId);
    return {
      walletId: walletInfo.id,
      userId: walletInfo.userId,
      name: walletInfo.name,
      balance: walletInfo.balance,
      totalBalance: walletInfo.totalBalance,
      availableBalance: walletInfo.availableBalance,
      reservedBalance: walletInfo.reservedBalance,
      escrowLockedBalance: walletInfo.escrowLockedBalance,
      pendingDeposits: walletInfo.pendingDeposits,
      pendingWithdrawals: walletInfo.pendingWithdrawals,
      totalDeposited: walletInfo.totalDeposited,
      totalWithdrawn: walletInfo.totalWithdrawn,
      status: walletInfo.status,
    };
  }

  async getWalletSummary(userId: string) {
    const walletInfo = await this.getWallet(userId);
    const client = this.supabaseService.getAdminClient();

    let activeReservationsCount = 0;
    let activeEscrowCount = 0;

    try {
      const { data: locks } = await excludeSoftDeleted(
        client
          .from('escrow_locks')
          .select('id, status')
          .eq('buyer_id', userId)
          .eq('status', 'locked'),
      );
      activeEscrowCount = locks?.length ?? 0;
    } catch {
      activeEscrowCount = 0;
    }

    try {
      if (typeof this.prisma?.$queryRawUnsafe === 'function') {
        const resRows: any[] = await this.prisma.$queryRawUnsafe(
          `SELECT COUNT(*)::int AS cnt FROM bid_reservations WHERE buyer_id = $1::uuid AND status = 'reserved' AND deleted_at IS NULL`,
          userId,
        );
        activeReservationsCount = Number(resRows?.[0]?.cnt ?? 0);
      }
    } catch {
      activeReservationsCount = 0;
    }

    return {
      ...walletInfo,
      activeReservationsCount,
      activeEscrowCount,
    };
  }

  // ─── 2. Request Deposit (Pending Admin Verification) ────────────────────────

  async deposit(userId: string, dto: DepositDto) {
    const client = this.supabaseService.getAdminClient();
    const amount = Number(dto.amount);
    const transactionId = (dto.transactionId ?? dto.referenceId)?.trim();

    if (!transactionId) {
      throw new BadRequestException(
        'Transaction ID is required for deposit requests',
      );
    }

    const { profile, wallet } = await this.ensureWallet(userId);

    if (wallet?.status === 'frozen') {
      throw new ForbiddenException(
        'Your wallet is currently frozen and cannot accept deposit requests',
      );
    }

    // Prevent duplicate deposit submissions with the same transaction ID
    const { data: existingReq, error: dupErr } = await excludeSoftDeleted(
      client
        .from('wallet_requests')
        .select('id, status')
        .eq('type', 'deposit')
        .eq('transaction_id', transactionId)
        .in('status', ['pending', 'approved']),
    ).limit(1);

    if (!dupErr && existingReq && existingReq.length > 0) {
      throw new BadRequestException(
        `A deposit request with transaction ID "${transactionId}" already exists (${existingReq[0].status})`,
      );
    }

    const currentBalance = Number(
      wallet?.balance ?? profile.wallet_balance ?? 0.0,
    );
    const paymentMethod = dto.paymentMethod?.trim() || null;
    const accountNumber = dto.accountNumber?.trim() || null;
    const note =
      dto.note?.trim() ||
      `Deposit request via ${paymentMethod || 'gateway'} (TrxID: ${transactionId})`;

    const { data: created, error: insertErr } = await client
      .from('wallet_requests')
      .insert({
        wallet_id: wallet?.id ?? null,
        user_id: userId,
        type: 'deposit',
        amount,
        transaction_id: transactionId,
        payment_method: paymentMethod,
        account_number: accountNumber,
        status: 'pending',
        note,
      })
      .select('*')
      .single();

    if (insertErr || !created) {
      this.logger.error(
        `Failed to create deposit request for ${userId}`,
        insertErr,
      );
      throw new InternalServerErrorException(
        'Failed to submit deposit request',
      );
    }

    await this.sendNotificationSafely(
      userId,
      'Deposit Request Submitted',
      `Your deposit request of ৳${amount} (TrxID: ${transactionId}) has been submitted and is awaiting admin verification.`,
      'payment',
      { requestId: created.id, type: 'deposit', transactionId, amount },
    );

    return {
      success: true,
      requestId: created.id,
      walletId: created.wallet_id ?? null,
      userId,
      type: 'deposit',
      amount,
      transactionId,
      paymentMethod,
      accountNumber,
      status: created.status ?? 'pending',
      currentBalance,
      message: `Deposit request of ৳${amount} submitted and pending admin verification.`,
    };
  }

  // ─── 3. Request Withdrawal (Pending Admin Verification) ─────────────────────

  async withdraw(userId: string, dto: WithdrawDto) {
    const client = this.supabaseService.getAdminClient();
    const amount = Number(dto.amount);

    const { profile, wallet } = await this.ensureWallet(userId);

    if (wallet?.status === 'frozen') {
      throw new ForbiddenException(
        'Your wallet is currently frozen and cannot accept withdrawal requests',
      );
    }

    const currentBalance = Number(
      wallet?.balance ?? profile.wallet_balance ?? 0.0,
    );
    const { pendingWithdrawals } = await this.getPendingSums(userId);
    const availableBalance = Math.max(0, currentBalance - pendingWithdrawals);

    if (availableBalance < amount) {
      throw new BadRequestException(
        `Insufficient available balance. Current balance is ৳${currentBalance}, pending withdrawals: ৳${pendingWithdrawals}, requested withdrawal is ৳${amount}`,
      );
    }

    const paymentMethod = dto.paymentMethod?.trim() || null;
    const accountNumber = dto.accountNumber?.trim() || null;
    const transactionId = dto.transactionId?.trim() || null;
    const note =
      dto.note?.trim() ||
      `Withdrawal request via ${paymentMethod || 'payout'}${accountNumber ? ` to ${accountNumber}` : ''}`;

    const { data: created, error: insertErr } = await client
      .from('wallet_requests')
      .insert({
        wallet_id: wallet?.id ?? null,
        user_id: userId,
        type: 'withdrawal',
        amount,
        transaction_id: transactionId,
        payment_method: paymentMethod,
        account_number: accountNumber,
        status: 'pending',
        note,
      })
      .select('*')
      .single();

    if (insertErr || !created) {
      this.logger.error(
        `Failed to create withdrawal request for ${userId}`,
        insertErr,
      );
      throw new InternalServerErrorException(
        'Failed to submit withdrawal request',
      );
    }

    await this.sendNotificationSafely(
      userId,
      'Withdrawal Request Submitted',
      `Your withdrawal request of ৳${amount} has been submitted and is awaiting admin verification.`,
      'payment',
      { requestId: created.id, type: 'withdrawal', amount },
    );

    return {
      success: true,
      requestId: created.id,
      walletId: created.wallet_id ?? null,
      userId,
      type: 'withdrawal',
      amount,
      transactionId: created.transaction_id ?? null,
      paymentMethod,
      accountNumber,
      status: created.status ?? 'pending',
      currentBalance,
      availableBalance: Number((availableBalance - amount).toFixed(2)),
      message: `Withdrawal request of ৳${amount} submitted and pending admin verification.`,
    };
  }

  // ─── 4. List User Wallet Requests (Deposit / Withdraw History & Status) ─────

  async getMyWalletRequests(userId: string, query?: QueryWalletRequestDto) {
    const client = this.supabaseService.getAdminClient();

    let dbQuery = excludeSoftDeleted(
      client
        .from('wallet_requests')
        .select('*', { count: 'exact' })
        .eq('user_id', userId),
    );

    if (query?.type && query.type !== 'all') {
      dbQuery = dbQuery.eq('type', query.type);
    }
    if (query?.status && query.status !== 'all') {
      dbQuery = dbQuery.eq('status', query.status);
    }

    const page = query?.page && query.page > 0 ? query.page : 1;
    const limit = query?.limit && query.limit > 0 ? query.limit : 10;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    dbQuery = dbQuery.order('created_at', { ascending: false }).range(from, to);

    const { data, count, error } = await dbQuery;

    if (error) {
      this.logger.error(`Failed to list wallet requests for ${userId}`, error);
      throw new InternalServerErrorException(
        'Failed to retrieve wallet requests',
      );
    }

    const total = count ?? (data?.length || 0);
    const totalPages = Math.ceil(total / limit);

    return {
      data: (data || []).map((row) => this.formatWalletRequest(row)),
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  async getWalletRequestById(
    requestId: string,
    userId: string,
    userRole?: string,
  ): Promise<FormattedWalletRequest> {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client.from('wallet_requests').select('*').eq('id', requestId),
    ).maybeSingle();

    if (error) {
      if (error.code === '22P02') {
        throw new NotFoundException(
          `Wallet request with ID "${requestId}" not found`,
        );
      }
      this.logger.error(
        `Failed to retrieve wallet request ${requestId}`,
        error,
      );
      throw new InternalServerErrorException(
        'Failed to retrieve wallet request',
      );
    }

    if (!data) {
      throw new NotFoundException(
        `Wallet request with ID "${requestId}" not found`,
      );
    }

    const isOwnerOrAdmin =
      data.user_id === userId || userRole?.toUpperCase() === 'ADMIN';

    if (!isOwnerOrAdmin) {
      throw new ForbiddenException(
        'Access denied: You do not own this wallet request',
      );
    }

    const profilesMap = await this.fetchProfilesMap(
      [data.user_id],
      'id, name, phone, role, wallet_balance',
    );

    return this.formatWalletRequest({
      ...data,
      user: profilesMap.get(data.user_id),
    });
  }

  // ─── 4b. Soft-Delete Wallet Request (Owner or Admin) ────────────────────────

  async removeWalletRequest(
    requestId: string,
    userId: string,
    userRole?: string,
  ): Promise<{ success: boolean; message: string }> {
    const client = this.supabaseService.getAdminClient();

    const { data: existing, error: fetchErr } = await excludeSoftDeleted(
      client.from('wallet_requests').select('*').eq('id', requestId),
    ).maybeSingle();

    if (fetchErr || !existing) {
      throw new NotFoundException(
        `Wallet request with ID "${requestId}" not found`,
      );
    }

    const isOwner = existing.user_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Access denied: You do not own this wallet request',
      );
    }

    if (existing.status === 'approved' && !isAdmin) {
      throw new BadRequestException(
        'Cannot delete an already approved wallet request',
      );
    }

    const { error: deleteErr } = await excludeSoftDeleted(
      client
        .from('wallet_requests')
        .update(buildSoftDeletePayload(userId, { table: 'wallet_requests' }))
        .eq('id', requestId),
    );

    if (deleteErr) {
      this.logger.error(
        `Failed to soft-delete wallet request ${requestId}`,
        deleteErr,
      );
      throw new InternalServerErrorException('Failed to delete wallet request');
    }

    return {
      success: true,
      message: 'Wallet request deleted successfully',
    };
  }

  // ─── 5. Admin: List All Wallets & Requests, and Verify Deposit/Withdraw ─────

  async adminListWallets(filter?: AdminWalletFilterDto) {
    const client = this.supabaseService.getAdminClient();

    let dbQuery = excludeSoftDeleted(
      client.from('wallets').select('*', { count: 'exact' }),
    );

    if (filter?.status && filter.status !== 'all') {
      dbQuery = dbQuery.eq('status', filter.status);
    }

    const page = filter?.page && filter.page > 0 ? filter.page : 1;
    const limit = filter?.limit && filter.limit > 0 ? filter.limit : 20;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    dbQuery = dbQuery.order('updated_at', { ascending: false }).range(from, to);

    const { data, count, error } = await dbQuery;

    if (error) {
      this.logger.error('Failed to list wallets for admin', error);
      throw new InternalServerErrorException('Failed to retrieve wallets');
    }

    const rows = data || [];
    const profilesMap = await this.fetchProfilesMap(
      rows.map((w: any) => w.user_id),
      'id, name, phone, role',
    );

    const total = count ?? rows.length;
    const totalPages = Math.ceil(total / limit);

    return {
      data: rows.map((w: any) => {
        const user = profilesMap.get(w.user_id);
        return {
          id: w.id,
          userId: w.user_id,
          name: user?.name ?? '',
          balance: Number(w.balance ?? 0),
          totalDeposited: Number(w.total_deposited ?? 0),
          totalWithdrawn: Number(w.total_withdrawn ?? 0),
          status: w.status ?? 'active',
          createdAt: w.created_at,
          updatedAt: w.updated_at,
          user: user
            ? {
                id: user.id,
                name: user.name,
                phone: user.phone ?? null,
                role: user.role,
              }
            : undefined,
        };
      }),
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  async adminListWalletRequests(filter?: AdminWalletRequestFilterDto) {
    const client = this.supabaseService.getAdminClient();

    let dbQuery = excludeSoftDeleted(
      client.from('wallet_requests').select('*', { count: 'exact' }),
    );

    if (filter?.type && filter.type !== 'all') {
      dbQuery = dbQuery.eq('type', filter.type);
    }
    if (filter?.status && filter.status !== 'all') {
      dbQuery = dbQuery.eq('status', filter.status);
    }
    if (filter?.userId) {
      dbQuery = dbQuery.eq('user_id', filter.userId);
    }
    if (filter?.search) {
      const s = filter.search.trim().replace(/[,()]/g, '');
      if (s) {
        dbQuery = dbQuery.or(
          `transaction_id.ilike.%${s}%,account_number.ilike.%${s}%`,
        );
      }
    }

    const page = filter?.page && filter.page > 0 ? filter.page : 1;
    const limit = filter?.limit && filter.limit > 0 ? filter.limit : 20;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    dbQuery = dbQuery.order('created_at', { ascending: false }).range(from, to);

    const { data, count, error } = await dbQuery;

    if (error) {
      this.logger.error('Failed to list wallet requests for admin', error);
      throw new InternalServerErrorException(
        'Failed to retrieve wallet requests',
      );
    }

    const rows = data || [];
    const profilesMap = await this.fetchProfilesMap(
      rows.map((r: any) => r.user_id),
      'id, name, phone, role, wallet_balance',
    );

    const total = count ?? rows.length;
    const totalPages = Math.ceil(total / limit);

    return {
      data: rows.map((row: any) =>
        this.formatWalletRequest({
          ...row,
          user: profilesMap.get(row.user_id),
        }),
      ),
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  async verifyWalletRequest(
    requestId: string,
    adminId: string | null,
    dto: VerifyWalletRequestDto,
  ) {
    const client = this.supabaseService.getAdminClient();

    // 1. Fetch existing active wallet request
    const { data: request, error: fetchErr } = await excludeSoftDeleted(
      client.from('wallet_requests').select('*').eq('id', requestId),
    ).single();

    if (fetchErr || !request) {
      throw new NotFoundException(
        `Wallet request with ID "${requestId}" not found`,
      );
    }

    if (request.status !== 'pending') {
      throw new BadRequestException(
        `Wallet request has already been ${request.status}`,
      );
    }

    const now = new Date().toISOString();
    const adminNote = dto.adminNote?.trim() || null;

    // 2. Rejection path (no balance modification)
    if (dto.status === 'rejected') {
      const { data: rejected, error: rejErr } = await client
        .from('wallet_requests')
        .update({
          status: 'rejected',
          admin_note: adminNote,
          verified_by: adminId,
          verified_at: now,
          updated_at: now,
        })
        .eq('id', requestId)
        .eq('status', 'pending')
        .select('*')
        .single();

      if (rejErr || !rejected) {
        throw new BadRequestException(
          'Wallet request could not be rejected or was already processed',
        );
      }

      const typeLabel = request.type === 'deposit' ? 'Deposit' : 'Withdrawal';
      await this.sendNotificationSafely(
        request.user_id,
        `${typeLabel} Request Rejected`,
        `Your ${request.type} request of ৳${Number(request.amount)} was rejected by admin.${adminNote ? ` Reason: ${adminNote}` : ''}`,
        'payment',
        { requestId, status: 'rejected', type: request.type, adminNote },
      );

      return {
        success: true,
        request: this.formatWalletRequest(rejected),
        message: `${typeLabel} request rejected.`,
      };
    }

    // 3. Approval path: verify balance for withdrawals, claim row, then add/deduct amount
    const amount = Number(request.amount);
    const isDeposit = request.type === 'deposit';
    const finalTransactionId =
      dto.transactionId?.trim() || request.transaction_id || null;

    if (!isDeposit) {
      const { data: profile, error: profErr } = await client
        .from('profiles')
        .select('wallet_balance')
        .eq('id', request.user_id)
        .single();

      if (profErr || !profile) {
        throw new NotFoundException(
          `User profile for "${request.user_id}" not found`,
        );
      }

      const currentBalance = Number(profile.wallet_balance ?? 0);
      if (currentBalance < amount) {
        throw new BadRequestException(
          `Insufficient balance to approve withdrawal. Current: ৳${currentBalance}, requested: ৳${amount}`,
        );
      }
    }

    // Atomically claim the pending request so concurrent verifications cannot double-apply
    const { data: claimed, error: claimErr } = await client
      .from('wallet_requests')
      .update({
        status: 'approved',
        transaction_id: finalTransactionId,
        admin_note: adminNote,
        verified_by: adminId,
        verified_at: now,
        updated_at: now,
      })
      .eq('id', requestId)
      .eq('status', 'pending')
      .select('*')
      .single();

    if (claimErr || !claimed) {
      throw new BadRequestException(
        'Wallet request could not be approved or was already processed',
      );
    }

    const delta = isDeposit ? amount : -amount;
    const ledgerNote =
      request.note ||
      `${isDeposit ? 'Approved deposit' : 'Approved withdrawal'}${finalTransactionId ? ` (TrxID: ${finalTransactionId})` : ''}`;

    let balanceResult: {
      previousBalance: number;
      newBalance: number;
      transactionId: string | null;
    };

    try {
      balanceResult = await this.applyBalanceChange(
        request.user_id,
        delta,
        request.type,
        {
          note: ledgerNote,
          transactionId: finalTransactionId,
        },
      );
    } catch (err) {
      // Roll back claim if balance update failed
      await client
        .from('wallet_requests')
        .update({
          status: 'pending',
          transaction_id: request.transaction_id ?? null,
          admin_note: request.admin_note ?? null,
          verified_by: null,
          verified_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', requestId);
      throw err;
    }

    let finalRequest = claimed;
    if (balanceResult.transactionId) {
      const { data: linked } = await client
        .from('wallet_requests')
        .update({ ledger_transaction_id: balanceResult.transactionId })
        .eq('id', requestId)
        .select('*')
        .single();
      if (linked) {
        finalRequest = linked;
      }
    }

    const typeLabel = isDeposit ? 'Deposit' : 'Withdrawal';
    await this.sendNotificationSafely(
      request.user_id,
      `${typeLabel} Approved`,
      isDeposit
        ? `Your deposit of ৳${amount} has been verified and added to your wallet. New balance: ৳${balanceResult.newBalance}.`
        : `Your withdrawal of ৳${amount} has been verified and deducted from your wallet. New balance: ৳${balanceResult.newBalance}.`,
      'payment',
      {
        requestId,
        status: 'approved',
        type: request.type,
        amount,
        newBalance: balanceResult.newBalance,
        transactionId: finalTransactionId,
        ledgerTransactionId: balanceResult.transactionId,
      },
    );

    return {
      success: true,
      request: this.formatWalletRequest(finalRequest),
      userId: request.user_id,
      type: request.type,
      amount,
      previousBalance: balanceResult.previousBalance,
      newBalance: balanceResult.newBalance,
      ledgerTransactionId: balanceResult.transactionId,
      message: isDeposit
        ? `Deposit of ৳${amount} verified and added to wallet.`
        : `Withdrawal of ৳${amount} verified and deducted from wallet.`,
    };
  }

  // ─── 6. Lock Escrow (Order Creation) ────────────────────────────────────────

  async lockEscrow(
    buyerIdOrOrderId: string,
    amountOrBuyerId: number | string,
    orderIdOrAmount?: string | number,
  ) {
    let orderId: string;
    let buyerId: string;
    let amount: number;

    // Support both signatures:
    // lockEscrow(orderId, buyerId, amount) AND lockEscrow(buyerId, amount, orderId)
    if (typeof amountOrBuyerId === 'string') {
      orderId = buyerIdOrOrderId;
      buyerId = amountOrBuyerId;
      amount = Number(orderIdOrAmount);
    } else {
      buyerId = buyerIdOrOrderId;
      amount = Number(amountOrBuyerId);
      orderId = String(orderIdOrAmount || `ord-${Date.now()}`);
    }

    this.logger.log(
      `Locking escrow: Order ${orderId}, Buyer ${buyerId}, Amount ৳${amount}`,
    );

    if (
      this.escrowService &&
      typeof (this.prisma as any)?.$transaction === 'function'
    ) {
      return this.escrowService.lockDirectEscrow({
        buyerId,
        sourceType: 'direct',
        orderId,
        amount,
      });
    }

    const client = this.supabaseService.getAdminClient();

    // 1. Deduct from buyer wallet
    await this.applyBalanceChange(buyerId, -amount, 'escrow', {
      orderId,
      note: `Escrow hold for order #${orderId}`,
      clampZeroOnDebit: true,
    });

    // 2. Insert into escrow_locks table (status: locked)
    const { error: lockErr } = await client
      .from('escrow_locks')
      .upsert(
        {
          order_id: orderId,
          buyer_id: buyerId,
          amount,
          status: 'locked',
          created_at: new Date().toISOString(),
          deleted_at: null,
          deleted_by: null,
        },
        { onConflict: 'order_id' },
      )
      .select()
      .single();

    if (lockErr) {
      this.logger.warn(`Could not save to escrow_locks: ${lockErr.message}`);
    }

    return {
      success: true,
      orderId,
      buyerId,
      amount,
      status: 'locked',
      message: `Escrow of ৳${amount} locked successfully for order #${orderId}.`,
    };
  }

  // ─── 7. Release Escrow (Order Delivery) ─────────────────────────────────────

  async releaseEscrow(orderId: string, customAmount?: number) {
    this.logger.log(`Releasing escrow for Order #${orderId}`);
    if (
      this.escrowService &&
      typeof (this.prisma as any)?.$transaction === 'function'
    ) {
      return this.escrowService.releaseEscrow({
        orderId,
        customAmount,
      });
    }
    const client = this.supabaseService.getAdminClient();

    const { data: lock } = await client
      .from('escrow_locks')
      .select('*')
      .eq('order_id', orderId)
      .maybeSingle();

    const { data: order, error: orderErr } = await client
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .single();

    if (orderErr || !order) {
      throw new NotFoundException(`Order with ID "${orderId}" not found`);
    }

    if (lock?.status && lock.status !== 'locked') {
      throw new BadRequestException(
        `Escrow for order "${orderId}" has already been ${lock.status}`,
      );
    }

    const totalAmount =
      customAmount ??
      (lock
        ? Number(lock.amount)
        : Number(order.final_price) * Number(order.quantity));

    const commission = Number(order.commission ?? 0.0);
    const netPayout = Math.max(0, totalAmount - commission);

    await this.applyBalanceChange(order.farmer_id, netPayout, 'release', {
      orderId,
      note: `Escrow release for order #${orderId} (Net after ৳${commission} fee)`,
    });

    await client
      .from('escrow_locks')
      .update({ status: 'released' })
      .eq('order_id', orderId);

    return {
      success: true,
      orderId,
      farmerId: order.farmer_id,
      amount: totalAmount,
      commission,
      netPayout,
      status: 'released',
      message: `Escrow released. Credited ৳${netPayout} to farmer after ৳${commission} fee.`,
    };
  }

  // ─── 8. Refund Escrow (Order Cancellation) ──────────────────────────────────

  async refundEscrow(orderId: string) {
    this.logger.log(`Refunding escrow for Order #${orderId}`);
    if (
      this.escrowService &&
      typeof (this.prisma as any)?.$transaction === 'function'
    ) {
      return this.escrowService.refundEscrow({ orderId });
    }
    const client = this.supabaseService.getAdminClient();

    const { data: lock } = await client
      .from('escrow_locks')
      .select('*')
      .eq('order_id', orderId)
      .maybeSingle();

    const { data: order, error: orderErr } = await client
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .single();

    if (orderErr || !order) {
      throw new NotFoundException(`Order with ID "${orderId}" not found`);
    }

    if (lock?.status && lock.status !== 'locked') {
      throw new BadRequestException(
        `Escrow for order "${orderId}" has already been ${lock.status}`,
      );
    }

    const refundAmount = lock
      ? Number(lock.amount)
      : Number(order.final_price) * Number(order.quantity);

    await this.applyBalanceChange(order.buyer_id, refundAmount, 'refund', {
      orderId,
      note: `Escrow refund for cancelled order #${orderId}`,
    });

    await client
      .from('escrow_locks')
      .update({ status: 'refunded' })
      .eq('order_id', orderId);

    return {
      success: true,
      orderId,
      buyerId: order.buyer_id,
      amount: refundAmount,
      status: 'refunded',
      message: `Escrow of ৳${refundAmount} refunded to buyer.`,
    };
  }

  // ─── 9. Transaction History ─────────────────────────────────────────────────

  async getTransactions(userId: string, query?: QueryTransactionDto) {
    const client = this.supabaseService.getAdminClient();

    let dbQuery = excludeSoftDeleted(
      client
        .from('transactions')
        .select('*', { count: 'exact' })
        .eq('user_id', userId),
    );

    if (query?.type && query.type !== 'all') {
      dbQuery = dbQuery.eq('type', query.type);
    }

    const page = query?.page && query.page > 0 ? query.page : 1;
    const limit = query?.limit && query.limit > 0 ? query.limit : 10;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    dbQuery = dbQuery.order('created_at', { ascending: false }).range(from, to);

    const { data, count, error } = await dbQuery;

    if (error) {
      this.logger.error(`Failed to list transactions for ${userId}`, error);
      throw new InternalServerErrorException('Failed to retrieve transactions');
    }

    const total = count ?? (data?.length || 0);
    const totalPages = Math.ceil(total / limit);

    return {
      data: (data || []).map((row) => this.formatTransaction(row)),
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  // ─── 10. Active Escrow Locks ────────────────────────────────────────────────

  async getEscrowLocks(userId: string) {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client.from('escrow_locks').select('*').eq('buyer_id', userId),
    ).order('created_at', { ascending: false });

    if (error) {
      this.logger.error(`Failed to get escrow locks for ${userId}`, error);
      throw new InternalServerErrorException('Failed to retrieve escrow locks');
    }

    return (data || []).map((row) => this.formatEscrow(row));
  }

  // ─── 11. Escrow Details for an Order (Participant Only) ─────────────────────

  async getEscrowByOrderId(orderId: string, userId: string, userRole?: string) {
    const client = this.supabaseService.getAdminClient();

    const { data: order, error: orderErr } = await excludeSoftDeleted(
      client.from('orders').select('*').eq('id', orderId),
    ).single();

    if (orderErr || !order) {
      throw new NotFoundException(`Order with ID "${orderId}" not found`);
    }

    const isParticipant =
      order.buyer_id === userId ||
      order.farmer_id === userId ||
      userRole?.toUpperCase() === 'ADMIN';

    if (!isParticipant) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this order',
      );
    }

    const { data: lock } = await excludeSoftDeleted(
      client.from('escrow_locks').select('*').eq('order_id', orderId),
    ).maybeSingle();

    const { data: transactions } = await excludeSoftDeleted(
      client.from('transactions').select('*').eq('order_id', orderId),
    ).order('created_at', { ascending: false });

    return {
      orderId,
      buyerId: order.buyer_id,
      farmerId: order.farmer_id,
      orderStatus: order.status,
      totalAmount: Number(order.final_price) * Number(order.quantity),
      commission: Number(order.commission),
      escrowLock: lock ? this.formatEscrow(lock) : null,
      transactions: (transactions || []).map((t) => this.formatTransaction(t)),
    };
  }
}

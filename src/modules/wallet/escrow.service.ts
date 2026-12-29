import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

export interface WalletBalances {
  id: string;
  user_id: string;
  balance: number;
  total_balance: number;
  available_balance: number;
  reserved_balance: number;
  escrow_locked_balance: number;
  total_deposited: number;
  total_withdrawn: number;
  status: string;
}

export interface CommissionCalculation {
  orderAmount: number;
  commissionRate: number;
  commissionAmount: number;
  farmerPayout: number;
}

@Injectable()
export class EscrowService {
  private readonly logger = new Logger(EscrowService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  private round2(val: number | string | null | undefined): number {
    return Number(Number(val ?? 0).toFixed(2));
  }

  private async notifySafely(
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
        `Notification delivery failed for ${userId}: ${err.message}`,
      );
    }
  }

  /**
   * Lock and load a user's wallet inside an active PostgreSQL transaction.
   * Initializes the wallet row from profiles if it does not yet exist.
   */
  private async lockWallet(tx: any, userId: string): Promise<WalletBalances> {
    const rows: any[] = await tx.$queryRawUnsafe(
      `SELECT id, user_id, balance, total_balance, available_balance, reserved_balance, escrow_locked_balance, total_deposited, total_withdrawn, status
       FROM wallets WHERE user_id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
      userId,
    );

    if (rows && rows.length > 0) {
      const w = rows[0];
      return {
        id: w.id,
        user_id: w.user_id,
        balance: this.round2(w.balance),
        total_balance: this.round2(w.total_balance),
        available_balance: this.round2(w.available_balance),
        reserved_balance: this.round2(w.reserved_balance),
        escrow_locked_balance: this.round2(w.escrow_locked_balance),
        total_deposited: this.round2(w.total_deposited),
        total_withdrawn: this.round2(w.total_withdrawn),
        status: w.status ?? 'active',
      };
    }

    const profiles: any[] = await tx.$queryRawUnsafe(
      `SELECT id, wallet_balance FROM profiles WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
      userId,
    );

    if (!profiles || profiles.length === 0) {
      throw new NotFoundException(`User profile for "${userId}" not found`);
    }

    const initial = this.round2(profiles[0].wallet_balance ?? 0);
    const inserted: any[] = await tx.$queryRawUnsafe(
      `INSERT INTO wallets (user_id, balance, total_balance, available_balance, reserved_balance, escrow_locked_balance, status, deleted_at)
       VALUES ($1::uuid, $2, $2, $2, 0, 0, 'active', NULL)
       ON CONFLICT (user_id) DO UPDATE SET deleted_at = NULL, updated_at = NOW()
       RETURNING id, user_id, balance, total_balance, available_balance, reserved_balance, escrow_locked_balance, total_deposited, total_withdrawn, status`,
      userId,
      initial,
    );

    const w = inserted[0];
    return {
      id: w.id,
      user_id: w.user_id,
      balance: this.round2(w.balance),
      total_balance: this.round2(w.total_balance),
      available_balance: this.round2(w.available_balance),
      reserved_balance: this.round2(w.reserved_balance),
      escrow_locked_balance: this.round2(w.escrow_locked_balance),
      total_deposited: this.round2(w.total_deposited),
      total_withdrawn: this.round2(w.total_withdrawn),
      status: w.status ?? 'active',
    };
  }

  /**
   * Persist updated wallet balances and keep profiles.wallet_balance synced with available_balance.
   */
  private async updateWalletBalances(
    tx: any,
    wallet: WalletBalances,
    next: {
      totalBalance: number;
      availableBalance: number;
      reservedBalance: number;
      escrowLockedBalance: number;
    },
  ): Promise<void> {
    const total = this.round2(next.totalBalance);
    const available = this.round2(next.availableBalance);
    const reserved = this.round2(next.reservedBalance);
    const escrowLocked = this.round2(next.escrowLockedBalance);

    if (total < 0 || available < 0 || reserved < 0 || escrowLocked < 0) {
      throw new BadRequestException(
        'Operation would result in a negative wallet balance',
      );
    }

    await tx.$queryRawUnsafe(
      `UPDATE wallets
       SET balance = $2,
           total_balance = $3,
           available_balance = $4,
           reserved_balance = $5,
           escrow_locked_balance = $6,
           updated_at = NOW()
       WHERE id = $1::uuid AND deleted_at IS NULL`,
      wallet.id,
      available,
      total,
      available,
      reserved,
      escrowLocked,
    );

    await tx.$queryRawUnsafe(
      `UPDATE profiles SET wallet_balance = $2, updated_at = NOW() WHERE id = $1::uuid AND deleted_at IS NULL`,
      wallet.user_id,
      available,
    );
  }

  private async insertWalletTransaction(
    tx: any,
    params: {
      walletId: string;
      userId: string;
      orderId?: string | null;
      type: string;
      direction: string;
      amount: number;
      balanceBefore: number;
      balanceAfter: number;
      referenceType: string;
      referenceId?: string | null;
      idempotencyKey?: string | null;
      note: string;
      metadata?: Record<string, any>;
    },
  ): Promise<string> {
    const rows: any[] = await tx.$queryRawUnsafe(
      `INSERT INTO transactions (
        wallet_id, user_id, order_id, type, direction, amount,
        balance_before, balance_after, reference_type, reference_id,
        idempotency_key, status, note, metadata, created_at
      ) VALUES (
        $1::uuid, $2::uuid, $3::uuid, $4, $5, $6,
        $7, $8, $9, $10::uuid,
        $11, 'completed', $12, $13::jsonb, NOW()
      ) RETURNING id`,
      params.walletId,
      params.userId,
      params.orderId ?? null,
      params.type,
      params.direction,
      this.round2(params.amount),
      this.round2(params.balanceBefore),
      this.round2(params.balanceAfter),
      params.referenceType,
      params.referenceId ?? null,
      params.idempotencyKey ?? null,
      params.note,
      JSON.stringify(params.metadata ?? {}),
    );
    return rows[0]?.id;
  }

  private async insertEscrowTransaction(
    tx: any,
    params: {
      escrowId?: string | null;
      orderId?: string | null;
      buyerId: string;
      farmerId?: string | null;
      action: string;
      amount: number;
      referenceId?: string | null;
      idempotencyKey?: string | null;
      note: string;
      metadata?: Record<string, any>;
    },
  ): Promise<string> {
    const rows: any[] = await tx.$queryRawUnsafe(
      `INSERT INTO escrow_transactions (
        escrow_id, order_id, buyer_id, farmer_id, action, amount,
        reference_id, idempotency_key, note, metadata, created_at
      ) VALUES (
        $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6,
        $7, $8, $9, $10::jsonb, NOW()
      ) RETURNING id`,
      params.escrowId ?? null,
      params.orderId ?? null,
      params.buyerId,
      params.farmerId ?? null,
      params.action,
      this.round2(params.amount),
      params.referenceId ?? null,
      params.idempotencyKey ?? null,
      params.note,
      JSON.stringify(params.metadata ?? {}),
    );
    return rows[0]?.id;
  }

  private async findIdempotentEscrowTx(
    tx: any,
    idempotencyKey?: string,
  ): Promise<any | null> {
    if (!idempotencyKey) return null;
    const rows: any[] = await tx.$queryRawUnsafe(
      `SELECT * FROM escrow_transactions WHERE idempotency_key = $1 AND deleted_at IS NULL LIMIT 1`,
      idempotencyKey,
    );
    return rows?.[0] ?? null;
  }

  // ─── Policy & Commission Helpers ────────────────────────────────────────────

  async getPolicy(): Promise<{
    commissionRate: number;
    auctionWinnerCancelPenaltyRate: number;
    confirmedOrderCancelPenaltyRate: number;
    activeBidCancelAllowed: boolean;
  }> {
    try {
      const rows: any[] = await this.prisma.$queryRawUnsafe(
        `SELECT * FROM financial_policies WHERE policy_key = 'default' AND deleted_at IS NULL LIMIT 1`,
      );
      if (rows && rows.length > 0) {
        const p = rows[0];
        return {
          commissionRate: Number(p.commission_rate ?? 0.02),
          auctionWinnerCancelPenaltyRate: Number(
            p.auction_winner_cancel_penalty_rate ?? 0.05,
          ),
          confirmedOrderCancelPenaltyRate: Number(
            p.confirmed_order_cancel_penalty_rate ?? 0,
          ),
          activeBidCancelAllowed: Boolean(p.active_bid_cancel_allowed),
        };
      }
    } catch {
      // Fallback to env/default if table not migrated in test environment
    }

    return {
      commissionRate: Number(process.env.COMMISSION_RATE || 0.02),
      auctionWinnerCancelPenaltyRate: Number(
        process.env.AUCTION_WINNER_CANCEL_PENALTY_RATE || 0.05,
      ),
      confirmedOrderCancelPenaltyRate: Number(
        process.env.CONFIRMED_ORDER_CANCEL_PENALTY_RATE || 0,
      ),
      activeBidCancelAllowed: false,
    };
  }

  async updatePolicy(
    adminId: string,
    updates: {
      commissionRate?: number;
      auctionWinnerCancelPenaltyRate?: number;
      confirmedOrderCancelPenaltyRate?: number;
      activeBidCancelAllowed?: boolean;
    },
  ) {
    const current = await this.getPolicy();
    const next = {
      commissionRate: updates.commissionRate ?? current.commissionRate,
      auctionWinnerCancelPenaltyRate:
        updates.auctionWinnerCancelPenaltyRate ??
        current.auctionWinnerCancelPenaltyRate,
      confirmedOrderCancelPenaltyRate:
        updates.confirmedOrderCancelPenaltyRate ??
        current.confirmedOrderCancelPenaltyRate,
      activeBidCancelAllowed:
        updates.activeBidCancelAllowed ?? current.activeBidCancelAllowed,
    };

    await this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(
        `INSERT INTO financial_policies (
          policy_key, commission_rate, auction_winner_cancel_penalty_rate,
          confirmed_order_cancel_penalty_rate, active_bid_cancel_allowed, updated_by, updated_at, deleted_at
        ) VALUES ('default', $1, $2, $3, $4, $5::uuid, NOW(), NULL)
        ON CONFLICT (policy_key) DO UPDATE SET
          commission_rate = EXCLUDED.commission_rate,
          auction_winner_cancel_penalty_rate = EXCLUDED.auction_winner_cancel_penalty_rate,
          confirmed_order_cancel_penalty_rate = EXCLUDED.confirmed_order_cancel_penalty_rate,
          active_bid_cancel_allowed = EXCLUDED.active_bid_cancel_allowed,
          updated_by = EXCLUDED.updated_by,
          deleted_at = NULL,
          updated_at = NOW()`,
        next.commissionRate,
        next.auctionWinnerCancelPenaltyRate,
        next.confirmedOrderCancelPenaltyRate,
        next.activeBidCancelAllowed,
        adminId,
      );

      await this.recordAuditLogTx(tx, {
        adminId,
        action: 'UPDATE_FINANCIAL_POLICY',
        entityType: 'financial_policy',
        details: { previous: current, updated: next },
      });
    });

    return next;
  }

  async calculateCommission(
    orderAmount: number,
    overrideRate?: number,
  ): Promise<CommissionCalculation> {
    const amount = this.round2(orderAmount);
    if (amount < 0) {
      throw new BadRequestException('Order amount cannot be negative');
    }
    const rate =
      overrideRate !== undefined
        ? overrideRate
        : (await this.getPolicy()).commissionRate;
    const commissionAmount = this.round2(amount * rate);
    const farmerPayout = this.round2(Math.max(0, amount - commissionAmount));
    return {
      orderAmount: amount,
      commissionRate: rate,
      commissionAmount,
      farmerPayout,
    };
  }

  private async recordAuditLogTx(
    tx: any,
    params: {
      adminId?: string | null;
      action: string;
      entityType: string;
      entityId?: string | null;
      details?: Record<string, any>;
    },
  ): Promise<void> {
    await tx.$queryRawUnsafe(
      `INSERT INTO audit_logs (admin_id, action, entity_type, entity_id, details, created_at)
       VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb, NOW())`,
      params.adminId ?? null,
      params.action,
      params.entityType,
      params.entityId ?? null,
      JSON.stringify(params.details ?? {}),
    );
  }

  // ─── 1. Reserve Bid Amount (Auction) ────────────────────────────────────────

  async reserveBidAmount(params: {
    buyerId: string;
    productId: string;
    amount: number;
    bidId?: string | null;
    idempotencyKey?: string;
  }) {
    const amount = this.round2(params.amount);
    if (amount <= 0) {
      throw new BadRequestException('Reservation amount must be positive');
    }

    return this.prisma.$transaction(async (tx: any) => {
      const existingIdem = await this.findIdempotentEscrowTx(
        tx,
        params.idempotencyKey,
      );
      if (existingIdem) {
        return {
          idempotent: true,
          reservationId: existingIdem.metadata?.reservationId ?? null,
          amount: this.round2(existingIdem.amount),
          status: 'reserved',
        };
      }

      const wallet = await this.lockWallet(tx, params.buyerId);
      if (wallet.status === 'frozen') {
        throw new ForbiddenException(
          'Your wallet is currently frozen and cannot reserve funds for bids',
        );
      }

      // Check existing reservation for this (product_id, buyer_id)
      const existingResRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM bid_reservations WHERE product_id = $1::uuid AND buyer_id = $2::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.productId,
        params.buyerId,
      );

      if (existingResRows && existingResRows.length > 0) {
        const existingRes = existingResRows[0];
        if (existingRes.status === 'reserved') {
          // Delegate to incremental increase inside the same transaction
          return this.increaseBidReservationTx(tx, wallet, existingRes, {
            buyerId: params.buyerId,
            productId: params.productId,
            newAmount: amount,
            bidId: params.bidId,
            idempotencyKey: params.idempotencyKey,
          });
        }
      }

      if (wallet.available_balance < amount) {
        throw new BadRequestException(
          `Insufficient available wallet balance to place bid. Available: ৳${wallet.available_balance}, required: ৳${amount}`,
        );
      }

      const newAvailable = this.round2(wallet.available_balance - amount);
      const newReserved = this.round2(wallet.reserved_balance + amount);

      await this.updateWalletBalances(tx, wallet, {
        totalBalance: wallet.total_balance,
        availableBalance: newAvailable,
        reservedBalance: newReserved,
        escrowLockedBalance: wallet.escrow_locked_balance,
      });

      const resRows: any[] = await tx.$queryRawUnsafe(
        `INSERT INTO bid_reservations (
          product_id, bid_id, buyer_id, wallet_id, amount, status, idempotency_key, created_at, updated_at, deleted_at
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, 'reserved', $6, NOW(), NOW(), NULL)
        ON CONFLICT (product_id, buyer_id) DO UPDATE SET
          bid_id = COALESCE(EXCLUDED.bid_id, bid_reservations.bid_id),
          amount = EXCLUDED.amount,
          status = 'reserved',
          idempotency_key = EXCLUDED.idempotency_key,
          released_at = NULL,
          converted_at = NULL,
          deleted_at = NULL,
          updated_at = NOW()
        RETURNING *`,
        params.productId,
        params.bidId ?? null,
        params.buyerId,
        wallet.id,
        amount,
        params.idempotencyKey ?? null,
      );

      const reservation = resRows[0];

      await this.insertWalletTransaction(tx, {
        walletId: wallet.id,
        userId: params.buyerId,
        type: 'bid_reserve',
        direction: 'reserve',
        amount,
        balanceBefore: wallet.available_balance,
        balanceAfter: newAvailable,
        referenceType: 'auction_bid',
        referenceId: params.productId,
        idempotencyKey: params.idempotencyKey
          ? `wt:${params.idempotencyKey}`
          : null,
        note: `Reserved ৳${amount} for auction bid on product #${params.productId}`,
        metadata: {
          reservationId: reservation.id,
          productId: params.productId,
          bidId: params.bidId ?? null,
        },
      });

      await this.insertEscrowTransaction(tx, {
        buyerId: params.buyerId,
        action: 'reserve_bid',
        amount,
        referenceId: params.productId,
        idempotencyKey: params.idempotencyKey ?? null,
        note: `Reserved ৳${amount} for auction bid`,
        metadata: {
          reservationId: reservation.id,
          productId: params.productId,
        },
      });

      return {
        idempotent: false,
        reservationId: reservation.id,
        amount,
        availableBalance: newAvailable,
        reservedBalance: newReserved,
        status: 'reserved',
      };
    });
  }

  // ─── 2. Increase Bid Reservation (Additional Delta Only) ────────────────────

  async increaseBidReservation(params: {
    buyerId: string;
    productId: string;
    newAmount: number;
    bidId?: string | null;
    idempotencyKey?: string;
  }) {
    const newAmount = this.round2(params.newAmount);
    if (newAmount <= 0) {
      throw new BadRequestException('New bid amount must be positive');
    }

    return this.prisma.$transaction(async (tx: any) => {
      const existingIdem = await this.findIdempotentEscrowTx(
        tx,
        params.idempotencyKey,
      );
      if (existingIdem) {
        return {
          idempotent: true,
          reservationId: existingIdem.metadata?.reservationId ?? null,
          amount: newAmount,
          additionalReserved: this.round2(existingIdem.amount),
          status: 'reserved',
        };
      }

      const wallet = await this.lockWallet(tx, params.buyerId);
      if (wallet.status === 'frozen') {
        throw new ForbiddenException(
          'Your wallet is currently frozen and cannot reserve funds for bids',
        );
      }

      const resRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM bid_reservations WHERE product_id = $1::uuid AND buyer_id = $2::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.productId,
        params.buyerId,
      );

      if (!resRows || resRows.length === 0 || resRows[0].status !== 'reserved') {
        throw new BadRequestException(
          'No active bid reservation found to increase',
        );
      }

      return this.increaseBidReservationTx(tx, wallet, resRows[0], {
        ...params,
        newAmount,
      });
    });
  }

  private async increaseBidReservationTx(
    tx: any,
    wallet: WalletBalances,
    existingRes: any,
    params: {
      buyerId: string;
      productId: string;
      newAmount: number;
      bidId?: string | null;
      idempotencyKey?: string;
    },
  ) {
    const previousAmount = this.round2(existingRes.amount);
    const delta = this.round2(params.newAmount - previousAmount);

    if (delta <= 0) {
      throw new BadRequestException(
        `New bid amount (৳${params.newAmount}) must exceed your current reserved bid (৳${previousAmount})`,
      );
    }

    if (wallet.available_balance < delta) {
      throw new BadRequestException(
        `Insufficient available wallet balance for bid increase. Additional required: ৳${delta}, available: ৳${wallet.available_balance}`,
      );
    }

    const newAvailable = this.round2(wallet.available_balance - delta);
    const newReserved = this.round2(wallet.reserved_balance + delta);

    await this.updateWalletBalances(tx, wallet, {
      totalBalance: wallet.total_balance,
      availableBalance: newAvailable,
      reservedBalance: newReserved,
      escrowLockedBalance: wallet.escrow_locked_balance,
    });

    await tx.$queryRawUnsafe(
      `UPDATE bid_reservations
       SET amount = $2,
           bid_id = COALESCE($3::uuid, bid_id),
           updated_at = NOW()
       WHERE id = $1::uuid`,
      existingRes.id,
      params.newAmount,
      params.bidId ?? null,
    );

    await this.insertWalletTransaction(tx, {
      walletId: wallet.id,
      userId: params.buyerId,
      type: 'bid_reserve',
      direction: 'reserve',
      amount: delta,
      balanceBefore: wallet.available_balance,
      balanceAfter: newAvailable,
      referenceType: 'auction_bid',
      referenceId: params.productId,
      idempotencyKey: params.idempotencyKey
        ? `wt:${params.idempotencyKey}`
        : null,
      note: `Reserved additional ৳${delta} for increased bid (total ৳${params.newAmount}) on product #${params.productId}`,
      metadata: {
        reservationId: existingRes.id,
        previousAmount,
        newAmount: params.newAmount,
        delta,
      },
    });

    await this.insertEscrowTransaction(tx, {
      buyerId: params.buyerId,
      action: 'increase_bid_reserve',
      amount: delta,
      referenceId: params.productId,
      idempotencyKey: params.idempotencyKey ?? null,
      note: `Increased bid reservation by ৳${delta} to ৳${params.newAmount}`,
      metadata: {
        reservationId: existingRes.id,
        previousAmount,
        newAmount: params.newAmount,
      },
    });

    return {
      idempotent: false,
      reservationId: existingRes.id,
      amount: params.newAmount,
      additionalReserved: delta,
      availableBalance: newAvailable,
      reservedBalance: newReserved,
      status: 'reserved',
    };
  }

  // ─── 3. Release Bid Reservation (Outbid / Lost / Cancelled) ─────────────────

  async releaseBidReservation(params: {
    buyerId: string;
    productId: string;
    reason?: string;
    idempotencyKey?: string;
  }) {
    return this.prisma.$transaction(async (tx: any) => {
      const existingIdem = await this.findIdempotentEscrowTx(
        tx,
        params.idempotencyKey,
      );
      if (existingIdem) {
        return {
          idempotent: true,
          releasedAmount: this.round2(existingIdem.amount),
          status: 'released',
        };
      }

      const resRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM bid_reservations WHERE product_id = $1::uuid AND buyer_id = $2::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.productId,
        params.buyerId,
      );

      if (!resRows || resRows.length === 0) {
        return { idempotent: true, releasedAmount: 0, status: 'none' };
      }

      const reservation = resRows[0];
      if (reservation.status !== 'reserved') {
        // Already released or converted — never release twice
        return {
          idempotent: true,
          releasedAmount: 0,
          status: reservation.status,
        };
      }

      const releaseAmount = this.round2(reservation.amount);
      const wallet = await this.lockWallet(tx, params.buyerId);

      const newReserved = this.round2(
        Math.max(0, wallet.reserved_balance - releaseAmount),
      );
      const newAvailable = this.round2(
        wallet.available_balance + releaseAmount,
      );

      await this.updateWalletBalances(tx, wallet, {
        totalBalance: wallet.total_balance,
        availableBalance: newAvailable,
        reservedBalance: newReserved,
        escrowLockedBalance: wallet.escrow_locked_balance,
      });

      const nextStatus =
        params.reason === 'cancelled' ? 'cancelled' : 'released';

      await tx.$queryRawUnsafe(
        `UPDATE bid_reservations
         SET status = $2, released_at = NOW(), updated_at = NOW()
         WHERE id = $1::uuid`,
        reservation.id,
        nextStatus,
      );

      await this.insertWalletTransaction(tx, {
        walletId: wallet.id,
        userId: params.buyerId,
        type: 'bid_release',
        direction: 'release',
        amount: releaseAmount,
        balanceBefore: wallet.available_balance,
        balanceAfter: newAvailable,
        referenceType: 'auction_bid',
        referenceId: params.productId,
        idempotencyKey: params.idempotencyKey
          ? `wt:${params.idempotencyKey}`
          : null,
        note: `Released ৳${releaseAmount} bid reservation (${params.reason || 'outbid'}) for product #${params.productId}`,
        metadata: {
          reservationId: reservation.id,
          reason: params.reason || 'outbid',
        },
      });

      await this.insertEscrowTransaction(tx, {
        buyerId: params.buyerId,
        action: 'release_bid_reserve',
        amount: releaseAmount,
        referenceId: params.productId,
        idempotencyKey: params.idempotencyKey ?? null,
        note: `Released bid reservation (${params.reason || 'outbid'})`,
        metadata: {
          reservationId: reservation.id,
          reason: params.reason || 'outbid',
        },
      });

      return {
        idempotent: false,
        reservationId: reservation.id,
        releasedAmount: releaseAmount,
        availableBalance: newAvailable,
        reservedBalance: newReserved,
        status: nextStatus,
      };
    });
  }

  /**
   * Release all active bid reservations for an auction (e.g. losing bidders or cancelled auction).
   */
  async releaseAllAuctionReservations(
    productId: string,
    excludeBuyerId?: string,
    reason = 'lost',
  ) {
    const rows: any[] = await this.prisma.$queryRawUnsafe(
      `SELECT buyer_id FROM bid_reservations WHERE product_id = $1::uuid AND status = 'reserved' AND deleted_at IS NULL`,
      productId,
    );

    const results: any[] = [];
    for (const row of rows || []) {
      if (excludeBuyerId && row.buyer_id === excludeBuyerId) continue;
      const res = await this.releaseBidReservation({
        buyerId: row.buyer_id,
        productId,
        reason,
        idempotencyKey: `release-auction-${productId}-${row.buyer_id}-${reason}`,
      });
      results.push({ buyerId: row.buyer_id, ...res });
    }
    return results;
  }

  // ─── 4. Convert Reservation to Escrow (Auction Winner) ──────────────────────

  async convertReservationToEscrow(params: {
    buyerId: string;
    farmerId: string;
    productId: string;
    orderId: string;
    amount: number;
    idempotencyKey?: string;
  }) {
    const amount = this.round2(params.amount);

    return this.prisma.$transaction(async (tx: any) => {
      const existingEscrow: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM escrow_locks WHERE order_id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );
      if (existingEscrow && existingEscrow.length > 0) {
        return {
          idempotent: true,
          escrowId: existingEscrow[0].id,
          orderId: params.orderId,
          buyerId: params.buyerId,
          amount: this.round2(existingEscrow[0].amount),
          status: existingEscrow[0].status,
        };
      }

      const resRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM bid_reservations WHERE product_id = $1::uuid AND buyer_id = $2::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.productId,
        params.buyerId,
      );

      if (!resRows || resRows.length === 0) {
        throw new BadRequestException(
          `No bid reservation found for winning buyer on product "${params.productId}"`,
        );
      }

      const reservation = resRows[0];
      if (reservation.status !== 'reserved') {
        throw new ConflictException(
          `Bid reservation is already "${reservation.status}" and cannot be converted`,
        );
      }

      const reservedAmount = this.round2(reservation.amount);
      if (reservedAmount < amount) {
        throw new BadRequestException(
          `Reserved amount (৳${reservedAmount}) is less than winning amount (৳${amount})`,
        );
      }

      const wallet = await this.lockWallet(tx, params.buyerId);
      if (wallet.reserved_balance < amount) {
        throw new BadRequestException(
          `Insufficient reserved balance. Reserved: ৳${wallet.reserved_balance}, required: ৳${amount}`,
        );
      }

      // Move reserved_balance -> escrow_locked_balance WITHOUT deducting available_balance again
      const newReserved = this.round2(wallet.reserved_balance - amount);
      const newEscrowLocked = this.round2(
        wallet.escrow_locked_balance + amount,
      );

      await this.updateWalletBalances(tx, wallet, {
        totalBalance: wallet.total_balance,
        availableBalance: wallet.available_balance,
        reservedBalance: newReserved,
        escrowLockedBalance: newEscrowLocked,
      });

      await tx.$queryRawUnsafe(
        `UPDATE bid_reservations
         SET status = 'converted_to_escrow', converted_at = NOW(), updated_at = NOW()
         WHERE id = $1::uuid`,
        reservation.id,
      );

      const escrowRows: any[] = await tx.$queryRawUnsafe(
        `INSERT INTO escrow_locks (
          order_id, buyer_id, farmer_id, source_type, source_id, bid_reservation_id,
          amount, status, idempotency_key, created_at, updated_at
        ) VALUES (
          $1::uuid, $2::uuid, $3::uuid, 'auction', $4::uuid, $5::uuid,
          $6, 'locked', $7, NOW(), NOW()
        ) RETURNING *`,
        params.orderId,
        params.buyerId,
        params.farmerId,
        params.productId,
        reservation.id,
        amount,
        params.idempotencyKey ?? `escrow-auction-${params.orderId}`,
      );

      const escrow = escrowRows[0];

      await this.insertWalletTransaction(tx, {
        walletId: wallet.id,
        userId: params.buyerId,
        orderId: params.orderId,
        type: 'escrow_convert',
        direction: 'lock',
        amount,
        balanceBefore: wallet.available_balance,
        balanceAfter: wallet.available_balance,
        referenceType: 'order',
        referenceId: params.orderId,
        idempotencyKey: params.idempotencyKey
          ? `wt:${params.idempotencyKey}`
          : `wt:convert-${params.orderId}`,
        note: `Converted ৳${amount} auction bid reservation to escrow for order #${params.orderId}`,
        metadata: {
          escrowId: escrow.id,
          reservationId: reservation.id,
          productId: params.productId,
        },
      });

      await this.insertEscrowTransaction(tx, {
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: params.buyerId,
        farmerId: params.farmerId,
        action: 'convert_to_escrow',
        amount,
        referenceId: params.productId,
        idempotencyKey: params.idempotencyKey ?? `et:convert-${params.orderId}`,
        note: `Converted winning auction reservation to escrow`,
        metadata: { reservationId: reservation.id },
      });

      return {
        idempotent: false,
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: params.buyerId,
        farmerId: params.farmerId,
        amount,
        status: 'locked',
      };
    });
  }

  // ─── 5. Lock Negotiation Payment ────────────────────────────────────────────

  async lockNegotiationPayment(params: {
    buyerId: string;
    farmerId: string;
    negotiationId: string;
    orderId: string;
    amount: number;
    idempotencyKey?: string;
  }) {
    return this.lockDirectEscrow({
      buyerId: params.buyerId,
      farmerId: params.farmerId,
      sourceType: 'negotiation',
      sourceId: params.negotiationId,
      orderId: params.orderId,
      amount: params.amount,
      action: 'lock_negotiation',
      idempotencyKey:
        params.idempotencyKey ?? `escrow-neg-${params.negotiationId}-${params.orderId}`,
    });
  }

  // ─── 6. Lock Demand Payment ─────────────────────────────────────────────────

  async lockDemandPayment(params: {
    buyerId: string;
    farmerId: string;
    demandId: string;
    orderId: string;
    amount: number;
    idempotencyKey?: string;
  }) {
    return this.lockDirectEscrow({
      buyerId: params.buyerId,
      farmerId: params.farmerId,
      sourceType: 'demand',
      sourceId: params.demandId,
      orderId: params.orderId,
      amount: params.amount,
      action: 'lock_demand',
      idempotencyKey:
        params.idempotencyKey ?? `escrow-dem-${params.demandId}-${params.orderId}`,
    });
  }

  /**
   * Shared transactional escrow lock from buyer's available_balance -> escrow_locked_balance.
   */
  async lockDirectEscrow(params: {
    buyerId: string;
    farmerId?: string | null;
    sourceType: 'negotiation' | 'demand' | 'direct';
    sourceId?: string | null;
    orderId: string;
    amount: number;
    action?: string;
    idempotencyKey?: string;
  }) {
    const amount = this.round2(params.amount);
    if (amount <= 0) {
      throw new BadRequestException('Escrow lock amount must be positive');
    }

    return this.prisma.$transaction(async (tx: any) => {
      const existingEscrow: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM escrow_locks WHERE order_id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );
      if (existingEscrow && existingEscrow.length > 0) {
        return {
          idempotent: true,
          escrowId: existingEscrow[0].id,
          orderId: params.orderId,
          buyerId: params.buyerId,
          amount: this.round2(existingEscrow[0].amount),
          status: existingEscrow[0].status,
        };
      }

      const wallet = await this.lockWallet(tx, params.buyerId);
      if (wallet.status === 'frozen') {
        throw new ForbiddenException(
          'Your wallet is currently frozen and cannot lock escrow',
        );
      }

      if (wallet.available_balance < amount) {
        throw new BadRequestException(
          `Insufficient available wallet balance for escrow lock. Available: ৳${wallet.available_balance}, required: ৳${amount}`,
        );
      }

      const newAvailable = this.round2(wallet.available_balance - amount);
      const newEscrowLocked = this.round2(
        wallet.escrow_locked_balance + amount,
      );

      await this.updateWalletBalances(tx, wallet, {
        totalBalance: wallet.total_balance,
        availableBalance: newAvailable,
        reservedBalance: wallet.reserved_balance,
        escrowLockedBalance: newEscrowLocked,
      });

      const escrowRows: any[] = await tx.$queryRawUnsafe(
        `INSERT INTO escrow_locks (
          order_id, buyer_id, farmer_id, source_type, source_id,
          amount, status, idempotency_key, created_at, updated_at
        ) VALUES (
          $1::uuid, $2::uuid, $3::uuid, $4, $5::uuid,
          $6, 'locked', $7, NOW(), NOW()
        ) RETURNING *`,
        params.orderId,
        params.buyerId,
        params.farmerId ?? null,
        params.sourceType,
        params.sourceId ?? null,
        amount,
        params.idempotencyKey ?? `escrow-${params.orderId}`,
      );

      const escrow = escrowRows[0];

      await this.insertWalletTransaction(tx, {
        walletId: wallet.id,
        userId: params.buyerId,
        orderId: params.orderId,
        type: 'escrow',
        direction: 'lock',
        amount,
        balanceBefore: wallet.available_balance,
        balanceAfter: newAvailable,
        referenceType: 'order',
        referenceId: params.orderId,
        idempotencyKey: params.idempotencyKey
          ? `wt:${params.idempotencyKey}`
          : `wt:escrow-${params.orderId}`,
        note: `Locked ৳${amount} in escrow for ${params.sourceType} order #${params.orderId}`,
        metadata: {
          escrowId: escrow.id,
          sourceType: params.sourceType,
          sourceId: params.sourceId ?? null,
        },
      });

      await this.insertEscrowTransaction(tx, {
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: params.buyerId,
        farmerId: params.farmerId ?? null,
        action: params.action ?? `lock_${params.sourceType}`,
        amount,
        referenceId: params.sourceId ?? params.orderId,
        idempotencyKey: params.idempotencyKey ?? `et:escrow-${params.orderId}`,
        note: `Locked ৳${amount} in escrow for ${params.sourceType}`,
      });

      return {
        idempotent: false,
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: params.buyerId,
        farmerId: params.farmerId ?? null,
        amount,
        availableBalance: newAvailable,
        escrowLockedBalance: newEscrowLocked,
        status: 'locked',
      };
    });
  }

  // ─── 7. Release Escrow (Delivery Confirmed) ─────────────────────────────────

  async releaseEscrow(params: {
    orderId: string;
    releasedBy?: string;
    customAmount?: number;
    idempotencyKey?: string;
  }) {
    const policy = await this.getPolicy();

    const result = await this.prisma.$transaction(async (tx: any) => {
      const escrowRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM escrow_locks WHERE order_id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );

      if (!escrowRows || escrowRows.length === 0) {
        throw new NotFoundException(
          `Escrow lock for order "${params.orderId}" not found`,
        );
      }

      const escrow = escrowRows[0];

      if (escrow.status === 'disputed') {
        throw new BadRequestException(
          `Escrow for order "${params.orderId}" is under dispute and cannot be released until resolved`,
        );
      }
      if (escrow.status !== 'locked') {
        throw new BadRequestException(
          `Escrow for order "${params.orderId}" has already been ${escrow.status}`,
        );
      }

      const orderRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM orders WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );
      if (!orderRows || orderRows.length === 0) {
        throw new NotFoundException(
          `Order with ID "${params.orderId}" not found`,
        );
      }
      const order = orderRows[0];

      if (order.status === 'cancelled' || order.status === 'disputed') {
        throw new BadRequestException(
          `Cannot release escrow for order in "${order.status}" status`,
        );
      }
      if (order.status === 'completed') {
        throw new BadRequestException(
          `Order "${params.orderId}" is already completed`,
        );
      }

      const totalAmount = this.round2(
        params.customAmount ?? Number(escrow.amount),
      );
      const rate = policy.commissionRate;
      const commissionAmount =
        Number(order.commission) > 0
          ? this.round2(order.commission)
          : this.round2(totalAmount * rate);
      const netPayout = this.round2(
        Math.max(0, totalAmount - commissionAmount),
      );

      // Lock buyer & farmer wallets in deterministic UUID order to avoid deadlocks
      const [firstId, secondId] =
        order.buyer_id <= order.farmer_id
          ? [order.buyer_id, order.farmer_id]
          : [order.farmer_id, order.buyer_id];

      const w1 = await this.lockWallet(tx, firstId);
      const w2 =
        firstId === secondId ? w1 : await this.lockWallet(tx, secondId);
      const buyerWallet = w1.user_id === order.buyer_id ? w1 : w2;
      const farmerWallet = w1.user_id === order.farmer_id ? w1 : w2;

      const buyerEscrowBefore = buyerWallet.escrow_locked_balance;
      if (buyerEscrowBefore < totalAmount) {
        throw new BadRequestException(
          `Buyer escrow locked balance (৳${buyerEscrowBefore}) is less than release amount (৳${totalAmount})`,
        );
      }

      const newBuyerEscrow = this.round2(buyerEscrowBefore - totalAmount);
      const newBuyerTotal = this.round2(
        Math.max(0, buyerWallet.total_balance - totalAmount),
      );

      await this.updateWalletBalances(tx, buyerWallet, {
        totalBalance: newBuyerTotal,
        availableBalance: buyerWallet.available_balance,
        reservedBalance: buyerWallet.reserved_balance,
        escrowLockedBalance: newBuyerEscrow,
      });

      const newFarmerAvailable = this.round2(
        farmerWallet.available_balance + netPayout,
      );
      const newFarmerTotal = this.round2(
        farmerWallet.total_balance + netPayout,
      );

      await this.updateWalletBalances(tx, farmerWallet, {
        totalBalance: newFarmerTotal,
        availableBalance: newFarmerAvailable,
        reservedBalance: farmerWallet.reserved_balance,
        escrowLockedBalance: farmerWallet.escrow_locked_balance,
      });

      await tx.$queryRawUnsafe(
        `UPDATE escrow_locks
         SET status = 'released',
             commission_amount = $2,
             net_payout_amount = $3,
             released_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid`,
        escrow.id,
        commissionAmount,
        netPayout,
      );

      await tx.$queryRawUnsafe(
        `UPDATE orders
         SET status = 'completed',
             escrow_status = 'released',
             commission = $2,
             delivered_at = COALESCE(delivered_at, NOW()),
             completed_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid`,
        params.orderId,
        commissionAmount,
      );

      await tx.$queryRawUnsafe(
        `INSERT INTO commissions (
          order_id, escrow_id, order_amount, commission_rate, commission_amount, farmer_payout, source_type, status, created_at
        ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, 'collected', NOW())
        ON CONFLICT (order_id) DO NOTHING`,
        params.orderId,
        escrow.id,
        totalAmount,
        rate,
        commissionAmount,
        netPayout,
        escrow.source_type ?? order.order_source ?? 'direct',
      );

      await this.insertWalletTransaction(tx, {
        walletId: buyerWallet.id,
        userId: order.buyer_id,
        orderId: params.orderId,
        type: 'escrow_release_debit',
        direction: 'debit',
        amount: totalAmount,
        balanceBefore: buyerEscrowBefore,
        balanceAfter: newBuyerEscrow,
        referenceType: 'order',
        referenceId: params.orderId,
        idempotencyKey: `wt:release-buyer-${params.orderId}`,
        note: `Escrow settled for completed order #${params.orderId}`,
      });

      await this.insertWalletTransaction(tx, {
        walletId: farmerWallet.id,
        userId: order.farmer_id,
        orderId: params.orderId,
        type: 'release',
        direction: 'credit',
        amount: netPayout,
        balanceBefore: farmerWallet.available_balance,
        balanceAfter: newFarmerAvailable,
        referenceType: 'order',
        referenceId: params.orderId,
        idempotencyKey: `wt:release-farmer-${params.orderId}`,
        note: `Escrow payout for order #${params.orderId} (Net after ৳${commissionAmount} commission)`,
        metadata: { commissionAmount, grossAmount: totalAmount },
      });

      await this.insertEscrowTransaction(tx, {
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: order.buyer_id,
        farmerId: order.farmer_id,
        action: 'release_escrow',
        amount: netPayout,
        referenceId: params.orderId,
        idempotencyKey:
          params.idempotencyKey ?? `et:release-${params.orderId}`,
        note: `Released ৳${netPayout} to farmer (commission ৳${commissionAmount})`,
        metadata: {
          releasedBy: params.releasedBy ?? null,
          commissionAmount,
          grossAmount: totalAmount,
        },
      });

      return {
        success: true,
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: order.buyer_id,
        farmerId: order.farmer_id,
        amount: totalAmount,
        commission: commissionAmount,
        netPayout,
        status: 'released',
        message: `Escrow released. Credited ৳${netPayout} to farmer after ৳${commissionAmount} fee.`,
      };
    });

    await this.notifySafely(
      result.farmerId,
      'Delivery Confirmed & Funds Released!',
      `Buyer confirmed delivery for order #${params.orderId}. ৳${result.netPayout} has been credited to your wallet.`,
      'payment',
      { orderId: params.orderId, netPayout: result.netPayout },
    );

    return result;
  }

  // ─── 8. Refund Escrow (Cancellation / Penalty) ──────────────────────────────

  async refundEscrow(params: {
    orderId: string;
    cancelledBy?: string;
    reason?: string;
    applyPenalty?: boolean;
    idempotencyKey?: string;
  }) {
    const policy = await this.getPolicy();

    const result = await this.prisma.$transaction(async (tx: any) => {
      const escrowRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM escrow_locks WHERE order_id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );

      if (!escrowRows || escrowRows.length === 0) {
        throw new NotFoundException(
          `Escrow lock for order "${params.orderId}" not found`,
        );
      }

      const escrow = escrowRows[0];
      if (escrow.status !== 'locked' && escrow.status !== 'disputed') {
        throw new BadRequestException(
          `Escrow for order "${params.orderId}" has already been ${escrow.status}`,
        );
      }

      const orderRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM orders WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );
      if (!orderRows || orderRows.length === 0) {
        throw new NotFoundException(
          `Order with ID "${params.orderId}" not found`,
        );
      }
      const order = orderRows[0];

      const escrowAmount = this.round2(escrow.amount);
      let penaltyAmount = 0;

      if (params.applyPenalty && params.cancelledBy === order.buyer_id) {
        const penaltyRate =
          (escrow.source_type ?? order.order_source) === 'auction'
            ? policy.auctionWinnerCancelPenaltyRate
            : policy.confirmedOrderCancelPenaltyRate;
        penaltyAmount = this.round2(escrowAmount * penaltyRate);
      }

      const refundAmount = this.round2(Math.max(0, escrowAmount - penaltyAmount));
      const buyerWallet = await this.lockWallet(tx, order.buyer_id);

      if (buyerWallet.escrow_locked_balance < escrowAmount) {
        throw new BadRequestException(
          `Insufficient escrow locked balance for refund`,
        );
      }

      const newEscrowLocked = this.round2(
        buyerWallet.escrow_locked_balance - escrowAmount,
      );
      const newAvailable = this.round2(
        buyerWallet.available_balance + refundAmount,
      );
      const newTotal = this.round2(
        Math.max(0, buyerWallet.total_balance - penaltyAmount),
      );

      await this.updateWalletBalances(tx, buyerWallet, {
        totalBalance: newTotal,
        availableBalance: newAvailable,
        reservedBalance: buyerWallet.reserved_balance,
        escrowLockedBalance: newEscrowLocked,
      });

      await tx.$queryRawUnsafe(
        `UPDATE escrow_locks
         SET status = 'refunded',
             penalty_amount = $2,
             refunded_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid`,
        escrow.id,
        penaltyAmount,
      );

      await tx.$queryRawUnsafe(
        `UPDATE orders
         SET status = 'cancelled',
             escrow_status = 'refunded',
             cancelled_at = NOW(),
             cancelled_by = $2::uuid,
             cancellation_reason = $3,
             updated_at = NOW()
         WHERE id = $1::uuid`,
        params.orderId,
        params.cancelledBy ?? null,
        params.reason ?? null,
      );

      if (refundAmount > 0) {
        await this.insertWalletTransaction(tx, {
          walletId: buyerWallet.id,
          userId: order.buyer_id,
          orderId: params.orderId,
          type: 'refund',
          direction: 'credit',
          amount: refundAmount,
          balanceBefore: buyerWallet.available_balance,
          balanceAfter: newAvailable,
          referenceType: 'order',
          referenceId: params.orderId,
          idempotencyKey: `wt:refund-${params.orderId}`,
          note: `Escrow refund of ৳${refundAmount} for cancelled order #${params.orderId}`,
          metadata: { penaltyAmount },
        });
      }

      if (penaltyAmount > 0) {
        await this.insertWalletTransaction(tx, {
          walletId: buyerWallet.id,
          userId: order.buyer_id,
          orderId: params.orderId,
          type: 'penalty',
          direction: 'debit',
          amount: penaltyAmount,
          balanceBefore: buyerWallet.total_balance,
          balanceAfter: newTotal,
          referenceType: 'penalty',
          referenceId: params.orderId,
          idempotencyKey: `wt:penalty-${params.orderId}`,
          note: `Cancellation penalty of ৳${penaltyAmount} for order #${params.orderId}`,
        });
      }

      await this.insertEscrowTransaction(tx, {
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: order.buyer_id,
        farmerId: order.farmer_id,
        action: 'refund_escrow',
        amount: refundAmount,
        referenceId: params.orderId,
        idempotencyKey:
          params.idempotencyKey ?? `et:refund-${params.orderId}`,
        note: `Refunded ৳${refundAmount} to buyer${penaltyAmount > 0 ? ` (penalty ৳${penaltyAmount})` : ''}`,
        metadata: { penaltyAmount, reason: params.reason ?? null },
      });

      return {
        success: true,
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: order.buyer_id,
        amount: refundAmount,
        penaltyAmount,
        status: 'refunded',
        message: `Escrow of ৳${refundAmount} refunded to buyer.`,
      };
    });

    return result;
  }

  // ─── 9. Apply Cancellation Penalty (Standalone) ─────────────────────────────

  async applyCancellationPenalty(params: {
    orderId: string;
    buyerId: string;
    penaltyAmount: number;
    reason?: string;
    idempotencyKey?: string;
  }) {
    const penalty = this.round2(params.penaltyAmount);
    if (penalty <= 0) {
      return { applied: false, penaltyAmount: 0 };
    }

    return this.prisma.$transaction(async (tx: any) => {
      const existing = await this.findIdempotentEscrowTx(
        tx,
        params.idempotencyKey,
      );
      if (existing) {
        return {
          applied: true,
          idempotent: true,
          penaltyAmount: this.round2(existing.amount),
        };
      }

      const wallet = await this.lockWallet(tx, params.buyerId);
      const deduction = this.round2(
        Math.min(penalty, wallet.available_balance),
      );
      const newAvailable = this.round2(wallet.available_balance - deduction);
      const newTotal = this.round2(wallet.total_balance - deduction);

      await this.updateWalletBalances(tx, wallet, {
        totalBalance: newTotal,
        availableBalance: newAvailable,
        reservedBalance: wallet.reserved_balance,
        escrowLockedBalance: wallet.escrow_locked_balance,
      });

      await this.insertWalletTransaction(tx, {
        walletId: wallet.id,
        userId: params.buyerId,
        orderId: params.orderId,
        type: 'penalty',
        direction: 'debit',
        amount: deduction,
        balanceBefore: wallet.available_balance,
        balanceAfter: newAvailable,
        referenceType: 'penalty',
        referenceId: params.orderId,
        idempotencyKey: params.idempotencyKey
          ? `wt:${params.idempotencyKey}`
          : null,
        note:
          params.reason ||
          `Cancellation penalty of ৳${deduction} for order #${params.orderId}`,
      });

      await this.insertEscrowTransaction(tx, {
        orderId: params.orderId,
        buyerId: params.buyerId,
        action: 'penalty_applied',
        amount: deduction,
        referenceId: params.orderId,
        idempotencyKey: params.idempotencyKey ?? null,
        note: params.reason || `Cancellation penalty applied`,
      });

      return { applied: true, idempotent: false, penaltyAmount: deduction };
    });
  }

  // ─── 10. Disputes ───────────────────────────────────────────────────────────

  async openDispute(params: {
    orderId: string;
    userId: string;
    reason: string;
    evidenceUrls?: string[];
  }) {
    return this.prisma.$transaction(async (tx: any) => {
      const orderRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM orders WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );
      if (!orderRows || orderRows.length === 0) {
        throw new NotFoundException(`Order "${params.orderId}" not found`);
      }
      const order = orderRows[0];

      if (order.buyer_id !== params.userId && order.farmer_id !== params.userId) {
        throw new ForbiddenException(
          'Only the buyer or farmer can open a dispute on this order',
        );
      }

      if (order.status === 'completed' || order.status === 'cancelled') {
        throw new BadRequestException(
          `Cannot open a dispute on an order with status "${order.status}"`,
        );
      }

      const escrowRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM escrow_locks WHERE order_id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.orderId,
      );
      const escrow = escrowRows?.[0];
      if (!escrow || escrow.status !== 'locked') {
        throw new BadRequestException(
          'Escrow must be locked to open a dispute',
        );
      }

      const existingDisputes: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM disputes WHERE order_id = $1::uuid AND deleted_at IS NULL`,
        params.orderId,
      );
      if (existingDisputes && existingDisputes.length > 0) {
        throw new ConflictException(
          `A dispute already exists for order "${params.orderId}"`,
        );
      }

      const disputeRows: any[] = await tx.$queryRawUnsafe(
        `INSERT INTO disputes (order_id, escrow_id, raised_by, reason, evidence_urls, status, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, 'open', NOW(), NOW())
         RETURNING *`,
        params.orderId,
        escrow.id,
        params.userId,
        params.reason,
        JSON.stringify(params.evidenceUrls ?? []),
      );

      await tx.$queryRawUnsafe(
        `UPDATE escrow_locks SET status = 'disputed', updated_at = NOW() WHERE id = $1::uuid`,
        escrow.id,
      );
      await tx.$queryRawUnsafe(
        `UPDATE orders SET status = 'disputed', escrow_status = 'disputed', updated_at = NOW() WHERE id = $1::uuid`,
        params.orderId,
      );

      await this.insertEscrowTransaction(tx, {
        escrowId: escrow.id,
        orderId: params.orderId,
        buyerId: order.buyer_id,
        farmerId: order.farmer_id,
        action: 'dispute_hold',
        amount: this.round2(escrow.amount),
        referenceId: disputeRows[0].id,
        idempotencyKey: `et:dispute-${params.orderId}`,
        note: `Escrow held due to dispute: ${params.reason}`,
      });

      return disputeRows[0];
    });
  }

  async resolveDispute(params: {
    disputeId: string;
    adminId: string;
    resolution: 'refund_buyer' | 'release_farmer' | 'split';
    refundAmount?: number;
    releaseAmount?: number;
    resolutionNote?: string;
  }) {
    const policy = await this.getPolicy();

    return this.prisma.$transaction(async (tx: any) => {
      const disputeRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM disputes WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        params.disputeId,
      );
      if (!disputeRows || disputeRows.length === 0) {
        throw new NotFoundException(`Dispute "${params.disputeId}" not found`);
      }
      const dispute = disputeRows[0];
      if (dispute.status !== 'open' && dispute.status !== 'under_review') {
        throw new BadRequestException(
          `Dispute has already been resolved (${dispute.status})`,
        );
      }

      const escrowRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM escrow_locks WHERE order_id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        dispute.order_id,
      );
      const escrow = escrowRows?.[0];
      if (!escrow || escrow.status !== 'disputed') {
        throw new BadRequestException('Escrow is not in disputed state');
      }

      const orderRows: any[] = await tx.$queryRawUnsafe(
        `SELECT * FROM orders WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
        dispute.order_id,
      );
      const order = orderRows[0];
      const totalEscrow = this.round2(escrow.amount);

      let refundToBuyer = 0;
      let grossToFarmer = 0;

      if (params.resolution === 'refund_buyer') {
        refundToBuyer = totalEscrow;
      } else if (params.resolution === 'release_farmer') {
        grossToFarmer = totalEscrow;
      } else {
        refundToBuyer = this.round2(params.refundAmount ?? 0);
        grossToFarmer = this.round2(params.releaseAmount ?? 0);
        if (this.round2(refundToBuyer + grossToFarmer) > totalEscrow) {
          throw new BadRequestException(
            `Split amounts (৳${refundToBuyer + grossToFarmer}) exceed locked escrow (৳${totalEscrow})`,
          );
        }
      }

      const [firstId, secondId] =
        order.buyer_id <= order.farmer_id
          ? [order.buyer_id, order.farmer_id]
          : [order.farmer_id, order.buyer_id];
      const w1 = await this.lockWallet(tx, firstId);
      const w2 =
        firstId === secondId ? w1 : await this.lockWallet(tx, secondId);
      const buyerWallet = w1.user_id === order.buyer_id ? w1 : w2;
      const farmerWallet = w1.user_id === order.farmer_id ? w1 : w2;

      const commissionAmount =
        grossToFarmer > 0
          ? this.round2(grossToFarmer * policy.commissionRate)
          : 0;
      const netFarmerPayout = this.round2(
        Math.max(0, grossToFarmer - commissionAmount),
      );

      await this.updateWalletBalances(tx, buyerWallet, {
        totalBalance: this.round2(
          Math.max(0, buyerWallet.total_balance - grossToFarmer),
        ),
        availableBalance: this.round2(
          buyerWallet.available_balance + refundToBuyer,
        ),
        reservedBalance: buyerWallet.reserved_balance,
        escrowLockedBalance: this.round2(
          Math.max(0, buyerWallet.escrow_locked_balance - totalEscrow),
        ),
      });

      if (netFarmerPayout > 0) {
        await this.updateWalletBalances(tx, farmerWallet, {
          totalBalance: this.round2(
            farmerWallet.total_balance + netFarmerPayout,
          ),
          availableBalance: this.round2(
            farmerWallet.available_balance + netFarmerPayout,
          ),
          reservedBalance: farmerWallet.reserved_balance,
          escrowLockedBalance: farmerWallet.escrow_locked_balance,
        });
      }

      const nextEscrowStatus =
        params.resolution === 'refund_buyer'
          ? 'refunded'
          : params.resolution === 'release_farmer'
            ? 'released'
            : 'partially_refunded';

      const nextOrderStatus =
        params.resolution === 'refund_buyer' ? 'cancelled' : 'completed';

      const nextDisputeStatus =
        params.resolution === 'refund_buyer'
          ? 'resolved_refund'
          : params.resolution === 'release_farmer'
            ? 'resolved_release'
            : 'resolved_split';

      await tx.$queryRawUnsafe(
        `UPDATE escrow_locks
         SET status = $2, commission_amount = $3, net_payout_amount = $4, updated_at = NOW()
         WHERE id = $1::uuid`,
        escrow.id,
        nextEscrowStatus,
        commissionAmount,
        netFarmerPayout,
      );

      await tx.$queryRawUnsafe(
        `UPDATE orders
         SET status = $2, escrow_status = $3, updated_at = NOW()
         WHERE id = $1::uuid`,
        order.id,
        nextOrderStatus,
        nextEscrowStatus,
      );

      const updatedDisputes: any[] = await tx.$queryRawUnsafe(
        `UPDATE disputes
         SET status = $2,
             resolution_note = $3,
             refund_amount = $4,
             release_amount = $5,
             resolved_by = $6::uuid,
             resolved_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid
         RETURNING *`,
        params.disputeId,
        nextDisputeStatus,
        params.resolutionNote ?? null,
        refundToBuyer,
        netFarmerPayout,
        params.adminId,
      );

      await this.insertEscrowTransaction(tx, {
        escrowId: escrow.id,
        orderId: order.id,
        buyerId: order.buyer_id,
        farmerId: order.farmer_id,
        action: 'dispute_resolve',
        amount: totalEscrow,
        referenceId: params.disputeId,
        idempotencyKey: `et:dispute-resolve-${params.disputeId}`,
        note: `Dispute resolved (${params.resolution}): buyer refund ৳${refundToBuyer}, farmer payout ৳${netFarmerPayout}`,
      });

      await this.recordAuditLogTx(tx, {
        adminId: params.adminId,
        action: 'RESOLVE_DISPUTE',
        entityType: 'dispute',
        entityId: params.disputeId,
        details: {
          orderId: order.id,
          resolution: params.resolution,
          refundToBuyer,
          netFarmerPayout,
          commissionAmount,
        },
      });

      return updatedDisputes[0];
    });
  }

  // ─── 11. Query Escrow Accounts & Transactions ───────────────────────────────

  async getEscrowByIdOrOrderId(
    idOrOrderId: string,
    userId: string,
    userRole?: string,
  ) {
    const rows: any[] = await this.prisma.$queryRawUnsafe(
      `SELECT * FROM escrow_locks WHERE (id = $1::uuid OR order_id = $1::uuid) AND deleted_at IS NULL LIMIT 1`,
      idOrOrderId,
    );

    if (!rows || rows.length === 0) {
      throw new NotFoundException(`Escrow "${idOrOrderId}" not found`);
    }

    const escrow = rows[0];
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    if (
      !isAdmin &&
      escrow.buyer_id !== userId &&
      escrow.farmer_id !== userId
    ) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this escrow',
      );
    }

    const txRows: any[] = await this.prisma.$queryRawUnsafe(
      `SELECT * FROM escrow_transactions WHERE (escrow_id = $1::uuid OR order_id = $2::uuid) AND deleted_at IS NULL ORDER BY created_at DESC`,
      escrow.id,
      escrow.order_id,
    );

    return {
      id: escrow.id,
      orderId: escrow.order_id,
      buyerId: escrow.buyer_id,
      farmerId: escrow.farmer_id ?? null,
      sourceType: escrow.source_type ?? null,
      sourceId: escrow.source_id ?? null,
      amount: this.round2(escrow.amount),
      commissionAmount: this.round2(escrow.commission_amount),
      netPayoutAmount:
        escrow.net_payout_amount !== null
          ? this.round2(escrow.net_payout_amount)
          : null,
      penaltyAmount: this.round2(escrow.penalty_amount),
      status: escrow.status,
      releasedAt: escrow.released_at ?? null,
      refundedAt: escrow.refunded_at ?? null,
      createdAt: escrow.created_at,
      transactions: txRows || [],
    };
  }
}

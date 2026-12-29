import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { EscrowService } from './escrow.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { BidsService } from '../bids/bids.service';
import { BidsGateway } from '../bids/bids.gateway';
import { DemandsService } from '../demands/demands.service';
import { NegotiationsService } from '../negotiations/negotiations.service';
import { NegotiationsGateway } from '../negotiations/negotiations.gateway';
import { OrdersService } from '../orders/orders.service';
import { WalletService } from './wallet.service';
import { SupabaseService } from '../supabase/supabase.service';
import { ProductsService } from '../products/products.service';

/**
 * In-memory transactional PostgreSQL simulator for EscrowService & end-to-end flows.
 * Serializes $transaction calls with a mutex to mimic row-level FOR UPDATE locking.
 */
function createInMemoryPrisma() {
  const db = {
    wallets: new Map<string, any>(),
    bid_reservations: new Map<string, any>(),
    escrow_locks: new Map<string, any>(),
    escrow_transactions: [] as any[],
    transactions: [] as any[],
    orders: new Map<string, any>(),
    commissions: new Map<string, any>(),
    disputes: new Map<string, any>(),
    audit_logs: [] as any[],
    financial_policies: new Map<string, any>([
      [
        'default',
        {
          policy_key: 'default',
          commission_rate: 0.02,
          auction_winner_cancel_penalty_rate: 0.05,
          confirmed_order_cancel_penalty_rate: 0.0,
          active_bid_cancel_allowed: false,
        },
      ],
    ]),
  };

  let seq = 1;
  const uuid = (prefix: string) =>
    `${prefix}-${String(seq++).padStart(4, '0')}`;

  let txLock = Promise.resolve();

  const executeQuery = (sql: string, params: any[]) => {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q.startsWith('SELECT * FROM financial_policies')) {
      const p = db.financial_policies.get('default');
      return p ? [p] : [];
    }

    if (q.startsWith('INSERT INTO financial_policies')) {
      const next = {
        policy_key: 'default',
        commission_rate: params[0],
        auction_winner_cancel_penalty_rate: params[1],
        confirmed_order_cancel_penalty_rate: params[2],
        active_bid_cancel_allowed: params[3],
        updated_by: params[4],
      };
      db.financial_policies.set('default', next);
      return [next];
    }

    if (q.startsWith('INSERT INTO audit_logs')) {
      db.audit_logs.push({
        id: uuid('audit'),
        admin_id: params[0],
        action: params[1],
        entity_type: params[2],
        entity_id: params[3],
        details: JSON.parse(params[4] || '{}'),
      });
      return [];
    }

    if (q.startsWith('SELECT * FROM escrow_transactions WHERE idempotency_key')) {
      const found = db.escrow_transactions.find(
        (t) => t.idempotency_key && t.idempotency_key === params[0],
      );
      return found ? [found] : [];
    }

    if (q.startsWith('SELECT id, user_id, balance, total_balance')) {
      const w = db.wallets.get(params[0]);
      return w ? [w] : [];
    }

    if (q.startsWith('UPDATE wallets SET balance =')) {
      for (const w of db.wallets.values()) {
        if (w.id === params[0]) {
          w.balance = params[1];
          w.total_balance = params[2];
          w.available_balance = params[3];
          w.reserved_balance = params[4];
          w.escrow_locked_balance = params[5];
        }
      }
      return [];
    }

    if (q.startsWith('UPDATE profiles SET wallet_balance =')) {
      return [];
    }

    if (q.startsWith('SELECT * FROM bid_reservations WHERE product_id = $1::uuid AND buyer_id = $2::uuid')) {
      const key = `${params[0]}:${params[1]}`;
      const r = db.bid_reservations.get(key);
      return r ? [r] : [];
    }

    if (q.startsWith('SELECT buyer_id FROM bid_reservations WHERE product_id = $1::uuid AND status =')) {
      return Array.from(db.bid_reservations.values())
        .filter((r) => r.product_id === params[0] && r.status === 'reserved')
        .map((r) => ({ buyer_id: r.buyer_id }));
    }

    if (q.startsWith('INSERT INTO bid_reservations')) {
      const key = `${params[0]}:${params[2]}`;
      const existing = db.bid_reservations.get(key);
      const row = {
        id: existing?.id ?? uuid('res'),
        product_id: params[0],
        bid_id: params[1],
        buyer_id: params[2],
        wallet_id: params[3],
        amount: params[4],
        status: 'reserved',
        idempotency_key: params[5],
      };
      db.bid_reservations.set(key, row);
      return [row];
    }

    if (q.startsWith('UPDATE bid_reservations SET amount =')) {
      for (const r of db.bid_reservations.values()) {
        if (r.id === params[0]) {
          r.amount = params[1];
        }
      }
      return [];
    }

    if (q.startsWith('UPDATE bid_reservations SET status =')) {
      for (const r of db.bid_reservations.values()) {
        if (r.id === params[0]) {
          r.status = params[1];
        }
      }
      return [];
    }

    if (q.startsWith('SELECT * FROM escrow_locks WHERE order_id = $1::uuid')) {
      const e = db.escrow_locks.get(params[0]);
      return e ? [e] : [];
    }

    if (q.startsWith('SELECT * FROM escrow_locks WHERE id = $1::uuid OR order_id = $1::uuid')) {
      for (const e of db.escrow_locks.values()) {
        if (e.id === params[0] || e.order_id === params[0]) return [e];
      }
      return [];
    }

    if (q.startsWith('INSERT INTO escrow_locks')) {
      const isAuction = q.includes('bid_reservation_id');
      const row = isAuction
        ? {
            id: uuid('esc'),
            order_id: params[0],
            buyer_id: params[1],
            farmer_id: params[2],
            source_type: 'auction',
            source_id: params[3],
            bid_reservation_id: params[4],
            amount: params[5],
            commission_amount: 0,
            net_payout_amount: null,
            penalty_amount: 0,
            status: 'locked',
            idempotency_key: params[6],
          }
        : {
            id: uuid('esc'),
            order_id: params[0],
            buyer_id: params[1],
            farmer_id: params[2],
            source_type: params[3],
            source_id: params[4],
            amount: params[5],
            commission_amount: 0,
            net_payout_amount: null,
            penalty_amount: 0,
            status: 'locked',
            idempotency_key: params[6],
          };
      db.escrow_locks.set(row.order_id, row);
      return [row];
    }

    if (q.startsWith('UPDATE escrow_locks SET status = \'released\'')) {
      for (const e of db.escrow_locks.values()) {
        if (e.id === params[0]) {
          e.status = 'released';
          e.commission_amount = params[1];
          e.net_payout_amount = params[2];
        }
      }
      return [];
    }

    if (q.startsWith('UPDATE escrow_locks SET status = \'refunded\'')) {
      for (const e of db.escrow_locks.values()) {
        if (e.id === params[0]) {
          e.status = 'refunded';
          e.penalty_amount = params[1];
        }
      }
      return [];
    }

    if (q.startsWith('UPDATE escrow_locks SET status = \'disputed\'')) {
      for (const e of db.escrow_locks.values()) {
        if (e.id === params[0]) {
          e.status = 'disputed';
        }
      }
      return [];
    }

    if (q.startsWith('UPDATE escrow_locks SET status = $2')) {
      for (const e of db.escrow_locks.values()) {
        if (e.id === params[0]) {
          e.status = params[1];
          e.commission_amount = params[2];
          e.net_payout_amount = params[3];
        }
      }
      return [];
    }

    if (q.startsWith('SELECT * FROM orders WHERE id = $1::uuid')) {
      const o = db.orders.get(params[0]);
      return o ? [o] : [];
    }

    if (q.startsWith('UPDATE orders SET status = \'completed\'')) {
      const o = db.orders.get(params[0]);
      if (o) {
        o.status = 'completed';
        o.escrow_status = 'released';
        o.commission = params[1];
      }
      return [];
    }

    if (q.startsWith('UPDATE orders SET status = \'cancelled\'')) {
      const o = db.orders.get(params[0]);
      if (o) {
        o.status = 'cancelled';
        o.escrow_status = 'refunded';
      }
      return [];
    }

    if (q.startsWith('UPDATE orders SET status = \'disputed\'')) {
      const o = db.orders.get(params[0]);
      if (o) {
        o.status = 'disputed';
        o.escrow_status = 'disputed';
      }
      return [];
    }

    if (q.startsWith('UPDATE orders SET status = $2')) {
      const o = db.orders.get(params[0]);
      if (o) {
        o.status = params[1];
        o.escrow_status = params[2];
      }
      return [];
    }

    if (q.startsWith('INSERT INTO commissions')) {
      if (!db.commissions.has(params[0])) {
        db.commissions.set(params[0], {
          id: uuid('comm'),
          order_id: params[0],
          escrow_id: params[1],
          order_amount: params[2],
          commission_rate: params[3],
          commission_amount: params[4],
          farmer_payout: params[5],
          source_type: params[6],
          status: 'collected',
        });
      }
      return [];
    }

    if (q.startsWith('SELECT * FROM disputes WHERE order_id =')) {
      for (const d of db.disputes.values()) {
        if (d.order_id === params[0]) return [d];
      }
      return [];
    }

    if (q.startsWith('SELECT * FROM disputes WHERE id =')) {
      const d = db.disputes.get(params[0]);
      return d ? [d] : [];
    }

    if (q.startsWith('INSERT INTO disputes')) {
      const row = {
        id: uuid('disp'),
        order_id: params[0],
        escrow_id: params[1],
        raised_by: params[2],
        reason: params[3],
        evidence_urls: JSON.parse(params[4] || '[]'),
        status: 'open',
      };
      db.disputes.set(row.id, row);
      return [row];
    }

    if (q.startsWith('UPDATE disputes SET status = $2')) {
      const d = db.disputes.get(params[0]);
      if (d) {
        d.status = params[1];
        d.resolution_note = params[2];
        d.refund_amount = params[3];
        d.release_amount = params[4];
        d.resolved_by = params[5];
      }
      return [d];
    }

    if (q.startsWith('INSERT INTO transactions')) {
      const row = {
        id: uuid('trx'),
        wallet_id: params[0],
        user_id: params[1],
        order_id: params[2],
        type: params[3],
        direction: params[4],
        amount: params[5],
        balance_before: params[6],
        balance_after: params[7],
        reference_type: params[8],
        reference_id: params[9],
        idempotency_key: params[10],
        note: params[11],
      };
      db.transactions.push(row);
      return [row];
    }

    if (q.startsWith('INSERT INTO escrow_transactions')) {
      const row = {
        id: uuid('etx'),
        escrow_id: params[0],
        order_id: params[1],
        buyer_id: params[2],
        farmer_id: params[3],
        action: params[4],
        amount: params[5],
        reference_id: params[6],
        idempotency_key: params[7],
        note: params[8],
      };
      db.escrow_transactions.push(row);
      return [row];
    }

    if (q.startsWith('SELECT * FROM escrow_transactions WHERE escrow_id =')) {
      return db.escrow_transactions.filter(
        (t) => t.escrow_id === params[0] || t.order_id === params[1],
      );
    }

    return [];
  };

  const prismaMock = {
    db,
    seedWallet(userId: string, balance: number) {
      db.wallets.set(userId, {
        id: uuid('wal'),
        user_id: userId,
        balance,
        total_balance: balance,
        available_balance: balance,
        reserved_balance: 0,
        escrow_locked_balance: 0,
        total_deposited: balance,
        total_withdrawn: 0,
        status: 'active',
      });
    },
    seedOrder(order: any) {
      db.orders.set(order.id, order);
    },
    $queryRawUnsafe: jest.fn(async (sql: string, ...params: any[]) =>
      executeQuery(sql, params),
    ),
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => {
      const run = async () =>
        fn({
          $queryRawUnsafe: async (sql: string, ...params: any[]) =>
            executeQuery(sql, params),
        });
      const res = txLock.then(run, run);
      txLock = res.catch(() => undefined);
      return res;
    }),
  };

  return prismaMock;
}

describe('Buyer Wallet Reservation & Escrow System (All 18 Scenarios)', () => {
  let escrowService: EscrowService;
  let prisma: ReturnType<typeof createInMemoryPrisma>;
  let notificationsMock: any;

  const BUYER_A = 'buyer-a-uuid';
  const BUYER_B = 'buyer-b-uuid';
  const BUYER_C = 'buyer-c-uuid';
  const FARMER_1 = 'farmer-1-uuid';
  const PRODUCT_1 = 'product-1-uuid';
  const ADMIN_1 = 'admin-1-uuid';

  beforeEach(async () => {
    prisma = createInMemoryPrisma();
    notificationsMock = {
      sendNotification: jest.fn().mockResolvedValue({}),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EscrowService,
        { provide: PrismaService, useValue: prisma },
        { provide: NotificationsService, useValue: notificationsMock },
      ],
    }).compile();

    escrowService = module.get<EscrowService>(EscrowService);
  });

  // Scenario 1: Auction bid with sufficient balance
  it('1. should reserve bid amount when buyer has sufficient available balance', async () => {
    prisma.seedWallet(BUYER_A, 50000);

    const res = await escrowService.reserveBidAmount({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      amount: 20000,
    });

    expect(res.status).toBe('reserved');
    expect(res.amount).toBe(20000);

    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.total_balance).toBe(50000);
    expect(w.available_balance).toBe(30000);
    expect(w.reserved_balance).toBe(20000);
    expect(w.escrow_locked_balance).toBe(0);
  });

  // Scenario 2: Auction bid with insufficient balance
  it('2. should reject auction bid when available balance is insufficient', async () => {
    prisma.seedWallet(BUYER_A, 15000);

    await expect(
      escrowService.reserveBidAmount({
        buyerId: BUYER_A,
        productId: PRODUCT_1,
        amount: 20000,
      }),
    ).rejects.toThrow(BadRequestException);

    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(15000);
    expect(w.reserved_balance).toBe(0);
  });

  // Scenario 3: Bid increase and additional reservation
  it('3. should reserve only the additional delta when buyer increases their bid', async () => {
    prisma.seedWallet(BUYER_A, 50000);

    await escrowService.reserveBidAmount({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      amount: 20000,
    });

    const inc = await escrowService.increaseBidReservation({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      newAmount: 25000,
    });

    expect(inc.additionalReserved).toBe(5000);
    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(25000);
    expect(w.reserved_balance).toBe(25000);
    expect(w.total_balance).toBe(50000);
  });

  // Scenario 4: Outbid Buyer reservation release
  it('4. should release outbid buyer reservation back to available balance', async () => {
    prisma.seedWallet(BUYER_A, 50000);
    await escrowService.reserveBidAmount({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      amount: 20000,
    });

    const rel = await escrowService.releaseBidReservation({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      reason: 'outbid',
    });

    expect(rel.releasedAmount).toBe(20000);
    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(50000);
    expect(w.reserved_balance).toBe(0);
  });

  // Scenario 5: Winning bidder reservation-to-Escrow conversion (no double deduction)
  it('5. should convert winning bidder reserved_balance to escrow_locked_balance without deducting available_balance again', async () => {
    prisma.seedWallet(BUYER_A, 50000);
    await escrowService.reserveBidAmount({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      amount: 20000,
    });

    const orderId = 'order-auc-1';
    prisma.seedOrder({
      id: orderId,
      buyer_id: BUYER_A,
      farmer_id: FARMER_1,
      commission: 400,
      status: 'confirmed',
    });

    const conv = await escrowService.convertReservationToEscrow({
      buyerId: BUYER_A,
      farmerId: FARMER_1,
      productId: PRODUCT_1,
      orderId,
      amount: 20000,
    });

    expect(conv.status).toBe('locked');
    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(30000);
    expect(w.reserved_balance).toBe(0);
    expect(w.escrow_locked_balance).toBe(20000);
    expect(w.total_balance).toBe(50000);
  });

  // Scenario 6: Losing bidders' reservation release
  it('6. should release all losing bidders reservations while keeping winner converted', async () => {
    prisma.seedWallet(BUYER_A, 50000);
    prisma.seedWallet(BUYER_B, 40000);
    prisma.seedWallet(BUYER_C, 60000);

    await escrowService.reserveBidAmount({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      amount: 20000,
    });
    await escrowService.reserveBidAmount({
      buyerId: BUYER_B,
      productId: PRODUCT_1,
      amount: 22000,
    });
    await escrowService.reserveBidAmount({
      buyerId: BUYER_C,
      productId: PRODUCT_1,
      amount: 25000,
    });

    prisma.seedOrder({
      id: 'order-win-c',
      buyer_id: BUYER_C,
      farmer_id: FARMER_1,
      commission: 500,
      status: 'confirmed',
    });

    await escrowService.convertReservationToEscrow({
      buyerId: BUYER_C,
      farmerId: FARMER_1,
      productId: PRODUCT_1,
      orderId: 'order-win-c',
      amount: 25000,
    });

    const released = await escrowService.releaseAllAuctionReservations(
      PRODUCT_1,
      BUYER_C,
      'lost',
    );

    expect(released).toHaveLength(2);
    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(50000);
    expect(prisma.db.wallets.get(BUYER_A).reserved_balance).toBe(0);
    expect(prisma.db.wallets.get(BUYER_B).available_balance).toBe(40000);
    expect(prisma.db.wallets.get(BUYER_B).reserved_balance).toBe(0);
    expect(prisma.db.wallets.get(BUYER_C).escrow_locked_balance).toBe(25000);
  });

  // Scenario 7: Negotiation without wallet reservation
  it('7. should NOT reserve or lock buyer wallet during ongoing negotiation offers', async () => {
    prisma.seedWallet(BUYER_A, 30000);

    const supabaseClient = {
      from: jest.fn((table: string) => {
        if (table === 'products') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: PRODUCT_1,
                farmer_id: FARMER_1,
                trade_type: 'negotiation',
                status: 'active',
                quantity: 100,
              },
              error: null,
            }),
          };
        }
        if (table === 'negotiations') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            in: jest.fn().mockReturnThis(),
            match: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
            insert: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'neg-1',
                product_id: PRODUCT_1,
                buyer_id: BUYER_A,
                farmer_id: FARMER_1,
                status: 'pending',
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
          };
        }
        if (table === 'negotiation_offers') {
          return {
            insert: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'off-1',
                negotiation_id: 'neg-1',
                sender_id: BUYER_A,
                amount: 10000,
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
          };
        }
        return {};
      }),
    };

    const negService = new NegotiationsService(
      { getAdminClient: () => supabaseClient } as any,
      { create: jest.fn() } as any,
      {} as any,
      { emitOfferReceived: jest.fn() } as any,
    );

    await negService.initiate(BUYER_A, 'BUYER', {
      productId: PRODUCT_1,
      amount: 10000,
    });

    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(30000);
    expect(w.reserved_balance).toBe(0);
    expect(w.escrow_locked_balance).toBe(0);
  });

  // Scenario 8: Negotiation final acceptance and Escrow lock
  it('8. should lock complete agreed amount in escrow upon negotiation final acceptance', async () => {
    prisma.seedWallet(BUYER_A, 30000);
    const orderId = 'order-neg-1';
    prisma.seedOrder({
      id: orderId,
      buyer_id: BUYER_A,
      farmer_id: FARMER_1,
      commission: 200,
      status: 'confirmed',
    });

    const lock = await escrowService.lockNegotiationPayment({
      buyerId: BUYER_A,
      farmerId: FARMER_1,
      negotiationId: 'neg-1',
      orderId,
      amount: 10000,
    });

    expect(lock.status).toBe('locked');
    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(20000);
    expect(w.escrow_locked_balance).toBe(10000);
  });

  // Scenario 9 & 10: Demand post and Farmer offer without wallet reservation
  it('9 & 10. should allow demand post creation and farmer offer without locking any wallet balance', async () => {
    prisma.seedWallet(BUYER_A, 25000);
    prisma.seedWallet(FARMER_1, 0);

    const supabaseClient = {
      from: jest.fn((table: string) => {
        if (table === 'demand_posts') {
          return {
            insert: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'dem-1',
                buyer_id: BUYER_A,
                product_name: 'Potatoes',
                quantity: 100,
                calling_price: 25,
                delivery_location: 'Dhaka',
                expiry_time: new Date(Date.now() + 86400000).toISOString(),
                trade_type: 'negotiation',
                status: 'active',
              },
              error: null,
            }),
          };
        }
        if (table === 'demand_offers') {
          return {
            insert: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'doff-1',
                demand_id: 'dem-1',
                farmer_id: FARMER_1,
                offer_price: 24,
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
          };
        }
        return {};
      }),
    };

    const demandsService = new DemandsService(
      { getAdminClient: () => supabaseClient } as any,
      { create: jest.fn() } as any,
      notificationsMock,
    );

    await demandsService.create(BUYER_A, {
      productName: 'Potatoes',
      quantity: 100,
      callingPrice: 25,
      deliveryLocation: 'Dhaka',
      expiryTime: new Date(Date.now() + 86400000).toISOString(),
      tradeType: 'negotiation' as any,
    });
    await demandsService.createOffer('dem-1', FARMER_1, { offerPrice: 24 });

    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(25000);
    expect(prisma.db.wallets.get(FARMER_1).available_balance).toBe(0);
    expect(prisma.db.escrow_locks.size).toBe(0);
  });

  // Scenario 11 & 12: Demand supplier selection (no lock), confirmation (lock), and insufficient balance failure
  it('11 & 12. should not lock on select-supplier, should lock on confirm, and should prevent order creation on insufficient balance', async () => {
    prisma.seedWallet(BUYER_A, 5000);

    const deletedOrders: string[] = [];
    const supabaseClient = {
      from: jest.fn((table: string) => {
        if (table === 'demand_posts') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            update: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'dem-1',
                buyer_id: BUYER_A,
                product_name: 'Rice',
                quantity: 100,
                calling_price: 60,
                status: 'active',
              },
              error: null,
            }),
          };
        }
        if (table === 'demand_offers') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'doff-1',
                demand_id: 'dem-1',
                farmer_id: FARMER_1,
                offer_price: 60, // total 6000 > 5000 available
              },
              error: null,
            }),
          };
        }
        if (table === 'orders') {
          return {
            insert: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            update: jest.fn(() => ({
              eq: jest.fn(async (_col: string, id: string) => {
                deletedOrders.push(id);
                return { error: null };
              }),
            })),
            delete: jest.fn(() => ({
              eq: jest.fn(async (_col: string, id: string) => {
                deletedOrders.push(id);
                return { error: null };
              }),
            })),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'ord-temp-1',
                buyer_id: BUYER_A,
                farmer_id: FARMER_1,
                final_price: 60,
                quantity: 100,
                commission: 120,
                status: 'confirmed',
              },
              error: null,
            }),
          };
        }
        return {};
      }),
    };

    const ordersService = new OrdersService(
      { getAdminClient: () => supabaseClient } as any,
      {} as any,
      notificationsMock,
      {} as any,
      prisma as any,
      escrowService,
    );

    const demandsService = new DemandsService(
      { getAdminClient: () => supabaseClient } as any,
      ordersService,
      notificationsMock,
    );

    // Select supplier -> NO wallet lock
    const sel = await demandsService.selectSupplier('dem-1', 'doff-1', BUYER_A);
    expect(sel.data.status).toBe('supplier_selected');
    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(5000);

    // Confirm with insufficient balance (6000 > 5000) -> fails and rolls back temp order
    await expect(
      demandsService.confirmDemand('dem-1', BUYER_A, 'BUYER', {
        offerId: 'doff-1',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(deletedOrders).toContain('ord-temp-1');

    // Top up buyer to 10000 and confirm -> succeeds and locks 6000
    prisma.seedWallet(BUYER_A, 10000);
    const conf = await demandsService.confirmDemand('dem-1', BUYER_A, 'BUYER', {
      offerId: 'doff-1',
    });
    expect(conf.data.status).toBe('fulfilled');
    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(4000);
    expect(prisma.db.wallets.get(BUYER_A).escrow_locked_balance).toBe(6000);
  });

  // Scenario 13: Order cancellation and refund
  it('13. should refund locked escrow to buyer on order cancellation (with policy penalty if configured)', async () => {
    prisma.seedWallet(BUYER_A, 20000);
    const orderId = 'order-cancel-1';
    prisma.seedOrder({
      id: orderId,
      buyer_id: BUYER_A,
      farmer_id: FARMER_1,
      order_source: 'negotiation',
      commission: 200,
      status: 'confirmed',
    });

    await escrowService.lockNegotiationPayment({
      buyerId: BUYER_A,
      farmerId: FARMER_1,
      negotiationId: 'neg-c',
      orderId,
      amount: 10000,
    });

    const ref = await escrowService.refundEscrow({
      orderId,
      cancelledBy: BUYER_A,
      reason: 'Buyer cancelled',
      applyPenalty: true,
    });

    expect(ref.status).toBe('refunded');
    expect(ref.amount).toBe(10000);
    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(20000);
    expect(w.escrow_locked_balance).toBe(0);
  });

  // Scenario 14, 15, 16: Delivery confirmation, Farmer payout, Commission deduction, Duplicate release prevention
  it('14, 15 & 16. should release escrow to farmer minus commission on delivery, and prevent duplicate release', async () => {
    prisma.seedWallet(BUYER_A, 20000);
    prisma.seedWallet(FARMER_1, 1000);
    const orderId = 'order-deliv-1';
    prisma.seedOrder({
      id: orderId,
      buyer_id: BUYER_A,
      farmer_id: FARMER_1,
      order_source: 'demand',
      commission: 200,
      status: 'dispatched',
    });

    await escrowService.lockDemandPayment({
      buyerId: BUYER_A,
      farmerId: FARMER_1,
      demandId: 'dem-1',
      orderId,
      amount: 10000,
    });

    const rel = await escrowService.releaseEscrow({
      orderId,
      releasedBy: BUYER_A,
    });

    expect(rel.commission).toBe(200);
    expect(rel.netPayout).toBe(9800);
    expect(prisma.db.wallets.get(BUYER_A).escrow_locked_balance).toBe(0);
    expect(prisma.db.wallets.get(BUYER_A).total_balance).toBe(10000);
    expect(prisma.db.wallets.get(FARMER_1).available_balance).toBe(10800);
    expect(prisma.db.wallets.get(FARMER_1).total_balance).toBe(10800);
    expect(prisma.db.commissions.get(orderId).commission_amount).toBe(200);

    // Duplicate release attempt must be rejected
    await expect(
      escrowService.releaseEscrow({ orderId, releasedBy: BUYER_A }),
    ).rejects.toThrow(BadRequestException);
  });

  // Scenario 17: Concurrent bid and wallet requests
  it('17. should prevent double spending across concurrent bid reservations', async () => {
    prisma.seedWallet(BUYER_A, 25000);

    const results = await Promise.allSettled([
      escrowService.reserveBidAmount({
        buyerId: BUYER_A,
        productId: 'prod-a',
        amount: 20000,
      }),
      escrowService.reserveBidAmount({
        buyerId: BUYER_A,
        productId: 'prod-b',
        amount: 20000,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const w = prisma.db.wallets.get(BUYER_A);
    expect(w.available_balance).toBe(5000);
    expect(w.reserved_balance).toBe(20000);
  });

  // Scenario 18: Dispute handling
  it('18. should keep escrow locked while disputed and resolve via admin split/refund/release', async () => {
    prisma.seedWallet(BUYER_A, 20000);
    prisma.seedWallet(FARMER_1, 0);
    const orderId = 'order-disp-1';
    prisma.seedOrder({
      id: orderId,
      buyer_id: BUYER_A,
      farmer_id: FARMER_1,
      commission: 200,
      status: 'dispatched',
    });

    await escrowService.lockDemandPayment({
      buyerId: BUYER_A,
      farmerId: FARMER_1,
      demandId: 'dem-disp',
      orderId,
      amount: 10000,
    });

    const dispute = await escrowService.openDispute({
      orderId,
      userId: BUYER_A,
      reason: 'Damaged produce',
    });
    expect(dispute.status).toBe('open');

    // Releasing escrow while disputed must fail
    await expect(
      escrowService.releaseEscrow({ orderId, releasedBy: BUYER_A }),
    ).rejects.toThrow(BadRequestException);

    // Admin resolves with 6000 refund to buyer, 4000 release to farmer (2% fee = 80, net = 3920)
    const resolved = await escrowService.resolveDispute({
      disputeId: dispute.id,
      adminId: ADMIN_1,
      resolution: 'split',
      refundAmount: 6000,
      releaseAmount: 4000,
      resolutionNote: 'Partial damage verified',
    });

    expect(resolved.status).toBe('resolved_split');
    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(16000);
    expect(prisma.db.wallets.get(BUYER_A).escrow_locked_balance).toBe(0);
    expect(prisma.db.wallets.get(FARMER_1).available_balance).toBe(3920);
    expect(prisma.db.audit_logs.length).toBeGreaterThan(0);
  });

  // Scenario 19: Direct WalletService.refundEscrow & Auction cancellation automatically restore buyer wallet and deduct escrow/reserved
  it('19. should automatically add refunded escrow back to buyer wallet and deduct from escrow_locked_balance via WalletService.refundEscrow', async () => {
    prisma.seedWallet(BUYER_A, 30000);
    const orderId = 'order-ws-refund-1';
    prisma.seedOrder({
      id: orderId,
      buyer_id: BUYER_A,
      farmer_id: FARMER_1,
      order_source: 'demand',
      commission: 200,
      status: 'confirmed',
    });

    const walletService = new WalletService(
      prisma as any,
      { getAdminClient: () => ({ from: jest.fn() }) } as any,
      notificationsMock,
      escrowService,
    );

    await walletService.lockEscrow(BUYER_A, 12000, orderId);
    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(18000);
    expect(prisma.db.wallets.get(BUYER_A).escrow_locked_balance).toBe(12000);

    await walletService.refundEscrow(orderId);
    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(30000);
    expect(prisma.db.wallets.get(BUYER_A).escrow_locked_balance).toBe(0);
    expect(prisma.db.wallets.get(BUYER_A).total_balance).toBe(30000);
  });

  it('20. should automatically deduct reserved_balance and add back to buyer available_balance when auction is cancelled', async () => {
    prisma.seedWallet(BUYER_A, 50000);
    prisma.seedWallet(BUYER_B, 40000);

    await escrowService.reserveBidAmount({
      buyerId: BUYER_A,
      productId: PRODUCT_1,
      amount: 15000,
    });
    await escrowService.reserveBidAmount({
      buyerId: BUYER_B,
      productId: PRODUCT_1,
      amount: 18000,
    });

    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(35000);
    expect(prisma.db.wallets.get(BUYER_A).reserved_balance).toBe(15000);

    const supabaseClient = {
      from: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: {
            id: PRODUCT_1,
            farmer_id: FARMER_1,
            trade_type: 'auction',
            status: 'active',
          },
          error: null,
        }),
      }),
    };

    const bidsService = new BidsService(
      { getAdminClient: () => supabaseClient } as any,
      { emitBidPlaced: jest.fn(), emitAuctionEnded: jest.fn() } as any,
      escrowService,
      undefined,
      notificationsMock,
    );

    const res = await bidsService.cancelAuction(PRODUCT_1, FARMER_1, 'FARMER');
    expect(res.status).toBe('cancelled');
    expect(prisma.db.wallets.get(BUYER_A).available_balance).toBe(50000);
    expect(prisma.db.wallets.get(BUYER_A).reserved_balance).toBe(0);
    expect(prisma.db.wallets.get(BUYER_B).available_balance).toBe(40000);
    expect(prisma.db.wallets.get(BUYER_B).reserved_balance).toBe(0);
  });
});

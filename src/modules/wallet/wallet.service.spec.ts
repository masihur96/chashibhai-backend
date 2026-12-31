import { Test, TestingModule } from '@nestjs/testing';
import { WalletService } from './wallet.service';
import { SupabaseService } from '../supabase/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';

describe('WalletService', () => {
  let service: WalletService;
  let supabaseMock: any;
  let clientMock: any;
  let prismaMock: any;
  let notificationsMock: any;

  beforeEach(async () => {
    clientMock = {
      from: jest.fn(),
      rpc: jest.fn(),
    };

    supabaseMock = {
      getAdminClient: jest.fn().mockReturnValue(clientMock),
    };

    prismaMock = {};

    notificationsMock = {
      sendNotification: jest.fn().mockResolvedValue({}),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletService,
        {
          provide: SupabaseService,
          useValue: supabaseMock,
        },
        {
          provide: PrismaService,
          useValue: prismaMock,
        },
        {
          provide: NotificationsService,
          useValue: notificationsMock,
        },
      ],
    }).compile();

    service = module.get<WalletService>(WalletService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ─── 1. getBalance & getWallet ──────────────────────────────────────────────

  describe('getBalance', () => {
    it('should return user wallet balance and pending summary', async () => {
      const mockProfile = {
        id: 'user-1',
        name: 'Rafiq Ahmed',
        wallet_balance: 15400.5,
      };
      const mockWallet = {
        id: 'wallet-1',
        user_id: 'user-1',
        balance: 15400.5,
        total_deposited: 20000,
        total_withdrawn: 4599.5,
        status: 'active',
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockProfile, error: null }),
          };
        }
        if (table === 'wallets') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: mockWallet, error: null }),
          };
        }
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockImplementation((col: string) => {
              if (col === 'status') {
                return Promise.resolve({
                  data: [
                    { type: 'deposit', amount: 1000 },
                    { type: 'withdrawal', amount: 400.5 },
                  ],
                  error: null,
                });
              }
              return {
                eq: jest.fn().mockResolvedValue({
                  data: [
                    { type: 'deposit', amount: 1000 },
                    { type: 'withdrawal', amount: 400.5 },
                  ],
                  error: null,
                }),
              };
            }),
          };
        }
        return {};
      });

      const result = await service.getBalance('user-1');

      expect(result).toEqual({
        walletId: 'wallet-1',
        userId: 'user-1',
        name: 'Rafiq Ahmed',
        balance: 15400.5,
        totalBalance: 15400.5,
        availableBalance: 15000,
        reservedBalance: 0,
        escrowLockedBalance: 0,
        pendingDeposits: 1000,
        pendingWithdrawals: 400.5,
        totalDeposited: 20000,
        totalWithdrawn: 4599.5,
        status: 'active',
      });
    });

    it('should throw NotFoundException if profile does not exist', async () => {
      const chain: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest
          .fn()
          .mockResolvedValue({ data: null, error: { message: 'Not found' } }),
      };
      clientMock.from.mockReturnValue(chain);

      await expect(service.getBalance('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── 2. deposit (Request Deposit) ───────────────────────────────────────────

  describe('deposit', () => {
    it('should create a pending deposit request with transactionId without modifying balance', async () => {
      const mockProfile = {
        id: 'user-1',
        name: 'Rafiq Ahmed',
        wallet_balance: 10000,
      };
      const mockWallet = {
        id: 'wallet-1',
        user_id: 'user-1',
        balance: 10000,
        status: 'active',
      };
      const mockRequest = {
        id: 'req-dep-1',
        wallet_id: 'wallet-1',
        user_id: 'user-1',
        type: 'deposit',
        amount: 5000,
        transaction_id: 'TRX987654321',
        payment_method: 'bkash',
        account_number: '01712345678',
        status: 'pending',
        note: 'Deposit test',
        created_at: '2026-12-10T10:00:00Z',
      };

      const walletReqInsertChain: any = {
        insert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockRequest, error: null }),
      };

      const walletReqDupChain: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        insert: walletReqInsertChain.insert,
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockProfile, error: null }),
          };
        }
        if (table === 'wallets') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: mockWallet, error: null }),
          };
        }
        if (table === 'wallet_requests') {
          return {
            select: walletReqDupChain.select,
            eq: walletReqDupChain.eq,
            in: walletReqDupChain.in,
            limit: walletReqDupChain.limit,
            insert: jest.fn().mockReturnValue(walletReqInsertChain),
          };
        }
        return {};
      });

      const result = await service.deposit('user-1', {
        amount: 5000,
        transactionId: 'TRX987654321',
        paymentMethod: 'bkash',
        accountNumber: '01712345678',
        note: 'Deposit test',
      });

      expect(result.success).toBe(true);
      expect(result.requestId).toBe('req-dep-1');
      expect(result.status).toBe('pending');
      expect(result.transactionId).toBe('TRX987654321');
      expect(result.currentBalance).toBe(10000);
      expect(clientMock.rpc).not.toHaveBeenCalled();
      expect(notificationsMock.sendNotification).toHaveBeenCalledTimes(1);
    });

    it('should throw BadRequestException if transactionId is missing', async () => {
      await expect(
        service.deposit('user-1', { amount: 5000 } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException if deposit transactionId already exists', async () => {
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: { id: 'user-1', name: 'Rafiq', wallet_balance: 500 },
              error: null,
            }),
          };
        }
        if (table === 'wallets') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: { id: 'wallet-1', balance: 500, status: 'active' },
              error: null,
            }),
          };
        }
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            in: jest.fn().mockReturnThis(),
            limit: jest.fn().mockResolvedValue({
              data: [{ id: 'existing-1', status: 'pending' }],
              error: null,
            }),
          };
        }
        return {};
      });

      await expect(
        service.deposit('user-1', {
          amount: 1000,
          transactionId: 'DUP-TRX',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ─── 3. withdraw (Request Withdrawal) ───────────────────────────────────────

  describe('withdraw', () => {
    it('should throw BadRequestException if available balance is insufficient', async () => {
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: { id: 'user-1', name: 'Rafiq', wallet_balance: 1000.0 },
              error: null,
            }),
          };
        }
        if (table === 'wallets') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: { id: 'wallet-1', balance: 1000.0, status: 'active' },
              error: null,
            }),
          };
        }
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockResolvedValue({
                data: [{ type: 'withdrawal', amount: 500 }],
                error: null,
              }),
            }),
          };
        }
        return {};
      });

      // Balance is 1000, pending withdrawal is 500 -> available is 500 < 800
      await expect(service.withdraw('user-1', { amount: 800 })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should create a pending withdrawal request when available balance is sufficient', async () => {
      const mockRequest = {
        id: 'req-wd-1',
        wallet_id: 'wallet-1',
        user_id: 'user-1',
        type: 'withdrawal',
        amount: 1000,
        transaction_id: null,
        payment_method: 'bkash',
        account_number: '01700000000',
        status: 'pending',
        created_at: '2026-12-10T10:00:00Z',
      };

      const insertChain: any = {
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockRequest, error: null }),
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: { id: 'user-1', name: 'Rafiq', wallet_balance: 5000.0 },
              error: null,
            }),
          };
        }
        if (table === 'wallets') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: { id: 'wallet-1', balance: 5000.0, status: 'active' },
              error: null,
            }),
          };
        }
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockResolvedValue({ data: [], error: null }),
            }),
            insert: jest.fn().mockReturnValue(insertChain),
          };
        }
        return {};
      });

      const result = await service.withdraw('user-1', {
        amount: 1000,
        paymentMethod: 'bkash',
        accountNumber: '01700000000',
      });

      expect(result.success).toBe(true);
      expect(result.requestId).toBe('req-wd-1');
      expect(result.status).toBe('pending');
      expect(result.currentBalance).toBe(5000);
      expect(result.availableBalance).toBe(4000);
      expect(clientMock.rpc).not.toHaveBeenCalled();
    });
  });

  // ─── 4. verifyWalletRequest (Admin Verification) ────────────────────────────

  describe('verifyWalletRequest', () => {
    it('should approve deposit request and add amount via RPC', async () => {
      const pendingReq = {
        id: 'req-dep-1',
        wallet_id: 'wallet-1',
        user_id: 'user-1',
        type: 'deposit',
        amount: 2500,
        transaction_id: 'TRX-111',
        payment_method: 'bkash',
        status: 'pending',
        note: 'Deposit via bkash',
        created_at: '2026-12-10T10:00:00Z',
        updated_at: '2026-12-10T10:00:00Z',
      };

      const approvedReq = {
        ...pendingReq,
        status: 'approved',
        verified_by: 'admin-1',
      };

      const linkedReq = {
        ...approvedReq,
        ledger_transaction_id: 'trx-ledger-1',
      };

      let updateCallCount = 0;
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: pendingReq, error: null }),
            update: jest.fn().mockImplementation(() => {
              updateCallCount += 1;
              const returned = updateCallCount === 1 ? approvedReq : linkedReq;
              return {
                eq: jest.fn().mockImplementation(() => ({
                  eq: jest.fn().mockReturnThis(),
                  select: jest.fn().mockReturnThis(),
                  single: jest
                    .fn()
                    .mockResolvedValue({ data: returned, error: null }),
                })),
              };
            }),
          };
        }
        return {};
      });

      clientMock.rpc.mockResolvedValue({
        data: {
          previousBalance: 1000,
          newBalance: 3500,
          transactionId: 'trx-ledger-1',
        },
        error: null,
      });

      const result = await service.verifyWalletRequest('req-dep-1', 'admin-1', {
        status: 'approved',
        adminNote: 'Verified on bKash portal',
      });

      expect(result.success).toBe(true);
      expect(result.previousBalance).toBe(1000);
      expect(result.newBalance).toBe(3500);
      expect(result.ledgerTransactionId).toBe('trx-ledger-1');
      expect(clientMock.rpc).toHaveBeenCalledWith('update_wallet_balance', {
        p_user_id: 'user-1',
        p_amount: 2500,
        p_type: 'deposit',
        p_order_id: null,
        p_note: 'Deposit via bkash',
        p_transaction_id: 'TRX-111',
      });
      expect(notificationsMock.sendNotification).toHaveBeenCalledTimes(1);
    });

    it('should sync wallets.available_balance and total_balance after deposit RPC succeeds', async () => {
      const pendingReq = {
        id: 'req-dep-sync',
        wallet_id: 'wallet-1',
        user_id: 'user-1',
        type: 'deposit',
        amount: 2000,
        transaction_id: 'TRX-SYNC',
        payment_method: 'bkash',
        status: 'pending',
        note: 'Deposit sync test',
        created_at: '2026-12-31T10:00:00Z',
        updated_at: '2026-12-31T10:00:00Z',
      };
      const approvedReq = { ...pendingReq, status: 'approved' };
      const walletUpdateMock = jest.fn().mockReturnValue({
        eq: jest.fn().mockResolvedValue({ data: null, error: null }),
      });

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'wallets') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: {
                id: 'wallet-1',
                reserved_balance: 100,
                escrow_locked_balance: 400,
              },
              error: null,
            }),
            update: walletUpdateMock,
          };
        }
        return {
          select: jest.fn().mockReturnThis(),
          update: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          is: jest.fn().mockReturnThis(),
          single: jest
            .fn()
            .mockResolvedValueOnce({ data: pendingReq, error: null })
            .mockResolvedValueOnce({ data: approvedReq, error: null })
            .mockResolvedValueOnce({ data: approvedReq, error: null }),
        };
      });

      clientMock.rpc.mockResolvedValueOnce({
        data: {
          previousBalance: 500,
          newBalance: 2500,
          transactionId: 'trx-sync-1',
        },
        error: null,
      });

      const result = await service.verifyWalletRequest(
        'req-dep-sync',
        'admin-1',
        { status: 'approved' },
      );

      expect(result.newBalance).toBe(2500);
      expect(walletUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          balance: 2500,
          available_balance: 2500,
          total_balance: 3000,
        }),
      );
    });

    it('should approve withdrawal request and deduct amount', async () => {
      const pendingReq = {
        id: 'req-wd-1',
        wallet_id: 'wallet-1',
        user_id: 'user-1',
        type: 'withdrawal',
        amount: 1500,
        transaction_id: null,
        payment_method: 'nagad',
        account_number: '01812345678',
        status: 'pending',
        note: 'Withdraw to nagad',
        created_at: '2026-12-10T10:00:00Z',
        updated_at: '2026-12-10T10:00:00Z',
      };

      const approvedReq = {
        ...pendingReq,
        status: 'approved',
        transaction_id: 'NAGAD-PAY-99',
        verified_by: 'admin-1',
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: pendingReq, error: null }),
            update: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                eq: jest.fn().mockReturnThis(),
                select: jest.fn().mockReturnThis(),
                single: jest
                  .fn()
                  .mockResolvedValue({ data: approvedReq, error: null }),
              }),
            }),
          };
        }
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: { wallet_balance: 5000 },
              error: null,
            }),
          };
        }
        return {};
      });

      clientMock.rpc.mockResolvedValue({
        data: {
          previousBalance: 5000,
          newBalance: 3500,
          transactionId: 'trx-wd-ledger-1',
        },
        error: null,
      });

      const result = await service.verifyWalletRequest('req-wd-1', 'admin-1', {
        status: 'approved',
        transactionId: 'NAGAD-PAY-99',
        adminNote: 'Disbursed via Nagad',
      });

      expect(result.success).toBe(true);
      expect(result.previousBalance).toBe(5000);
      expect(result.newBalance).toBe(3500);
      expect(clientMock.rpc).toHaveBeenCalledWith('update_wallet_balance', {
        p_user_id: 'user-1',
        p_amount: -1500,
        p_type: 'withdrawal',
        p_order_id: null,
        p_note: 'Withdraw to nagad',
        p_transaction_id: 'NAGAD-PAY-99',
      });
    });

    it('should reject a pending request without changing wallet balance', async () => {
      const pendingReq = {
        id: 'req-dep-2',
        user_id: 'user-1',
        type: 'deposit',
        amount: 2000,
        transaction_id: 'FAKE-TRX',
        status: 'pending',
        created_at: '2026-12-10T10:00:00Z',
        updated_at: '2026-12-10T10:00:00Z',
      };

      const rejectedReq = {
        ...pendingReq,
        status: 'rejected',
        admin_note: 'Transaction ID not found',
        verified_by: 'admin-1',
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: pendingReq, error: null }),
            update: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                eq: jest.fn().mockReturnThis(),
                select: jest.fn().mockReturnThis(),
                single: jest
                  .fn()
                  .mockResolvedValue({ data: rejectedReq, error: null }),
              }),
            }),
          };
        }
        return {};
      });

      const result = await service.verifyWalletRequest('req-dep-2', 'admin-1', {
        status: 'rejected',
        adminNote: 'Transaction ID not found',
      });

      expect(result.success).toBe(true);
      expect(result.request.status).toBe('rejected');
      expect(clientMock.rpc).not.toHaveBeenCalled();
      expect(notificationsMock.sendNotification).toHaveBeenCalledTimes(1);
    });

    it('should throw BadRequestException if request is already processed', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: { id: 'req-1', status: 'approved' },
          error: null,
        }),
      });

      await expect(
        service.verifyWalletRequest('req-1', 'admin-1', { status: 'approved' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ─── 5. lockEscrow ──────────────────────────────────────────────────────────

  describe('lockEscrow', () => {
    it('should lock escrow for an order and deduct balance', async () => {
      clientMock.rpc.mockResolvedValue({
        data: { newBalance: 5000 },
        error: null,
      });

      const upsertChain: any = {
        upsert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: {
            id: 'esc-1',
            order_id: 'ord-123',
            buyer_id: 'buyer-1',
            amount: 5000,
            status: 'locked',
          },
          error: null,
        }),
      };
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'escrow_locks') {
          return upsertChain;
        }
        return {};
      });

      const result = await service.lockEscrow('ord-123', 'buyer-1', 5000);

      expect(result.success).toBe(true);
      expect(result.orderId).toBe('ord-123');
      expect(result.buyerId).toBe('buyer-1');
      expect(result.amount).toBe(5000);
      expect(result.status).toBe('locked');
    });

    it('should support legacy signature lockEscrow(buyerId, amount, orderId)', async () => {
      clientMock.rpc.mockResolvedValue({
        data: { newBalance: 5000 },
        error: null,
      });

      const upsertChain: any = {
        upsert: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: {
            id: 'esc-1',
            order_id: 'ord-legacy',
            buyer_id: 'buyer-1',
            amount: 3000,
            status: 'locked',
          },
          error: null,
        }),
      };
      clientMock.from.mockReturnValue(upsertChain);

      const result = await service.lockEscrow('buyer-1', 3000, 'ord-legacy');

      expect(result.success).toBe(true);
      expect(result.orderId).toBe('ord-legacy');
      expect(result.buyerId).toBe('buyer-1');
      expect(result.amount).toBe(3000);
    });
  });

  // ─── 6. releaseEscrow ───────────────────────────────────────────────────────

  describe('releaseEscrow', () => {
    it('should credit farmer net payout after deducting commission', async () => {
      const mockOrder = {
        id: 'ord-100',
        farmer_id: 'farmer-1',
        buyer_id: 'buyer-1',
        final_price: 100,
        quantity: 50,
        commission: 250,
      };

      const mockLock = {
        id: 'esc-100',
        order_id: 'ord-100',
        amount: 5000,
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'escrow_locks') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: mockLock, error: null }),
            update: jest.fn().mockReturnThis(),
          };
        }
        if (table === 'orders') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockOrder, error: null }),
          };
        }
        return {};
      });

      clientMock.rpc.mockResolvedValue({
        data: { newBalance: 4750 },
        error: null,
      });

      const result = await service.releaseEscrow('ord-100');

      expect(result.success).toBe(true);
      expect(result.orderId).toBe('ord-100');
      expect(result.farmerId).toBe('farmer-1');
      expect(result.amount).toBe(5000);
      expect(result.commission).toBe(250);
      expect(result.netPayout).toBe(4750);
      expect(result.status).toBe('released');
    });

    it('should throw NotFoundException if order is not found', async () => {
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'escrow_locks') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: null, error: null }),
          };
        }
        if (table === 'orders') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: null,
              error: { message: 'Not found' },
            }),
          };
        }
        return {};
      });

      await expect(service.releaseEscrow('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── 7. refundEscrow ────────────────────────────────────────────────────────

  describe('refundEscrow', () => {
    it('should refund full escrow amount back to buyer', async () => {
      const mockOrder = {
        id: 'ord-200',
        buyer_id: 'buyer-2',
        final_price: 200,
        quantity: 10,
        commission: 100,
      };

      const mockLock = {
        id: 'esc-200',
        order_id: 'ord-200',
        amount: 2000,
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'escrow_locks') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: mockLock, error: null }),
            update: jest.fn().mockReturnThis(),
          };
        }
        if (table === 'orders') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockOrder, error: null }),
          };
        }
        return {};
      });

      clientMock.rpc.mockResolvedValue({
        data: { newBalance: 2000 },
        error: null,
      });

      const result = await service.refundEscrow('ord-200');

      expect(result.success).toBe(true);
      expect(result.orderId).toBe('ord-200');
      expect(result.buyerId).toBe('buyer-2');
      expect(result.amount).toBe(2000);
      expect(result.status).toBe('refunded');
    });
  });

  // ─── 8. getTransactions & getMyWalletRequests ───────────────────────────────

  describe('getTransactions', () => {
    it('should return paginated transaction history for user', async () => {
      const mockRows = [
        {
          id: 'trx-1',
          user_id: 'user-1',
          order_id: 'ord-1',
          type: 'deposit',
          amount: 5000,
          transaction_id: 'TRX-1',
          status: 'completed',
          note: 'Top up',
          created_at: '2026-11-20T10:00:00Z',
        },
      ];

      const chain: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        range: jest.fn().mockResolvedValue({
          data: mockRows,
          count: 1,
          error: null,
        }),
      };
      clientMock.from.mockReturnValue(chain);

      const result = await service.getTransactions('user-1', {
        page: 1,
        limit: 10,
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('trx-1');
      expect(result.data[0].amount).toBe(5000);
      expect(result.data[0].transactionId).toBe('TRX-1');
      expect(result.meta.total).toBe(1);
    });
  });

  describe('getMyWalletRequests', () => {
    it('should return paginated wallet requests for user', async () => {
      const mockRows = [
        {
          id: 'req-1',
          wallet_id: 'wallet-1',
          user_id: 'user-1',
          type: 'deposit',
          amount: 3000,
          transaction_id: 'BKASH-888',
          payment_method: 'bkash',
          status: 'pending',
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T10:00:00Z',
        },
      ];

      const chain: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        range: jest.fn().mockResolvedValue({
          data: mockRows,
          count: 1,
          error: null,
        }),
      };
      clientMock.from.mockReturnValue(chain);

      const result = await service.getMyWalletRequests('user-1', {
        status: 'pending',
        page: 1,
        limit: 10,
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].transactionId).toBe('BKASH-888');
      expect(result.data[0].status).toBe('pending');
      expect(result.meta.total).toBe(1);
    });
  });

  // ─── 9. getEscrowLocks & getEscrowByOrderId ─────────────────────────────────

  describe('getEscrowLocks', () => {
    it('should return active escrow locks for buyer', async () => {
      const mockRows = [
        {
          id: 'esc-1',
          order_id: 'ord-1',
          buyer_id: 'buyer-1',
          amount: 5000,
          status: 'locked',
          created_at: '2026-11-20T10:00:00Z',
        },
      ];

      const chain: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockResolvedValue({
          data: mockRows,
          error: null,
        }),
      };
      clientMock.from.mockReturnValue(chain);

      const result = await service.getEscrowLocks('buyer-1');

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('esc-1');
      expect(result[0].amount).toBe(5000);
    });
  });

  describe('getEscrowByOrderId', () => {
    it('should throw ForbiddenException if user is not buyer, farmer, or admin', async () => {
      const mockOrder = {
        id: 'ord-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        status: 'pending',
      };

      const chain: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: mockOrder, error: null }),
      };
      clientMock.from.mockReturnValue(chain);

      await expect(
        service.getEscrowByOrderId('ord-1', 'intruder-id', 'buyer'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should return escrow details if user is a participant', async () => {
      const mockOrder = {
        id: 'ord-1',
        buyer_id: 'buyer-1',
        farmer_id: 'farmer-1',
        status: 'pending',
        final_price: 100,
        quantity: 50,
        commission: 250,
      };

      const mockLock = {
        id: 'esc-1',
        order_id: 'ord-1',
        buyer_id: 'buyer-1',
        amount: 5000,
        status: 'locked',
        created_at: '2026-11-20T10:00:00Z',
      };

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'orders') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest
              .fn()
              .mockResolvedValue({ data: mockOrder, error: null }),
          };
        }
        if (table === 'escrow_locks') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: mockLock, error: null }),
          };
        }
        if (table === 'transactions') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            order: jest.fn().mockResolvedValue({ data: [], error: null }),
          };
        }
        return {};
      });

      const result = await service.getEscrowByOrderId(
        'ord-1',
        'buyer-1',
        'buyer',
      );

      expect(result.orderId).toBe('ord-1');
      expect(result.buyerId).toBe('buyer-1');
      expect(result.farmerId).toBe('farmer-1');
      expect(result.totalAmount).toBe(5000);
      expect(result.commission).toBe(250);
      expect(result.escrowLock?.amount).toBe(5000);
    });
  });

  // ─── 10. Admin Wallet & Request Listing ────────────────────────────────────

  describe('adminListWallets', () => {
    it('should list wallets and attach user profile details without FK join', async () => {
      const mockWallets = [
        {
          id: 'w-1',
          user_id: 'u-1',
          balance: 5000,
          total_deposited: 8000,
          total_withdrawn: 3000,
          status: 'active',
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T11:00:00Z',
        },
      ];
      const mockProfiles = [
        {
          id: 'u-1',
          name: 'Farmer Karim',
          phone: '01711111111',
          role: 'farmer',
        },
      ];

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'wallets') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            order: jest.fn().mockReturnThis(),
            range: jest
              .fn()
              .mockResolvedValue({ data: mockWallets, count: 1, error: null }),
          };
        }
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            in: jest
              .fn()
              .mockResolvedValue({ data: mockProfiles, error: null }),
          };
        }
        return {};
      });

      const result = await service.adminListWallets({
        status: 'active',
        page: 1,
        limit: 20,
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('w-1');
      expect(result.data[0].name).toBe('Farmer Karim');
      expect(result.data[0].balance).toBe(5000);
      expect(result.data[0].user).toEqual({
        id: 'u-1',
        name: 'Farmer Karim',
        phone: '01711111111',
        role: 'farmer',
      });
      expect(result.meta).toEqual({
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
      });
    });

    it('should throw InternalServerErrorException on wallets query error', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        range: jest.fn().mockResolvedValue({
          data: null,
          count: null,
          error: { message: 'DB error' },
        }),
      });

      await expect(service.adminListWallets()).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });

  describe('adminListWalletRequests', () => {
    it('should list wallet requests and attach user profiles without FK join', async () => {
      const mockRequests = [
        {
          id: 'req-1',
          wallet_id: 'w-1',
          user_id: 'u-1',
          type: 'deposit',
          amount: 2000,
          transaction_id: 'BKASH-123',
          payment_method: 'bkash',
          account_number: '01700000000',
          status: 'pending',
          note: 'Deposit via bkash',
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T10:00:00Z',
        },
      ];
      const mockProfiles = [
        {
          id: 'u-1',
          name: 'Buyer Rahim',
          phone: '01800000000',
          role: 'buyer',
          wallet_balance: 1500,
        },
      ];

      const orSpy = jest.fn().mockReturnThis();
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            or: orSpy,
            order: jest.fn().mockReturnThis(),
            range: jest
              .fn()
              .mockResolvedValue({ data: mockRequests, count: 1, error: null }),
          };
        }
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            in: jest
              .fn()
              .mockResolvedValue({ data: mockProfiles, error: null }),
          };
        }
        return {};
      });

      const result = await service.adminListWalletRequests({
        type: 'deposit',
        status: 'pending',
        search: 'BKASH,()',
        page: 1,
        limit: 20,
      });

      expect(orSpy).toHaveBeenCalledWith(
        'transaction_id.ilike.%BKASH%,account_number.ilike.%BKASH%',
      );
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('req-1');
      expect(result.data[0].transactionId).toBe('BKASH-123');
      expect(result.data[0].user).toEqual({
        id: 'u-1',
        name: 'Buyer Rahim',
        phone: '01800000000',
        role: 'buyer',
        walletBalance: 1500,
      });
      expect(result.meta).toEqual({
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
      });
    });

    it('should throw InternalServerErrorException on wallet_requests query error', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        range: jest.fn().mockResolvedValue({
          data: null,
          count: null,
          error: { message: 'DB error' },
        }),
      });

      await expect(service.adminListWalletRequests()).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });

  describe('getWalletRequestById', () => {
    it('should return wallet request with user profile for admin', async () => {
      const mockRequest = {
        id: 'req-1',
        wallet_id: 'w-1',
        user_id: 'u-1',
        type: 'withdrawal',
        amount: 1000,
        status: 'pending',
        created_at: '2026-12-10T10:00:00Z',
        updated_at: '2026-12-10T10:00:00Z',
      };
      const mockProfiles = [
        {
          id: 'u-1',
          name: 'Farmer Karim',
          phone: '01711111111',
          role: 'farmer',
          wallet_balance: 3000,
        },
      ];

      clientMock.from.mockImplementation((table: string) => {
        if (table === 'wallet_requests') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest
              .fn()
              .mockResolvedValue({ data: mockRequest, error: null }),
          };
        }
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            in: jest
              .fn()
              .mockResolvedValue({ data: mockProfiles, error: null }),
          };
        }
        return {};
      });

      const result = await service.getWalletRequestById('req-1', '', 'ADMIN');

      expect(result.id).toBe('req-1');
      expect(result.user?.name).toBe('Farmer Karim');
      expect(result.user?.walletBalance).toBe(3000);
    });

    it('should throw ForbiddenException when non-owner non-admin accesses request', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({
          data: { id: 'req-1', user_id: 'u-1', type: 'deposit', amount: 500 },
          error: null,
        }),
      });

      await expect(
        service.getWalletRequestById('req-1', 'other-user', 'buyer'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw NotFoundException when request does not exist', async () => {
      clientMock.from.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
      });

      await expect(
        service.getWalletRequestById('missing-id', '', 'ADMIN'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('releaseEscrow double-release protection', () => {
    it('should throw BadRequestException if escrow lock is already released', async () => {
      clientMock.from.mockImplementation((table: string) => {
        if (table === 'escrow_locks') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            maybeSingle: jest.fn().mockResolvedValue({
              data: { id: 'esc-1', order_id: 'ord-1', status: 'released' },
              error: null,
            }),
          };
        }
        if (table === 'orders') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({
              data: {
                id: 'ord-1',
                farmer_id: 'f-1',
                final_price: 100,
                quantity: 1,
              },
              error: null,
            }),
          };
        }
        return {};
      });

      await expect(service.releaseEscrow('ord-1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});

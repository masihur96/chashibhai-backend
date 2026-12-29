import { Test, TestingModule } from '@nestjs/testing';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { SupabaseService } from '../supabase/supabase.service';
import { Reflector } from '@nestjs/core';

describe('AdminController', () => {
  let controller: AdminController;
  let adminService: Partial<Record<keyof AdminService, jest.Mock>>;

  beforeEach(async () => {
    adminService = {
      getDashboard: jest.fn(),
      getUsers: jest.fn(),
      verifyUser: jest.fn(),
      banUser: jest.fn(),
      getProducts: jest.fn(),
      updateProductStatus: jest.fn(),
      getOrders: jest.fn(),
      updateOrderStatus: jest.fn(),
      getActiveEscrowLocks: jest.fn(),
      forceReleaseEscrow: jest.fn(),
      getWallets: jest.fn(),
      getWalletRequests: jest.fn(),
      getWalletRequestById: jest.fn(),
      verifyWalletRequest: jest.fn(),
      getRevenueAnalytics: jest.fn(),
      getTopFarmers: jest.fn(),
      getTopBuyers: jest.fn(),
      getTransactionReportCsv: jest.fn(),
      getSoftDeleteSummary: jest.fn(),
      listSoftDeletedRecords: jest.fn(),
      softDeleteRecord: jest.fn(),
      restoreSoftDeletedRecord: jest.fn(),
      hardDeleteRecord: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        {
          provide: AdminService,
          useValue: adminService,
        },
        {
          provide: SupabaseService,
          useValue: {
            getAdminClient: jest.fn(),
          },
        },
        Reflector,
      ],
    }).compile();

    controller = module.get<AdminController>(AdminController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('GET /dashboard', () => {
    it('should return aggregated dashboard statistics', async () => {
      const mockStats = {
        totalUsers: 100,
        totalFarmers: 60,
        totalBuyers: 40,
        activeProducts: 25,
        activeOrders: 10,
        totalRevenue: 50000,
        pendingKyc: 5,
        activeEscrow: 12000,
      };

      (adminService.getDashboard as jest.Mock).mockResolvedValue(mockStats);

      const result = await controller.getDashboard();

      expect(result).toEqual({ success: true, data: mockStats });
      expect(adminService.getDashboard).toHaveBeenCalled();
    });
  });

  describe('GET /users', () => {
    it('should return paginated filtered users', async () => {
      const mockResult = {
        data: [{ id: 'u-1', name: 'Abdul' }],
        meta: { page: 1, limit: 10, total: 1, totalPages: 1 },
      };
      (adminService.getUsers as jest.Mock).mockResolvedValue(mockResult);

      const result = await controller.getUsers({ role: 'farmer' });

      expect(result).toEqual({
        success: true,
        data: mockResult.data,
        meta: mockResult.meta,
      });
      expect(adminService.getUsers).toHaveBeenCalledWith({ role: 'farmer' });
    });
  });

  describe('PATCH /users/:id/verify', () => {
    it('should verify user NID status', async () => {
      const mockResult = { success: true, message: 'User verified' };
      (adminService.verifyUser as jest.Mock).mockResolvedValue(mockResult);

      const result = await controller.verifyUser('u-1', { isVerified: true });

      expect(result).toEqual(mockResult);
      expect(adminService.verifyUser).toHaveBeenCalledWith('u-1', {
        isVerified: true,
      });
    });
  });

  describe('PATCH /users/:id/ban', () => {
    it('should ban a user', async () => {
      const mockResult = { success: true, message: 'User banned' };
      (adminService.banUser as jest.Mock).mockResolvedValue(mockResult);

      const result = await controller.banUser('u-1', { isBanned: true });

      expect(result).toEqual(mockResult);
      expect(adminService.banUser).toHaveBeenCalledWith('u-1', {
        isBanned: true,
      });
    });
  });

  describe('GET /products', () => {
    it('should return all products', async () => {
      const mockProducts = {
        data: [{ id: 'p-1', productName: 'Rice' }],
        meta: { page: 1, limit: 10, total: 1, totalPages: 1 },
      };
      (adminService.getProducts as jest.Mock).mockResolvedValue(mockProducts);

      const result = await controller.getProducts({ status: 'active' });

      expect(result).toEqual({
        success: true,
        data: mockProducts.data,
        meta: mockProducts.meta,
      });
    });
  });

  describe('PATCH /products/:id/status', () => {
    it('should change product status', async () => {
      const mockResult = { success: true, message: 'Status updated' };
      (adminService.updateProductStatus as jest.Mock).mockResolvedValue(
        mockResult,
      );

      const result = await controller.updateProductStatus('p-1', {
        status: 'cancelled',
      });

      expect(result).toEqual(mockResult);
      expect(adminService.updateProductStatus).toHaveBeenCalledWith('p-1', {
        status: 'cancelled',
      });
    });
  });

  describe('GET /orders', () => {
    it('should return all orders', async () => {
      const mockOrders = {
        data: [{ id: 'ord-1', status: 'pending' }],
        meta: { page: 1, limit: 10, total: 1, totalPages: 1 },
      };
      (adminService.getOrders as jest.Mock).mockResolvedValue(mockOrders);

      const result = await controller.getOrders({ status: 'pending' });

      expect(result).toEqual({
        success: true,
        data: mockOrders.data,
        meta: mockOrders.meta,
      });
    });
  });

  describe('PATCH /orders/:id/status', () => {
    it('should override order status', async () => {
      const mockResult = { success: true, message: 'Status overridden' };
      (adminService.updateOrderStatus as jest.Mock).mockResolvedValue(
        mockResult,
      );

      const result = await controller.updateOrderStatus('ord-1', {
        status: 'delivered',
      });

      expect(result).toEqual(mockResult);
      expect(adminService.updateOrderStatus).toHaveBeenCalledWith('ord-1', {
        status: 'delivered',
      });
    });
  });

  describe('GET /wallet/escrow', () => {
    it('should return active escrow locks', async () => {
      const mockLocks = [{ id: 'esc-1', amount: 5000 }];
      (adminService.getActiveEscrowLocks as jest.Mock).mockResolvedValue(
        mockLocks,
      );

      const result = await controller.getActiveEscrow();

      expect(result).toEqual({ success: true, data: mockLocks });
    });
  });

  describe('POST /wallet/escrow/:orderId/release', () => {
    it('should force release escrow', async () => {
      const mockRelease = { success: true, netPayout: 4750 };
      (adminService.forceReleaseEscrow as jest.Mock).mockResolvedValue(
        mockRelease,
      );

      const result = await controller.forceReleaseEscrow('ord-1');

      expect(result).toEqual({ success: true, data: mockRelease });
      expect(adminService.forceReleaseEscrow).toHaveBeenCalledWith('ord-1');
    });
  });

  describe('GET /wallets', () => {
    it('should return paginated list of user wallets', async () => {
      const mockWallets = {
        data: [{ id: 'w-1', userId: 'u-1', balance: 5000, status: 'active' }],
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      };
      (adminService.getWallets as jest.Mock).mockResolvedValue(mockWallets);

      const result = await controller.getWallets({ status: 'active' });

      expect(result).toEqual({
        success: true,
        data: mockWallets.data,
        meta: mockWallets.meta,
      });
      expect(adminService.getWallets).toHaveBeenCalledWith({
        status: 'active',
      });
    });
  });

  describe('GET /wallet/requests', () => {
    it('should return paginated deposit/withdrawal requests', async () => {
      const mockRequests = {
        data: [
          {
            id: 'req-1',
            type: 'deposit',
            amount: 2000,
            transactionId: 'TRX-1',
            status: 'pending',
          },
        ],
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      };
      (adminService.getWalletRequests as jest.Mock).mockResolvedValue(
        mockRequests,
      );

      const result = await controller.getWalletRequests({ status: 'pending' });

      expect(result).toEqual({
        success: true,
        data: mockRequests.data,
        meta: mockRequests.meta,
      });
      expect(adminService.getWalletRequests).toHaveBeenCalledWith({
        status: 'pending',
      });
    });
  });

  describe('GET /wallet/requests/:id', () => {
    it('should return single wallet request details', async () => {
      const mockRequest = {
        id: 'req-1',
        type: 'deposit',
        amount: 2000,
        status: 'pending',
      };
      (adminService.getWalletRequestById as jest.Mock).mockResolvedValue(
        mockRequest,
      );

      const result = await controller.getWalletRequestById('req-1');

      expect(result).toEqual({ success: true, data: mockRequest });
      expect(adminService.getWalletRequestById).toHaveBeenCalledWith('req-1');
    });
  });

  describe('PATCH /wallet/requests/:id/verify', () => {
    it('should verify a wallet deposit or withdrawal request', async () => {
      const mockVerified = {
        success: true,
        newBalance: 7000,
        message: 'Deposit of ৳2000 verified and added to wallet.',
      };
      (adminService.verifyWalletRequest as jest.Mock).mockResolvedValue(
        mockVerified,
      );

      const result = await controller.verifyWalletRequest(
        'req-1',
        { status: 'approved', adminNote: 'Matched TrxID' },
        { sub: 'admin-1' },
      );

      expect(result).toEqual({ success: true, data: mockVerified });
      expect(adminService.verifyWalletRequest).toHaveBeenCalledWith(
        'req-1',
        'admin-1',
        { status: 'approved', adminNote: 'Matched TrxID' },
      );
    });
  });

  describe('GET /analytics/revenue', () => {
    it('should return revenue analytics', async () => {
      const mockAnalytics = { totalRevenue: 100000, dailyBreakdown: [] };
      (adminService.getRevenueAnalytics as jest.Mock).mockResolvedValue(
        mockAnalytics,
      );

      const result = await controller.getRevenueAnalytics({});

      expect(result).toEqual({ success: true, data: mockAnalytics });
    });
  });

  describe('GET /analytics/top-farmers', () => {
    it('should return top farmers', async () => {
      const mockFarmers = [{ farmerId: 'f-1', deliveredOrdersCount: 20 }];
      (adminService.getTopFarmers as jest.Mock).mockResolvedValue(mockFarmers);

      const result = await controller.getTopFarmers({ limit: 10 });

      expect(result).toEqual({ success: true, data: mockFarmers });
    });
  });

  describe('GET /analytics/top-buyers', () => {
    it('should return top buyers', async () => {
      const mockBuyers = [{ buyerId: 'b-1', totalSpend: 50000 }];
      (adminService.getTopBuyers as jest.Mock).mockResolvedValue(mockBuyers);

      const result = await controller.getTopBuyers({ limit: 10 });

      expect(result).toEqual({ success: true, data: mockBuyers });
    });
  });

  describe('GET /reports/transactions', () => {
    it('should return CSV text', async () => {
      const mockCsv = 'Transaction ID,User ID,Amount\ntrx-1,user-1,100';
      (adminService.getTransactionReportCsv as jest.Mock).mockResolvedValue(
        mockCsv,
      );

      const result = await controller.exportTransactionsReport();

      expect(result).toBe(mockCsv);
    });
  });

  describe('Soft-delete management endpoints', () => {
    const adminUser = { supabaseId: 'admin-uuid-1' };
    const recordId = '11111111-1111-1111-1111-111111111111';

    it('GET /soft-delete/tables should return soft-delete summary', async () => {
      const mockSummary = { totalTables: 27, totalDeleted: 2, tables: [] };
      (adminService.getSoftDeleteSummary as jest.Mock).mockResolvedValue(
        mockSummary,
      );

      const result = await controller.getSoftDeleteSummary();
      expect(result).toEqual({ success: true, data: mockSummary });
    });

    it('GET /soft-delete/:table should list soft-deleted records', async () => {
      const mockList = {
        table: 'products',
        data: [{ id: recordId }],
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      };
      (adminService.listSoftDeletedRecords as jest.Mock).mockResolvedValue(
        mockList,
      );

      const result = await controller.listSoftDeletedRecords('products', {
        page: 1,
        limit: 20,
      });

      expect(result).toEqual({
        success: true,
        table: 'products',
        data: mockList.data,
        meta: mockList.meta,
      });
    });

    it('DELETE /soft-delete/:table/:id should soft-delete a record', async () => {
      const mockResp = { success: true, message: 'Soft-deleted' };
      (adminService.softDeleteRecord as jest.Mock).mockResolvedValue(mockResp);

      const result = await controller.softDeleteRecord(
        'products',
        recordId,
        adminUser,
      );

      expect(result).toEqual(mockResp);
      expect(adminService.softDeleteRecord).toHaveBeenCalledWith(
        'products',
        recordId,
        'admin-uuid-1',
      );
    });

    it('PATCH /soft-delete/:table/:id/restore should restore a soft-deleted record', async () => {
      const mockResp = { success: true, message: 'Restored' };
      (adminService.restoreSoftDeletedRecord as jest.Mock).mockResolvedValue(
        mockResp,
      );

      const result = await controller.restoreSoftDeletedRecord(
        'buying_groups',
        recordId,
        { cascade: true },
        adminUser,
      );

      expect(result).toEqual(mockResp);
      expect(adminService.restoreSoftDeletedRecord).toHaveBeenCalledWith(
        'buying_groups',
        recordId,
        'admin-uuid-1',
        true,
      );
    });

    it('DELETE /soft-delete/:table/:id/permanent should permanently delete a soft-deleted record', async () => {
      const mockResp = { success: true, message: 'Permanently deleted' };
      (adminService.hardDeleteRecord as jest.Mock).mockResolvedValue(mockResp);

      const result = await controller.hardDeleteRecord(
        'products',
        recordId,
        adminUser,
      );

      expect(result).toEqual(mockResp);
      expect(adminService.hardDeleteRecord).toHaveBeenCalledWith(
        'products',
        recordId,
        'admin-uuid-1',
      );
    });
  });
});

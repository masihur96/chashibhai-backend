import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DemandsService } from '../../modules/demands/demands.service';
import { GroupsService } from '../../modules/groups/groups.service';
import { ReviewsService } from '../../modules/reviews/reviews.service';
import { NotificationsService } from '../../modules/notifications/notifications.service';
import { NegotiationsService } from '../../modules/negotiations/negotiations.service';
import { BidsService } from '../../modules/bids/bids.service';
import { OrdersService } from '../../modules/orders/orders.service';
import { WalletService } from '../../modules/wallet/wallet.service';
import { UsersService } from '../../modules/users/users.service';
import { AdminService } from '../../modules/admin/admin.service';

function makeChain(result: { data?: any; error?: any; count?: number | null }) {
  const chain: any = {
    select: jest.fn().mockReturnThis(),
    insert: jest.fn().mockReturnThis(),
    update: jest.fn().mockReturnThis(),
    delete: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    in: jest.fn().mockReturnThis(),
    is: jest.fn().mockReturnThis(),
    not: jest.fn().mockReturnThis(),
    or: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    range: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    single: jest.fn().mockResolvedValue(result),
    maybeSingle: jest.fn().mockResolvedValue(result),
    then: (resolve: any, reject?: any) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

describe('Per-Module Soft Delete & Admin Restoration', () => {
  describe('DemandsService soft delete', () => {
    it('cascades soft delete from demand_posts to demand_offers', async () => {
      const findChain = makeChain({
        data: { id: 'dem-1', buyer_id: 'buyer-1' },
        error: null,
      });
      const demandUpdateChain = makeChain({ data: null, error: null });
      const offersUpdateChain = makeChain({ data: null, error: null });

      const from = jest
        .fn()
        .mockReturnValueOnce(findChain)
        .mockReturnValueOnce(demandUpdateChain)
        .mockReturnValueOnce(offersUpdateChain);

      const service = new DemandsService(
        { getAdminClient: () => ({ from }) } as any,
        {} as any,
        { sendNotification: jest.fn() } as any,
      );

      const res = await service.remove('dem-1', 'buyer-1');
      expect(res.success).toBe(true);
      expect(demandUpdateChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'buyer-1',
        }),
      );
      expect(offersUpdateChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'buyer-1',
        }),
      );
    });

    it('soft-deletes a farmer demand offer and blocks deleting accepted offers for non-admins', async () => {
      const acceptedChain = makeChain({
        data: {
          id: 'off-1',
          demand_id: 'dem-1',
          farmer_id: 'farmer-1',
          status: 'accepted',
        },
        error: null,
      });
      const fromAccepted = jest.fn().mockReturnValueOnce(acceptedChain);
      const service1 = new DemandsService(
        { getAdminClient: () => ({ from: fromAccepted }) } as any,
        {} as any,
        {} as any,
      );

      await expect(
        service1.removeOffer('dem-1', 'off-1', 'farmer-1', 'FARMER'),
      ).rejects.toThrow(BadRequestException);

      const pendingChain = makeChain({
        data: {
          id: 'off-2',
          demand_id: 'dem-1',
          farmer_id: 'farmer-1',
          status: 'pending',
        },
        error: null,
      });
      const updateChain = makeChain({ data: null, error: null });
      const fromPending = jest
        .fn()
        .mockReturnValueOnce(pendingChain)
        .mockReturnValueOnce(updateChain);
      const service2 = new DemandsService(
        { getAdminClient: () => ({ from: fromPending }) } as any,
        {} as any,
        {} as any,
      );

      const res = await service2.removeOffer(
        'dem-1',
        'off-2',
        'farmer-1',
        'FARMER',
      );
      expect(res.success).toBe(true);
      expect(updateChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'farmer-1',
        }),
      );
    });
  });

  describe('GroupsService.removeMessage', () => {
    it('allows message sender to soft-delete their message and blocks non-sender/non-creator', async () => {
      const msgChain = makeChain({
        data: { id: 'msg-1', group_id: 'grp-1', sender_id: 'user-1' },
        error: null,
      });
      const grpChain = makeChain({
        data: { id: 'grp-1', created_by: 'creator-1' },
        error: null,
      });
      const updChain = makeChain({ data: null, error: null });

      const from = jest
        .fn()
        .mockReturnValueOnce(msgChain)
        .mockReturnValueOnce(grpChain)
        .mockReturnValueOnce(updChain);

      const service = new GroupsService(
        { getAdminClient: () => ({ from }) } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const res = await service.removeMessage('grp-1', 'msg-1', 'user-1');
      expect(res.success).toBe(true);
      expect(updChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'user-1',
        }),
      );

      const fromDenied = jest
        .fn()
        .mockReturnValueOnce(msgChain)
        .mockReturnValueOnce(grpChain);
      const service2 = new GroupsService(
        { getAdminClient: () => ({ from: fromDenied }) } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      await expect(
        service2.removeMessage('grp-1', 'msg-1', 'stranger', 'BUYER'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('ReviewsService.remove', () => {
    it('soft-deletes review and recalculates reviewee rating', async () => {
      const findChain = makeChain({
        data: { id: 'rev-1', reviewer_id: 'buyer-1', reviewee_id: 'farmer-1' },
        error: null,
      });
      const delChain = makeChain({ data: null, error: null });
      const remChain = makeChain({ data: [{ rating: 4 }, { rating: 5 }], error: null });
      const profUpdChain = makeChain({ data: null, error: null });

      const from = jest
        .fn()
        .mockReturnValueOnce(findChain)
        .mockReturnValueOnce(delChain)
        .mockReturnValueOnce(remChain)
        .mockReturnValueOnce(profUpdChain);

      const service = new ReviewsService(
        { getAdminClient: () => ({ from }) } as any,
        {} as any,
        {} as any,
      );

      const res = await service.remove('rev-1', 'buyer-1');
      expect(res.success).toBe(true);
      expect(delChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'buyer-1',
        }),
      );
      expect(profUpdChain.update).toHaveBeenCalledWith(
        expect.objectContaining({ rating: 4.5, rating_count: 2 }),
      );
    });
  });

  describe('NotificationsService soft delete', () => {
    it('soft-deletes a notification owned by the caller', async () => {
      const findChain = makeChain({
        data: { id: 'notif-1', user_id: 'user-1' },
        error: null,
      });
      const updChain = makeChain({ data: null, error: null });
      const from = jest
        .fn()
        .mockReturnValueOnce(findChain)
        .mockReturnValueOnce(updChain);

      const service = new NotificationsService(
        { getAdminClient: () => ({ from }) } as any,
        {} as any,
        {} as any,
      );

      const res = await service.remove('notif-1', 'user-1');
      expect(res.success).toBe(true);
      expect(updChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'user-1',
        }),
      );
    });

    it('soft-deletes an FCM token owned by the caller', async () => {
      const findChain = makeChain({
        data: { id: 'tok-1', user_id: 'user-1', token: 'fcm-abc' },
        error: null,
      });
      const updChain = makeChain({ data: null, error: null });
      const from = jest
        .fn()
        .mockReturnValueOnce(findChain)
        .mockReturnValueOnce(updChain);

      const service = new NotificationsService(
        { getAdminClient: () => ({ from }) } as any,
        {} as any,
        {} as any,
      );

      const res = await service.removeFcmToken('user-1', 'fcm-abc');
      expect(res.success).toBe(true);
      expect(updChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'user-1',
          updated_at: expect.any(String),
        }),
      );
    });
  });

  describe('NegotiationsService soft delete', () => {
    it('cascades soft delete to negotiation_offers and blocks non-admin on accepted negotiation', async () => {
      const acceptedChain = makeChain({
        data: {
          id: 'neg-1',
          buyer_id: 'buyer-1',
          farmer_id: 'farmer-1',
          status: 'accepted',
        },
        error: null,
      });
      const serviceBlocked = new NegotiationsService(
        { getAdminClient: () => ({ from: jest.fn().mockReturnValueOnce(acceptedChain) }) } as any,
        {} as any,
        {} as any,
        {} as any,
      );
      await expect(
        serviceBlocked.remove('neg-1', 'buyer-1', 'BUYER'),
      ).rejects.toThrow(BadRequestException);

      const pendingChain = makeChain({
        data: {
          id: 'neg-2',
          buyer_id: 'buyer-1',
          farmer_id: 'farmer-1',
          status: 'pending',
        },
        error: null,
      });
      const offersChain = makeChain({ data: null, error: null });
      const negChain = makeChain({ data: null, error: null });
      const from = jest
        .fn()
        .mockReturnValueOnce(pendingChain)
        .mockReturnValueOnce(offersChain)
        .mockReturnValueOnce(negChain);

      const service = new NegotiationsService(
        { getAdminClient: () => ({ from }) } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const res = await service.remove('neg-2', 'buyer-1', 'BUYER');
      expect(res.success).toBe(true);
      expect(offersChain.update).toHaveBeenCalledWith(
        expect.objectContaining({ deleted_by: 'buyer-1' }),
      );
      expect(negChain.update).toHaveBeenCalledWith(
        expect.objectContaining({ deleted_by: 'buyer-1' }),
      );
    });
  });

  describe('BidsService.remove', () => {
    it('soft-deletes outbid/cancelled bid and blocks winning bid for non-admin', async () => {
      const wonChain = makeChain({
        data: { id: 'bid-1', buyer_id: 'buyer-1', status: 'won' },
        error: null,
      });
      const svc1 = new BidsService(
        { getAdminClient: () => ({ from: jest.fn().mockReturnValueOnce(wonChain) }) } as any,
        {} as any,
      );
      await expect(svc1.remove('bid-1', 'buyer-1', 'BUYER')).rejects.toThrow(
        BadRequestException,
      );

      const outbidChain = makeChain({
        data: { id: 'bid-2', buyer_id: 'buyer-1', status: 'outbid' },
        error: null,
      });
      const updChain = makeChain({ data: null, error: null });
      const svc2 = new BidsService(
        {
          getAdminClient: () => ({
            from: jest
              .fn()
              .mockReturnValueOnce(outbidChain)
              .mockReturnValueOnce(updChain),
          }),
        } as any,
        {} as any,
      );
      const res = await svc2.remove('bid-2', 'buyer-1', 'BUYER');
      expect(res.success).toBe(true);
      expect(updChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'buyer-1',
          status: 'cancelled',
        }),
      );
    });
  });

  describe('OrdersService.remove', () => {
    it('allows soft-deleting cancelled orders and rejects active pending orders', async () => {
      const pendingChain = makeChain({
        data: {
          id: 'ord-1',
          buyer_id: 'buyer-1',
          farmer_id: 'farmer-1',
          status: 'pending',
          escrow_status: 'locked',
        },
        error: null,
      });
      const svc1 = new OrdersService(
        { getAdminClient: () => ({ from: jest.fn().mockReturnValueOnce(pendingChain) }) } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      await expect(svc1.remove('ord-1', 'buyer-1', 'BUYER')).rejects.toThrow(
        BadRequestException,
      );

      const cancelledChain = makeChain({
        data: {
          id: 'ord-2',
          buyer_id: 'buyer-1',
          farmer_id: 'farmer-1',
          status: 'cancelled',
          escrow_status: 'refunded',
        },
        error: null,
      });
      const updChain = makeChain({ data: null, error: null });
      const svc2 = new OrdersService(
        {
          getAdminClient: () => ({
            from: jest
              .fn()
              .mockReturnValueOnce(cancelledChain)
              .mockReturnValueOnce(updChain),
          }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const res = await svc2.remove('ord-2', 'buyer-1', 'BUYER');
      expect(res.success).toBe(true);
      expect(updChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'buyer-1',
        }),
      );
    });
  });

  describe('WalletService.removeWalletRequest', () => {
    it('soft-deletes pending request and blocks approved request for non-admin', async () => {
      const approvedChain = makeChain({
        data: { id: 'req-1', user_id: 'user-1', status: 'approved' },
        error: null,
      });
      const svc1 = new WalletService(
        {} as any,
        { getAdminClient: () => ({ from: jest.fn().mockReturnValueOnce(approvedChain) }) } as any,
      );
      await expect(
        svc1.removeWalletRequest('req-1', 'user-1', 'BUYER'),
      ).rejects.toThrow(BadRequestException);

      const pendingChain = makeChain({
        data: { id: 'req-2', user_id: 'user-1', status: 'pending' },
        error: null,
      });
      const updChain = makeChain({ data: null, error: null });
      const svc2 = new WalletService(
        {} as any,
        {
          getAdminClient: () => ({
            from: jest
              .fn()
              .mockReturnValueOnce(pendingChain)
              .mockReturnValueOnce(updChain),
          }),
        } as any,
      );
      const res = await svc2.removeWalletRequest('req-2', 'user-1', 'BUYER');
      expect(res.success).toBe(true);
      expect(updChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'user-1',
        }),
      );
    });
  });

  describe('UsersService.delete', () => {
    it('soft-deletes both profiles and prisma users', async () => {
      const findChain = makeChain({ data: { id: 'user-1' }, error: null });
      const updChain = makeChain({ data: null, error: null });
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });

      const service = new UsersService(
        {
          getAdminClient: () => ({
            from: jest
              .fn()
              .mockReturnValueOnce(findChain)
              .mockReturnValueOnce(updChain),
          }),
        } as any,
        { user: { updateMany } } as any,
      );

      const res = await service.delete('user-1', 'admin-1');
      expect(res.success).toBe(true);
      expect(updChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
          deleted_by: 'admin-1',
        }),
      );
      expect(updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'user-1', deleted_at: null },
          data: expect.objectContaining({
            deleted_at: expect.any(Date),
            deleted_by: 'admin-1',
          }),
        }),
      );
    });
  });

  describe('AdminService soft-delete management & restore', () => {
    it('rejects unsupported table names', async () => {
      const service = new AdminService(
        { getAdminClient: () => ({ from: jest.fn() }) } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.listSoftDeletedRecords('unknown_table'),
      ).rejects.toThrow(BadRequestException);
    });

    it('restores soft-deleted buying_groups with cascade=true and logs audit', async () => {
      const findDeleted = makeChain({
        data: { id: 'grp-1', deleted_at: '2026-12-29T10:00:00Z' },
        error: null,
      });
      const restoreGroup = makeChain({
        data: { id: 'grp-1', deleted_at: null, deleted_by: null },
        error: null,
      });
      const restoreMembers = makeChain({ data: null, error: null });
      const restoreMessages = makeChain({ data: null, error: null });
      const auditInsert = makeChain({ data: null, error: null });

      const from = jest
        .fn()
        .mockReturnValueOnce(findDeleted)
        .mockReturnValueOnce(restoreGroup)
        .mockReturnValueOnce(restoreMembers)
        .mockReturnValueOnce(restoreMessages)
        .mockReturnValueOnce(auditInsert);

      const service = new AdminService(
        { getAdminClient: () => ({ from }) } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const res = await service.restoreSoftDeletedRecord(
        'buying_groups',
        'grp-1',
        'admin-1',
        true,
      );

      expect(res.success).toBe(true);
      expect(res.restoredChildren).toEqual(['group_members', 'group_messages']);
      expect(restoreGroup.update).toHaveBeenCalledWith(
        expect.objectContaining({ deleted_at: null, deleted_by: null }),
      );
      expect(auditInsert.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          admin_id: 'admin-1',
          action: 'RESTORE',
          entity_type: 'buying_groups',
          entity_id: 'grp-1',
        }),
      );
    });

    it('refuses permanent hard delete if record is still active', async () => {
      const activeChain = makeChain({
        data: { id: 'prod-1', deleted_at: null },
        error: null,
      });
      const service = new AdminService(
        { getAdminClient: () => ({ from: jest.fn().mockReturnValueOnce(activeChain) }) } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.hardDeleteRecord('products', 'prod-1', 'admin-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when restoring a non-existent soft-deleted record', async () => {
      const missingChain = makeChain({ data: null, error: null });
      const service = new AdminService(
        { getAdminClient: () => ({ from: jest.fn().mockReturnValueOnce(missingChain) }) } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.restoreSoftDeletedRecord('products', 'missing-id', 'admin-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});

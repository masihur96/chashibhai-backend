import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  InternalServerErrorException,
  Logger,
  Optional,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { BidsGateway } from './bids.gateway';
import { CreateBidDto } from './dto/create-bid.dto';
import { EscrowService } from '../wallet/escrow.service';
import { OrdersService } from '../orders/orders.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  buildSoftDeletePayload,
  excludeSoftDeleted,
} from '../../common/soft-delete/soft-delete.helper';

export interface FormattedBid {
  id: string;
  productId: string;
  buyerId: string;
  amount: number;
  createdAt: string;
  buyer?: {
    id: string;
    name: string;
    phone?: string | null;
    rating?: number;
    avatarUrl?: string | null;
    district?: string | null;
  };
  product?: {
    id: string;
    productName: string;
    category: string;
    status: string;
    minimumPrice: number;
    endTime: string;
    imageUrl?: string | null;
  };
}

@Injectable()
export class BidsService {
  private readonly logger = new Logger(BidsService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly bidsGateway: BidsGateway,
    @Optional() private readonly escrowService?: EscrowService,
    @Optional() private readonly ordersService?: OrdersService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  /**
   * Helper to format raw database bid row
   */
  private formatBid(raw: any): FormattedBid {
    return {
      id: raw.id,
      productId: raw.product_id,
      buyerId: raw.buyer_id,
      amount: Number(raw.amount),
      createdAt: raw.created_at,
      buyer: raw.profiles
        ? {
            id: raw.profiles.id,
            name: raw.profiles.name,
            phone: raw.profiles.phone ?? null,
            rating: Number(raw.profiles.rating ?? 0),
            avatarUrl: raw.profiles.avatar_url ?? null,
            district: raw.profiles.district ?? null,
          }
        : undefined,
      product: raw.products
        ? {
            id: raw.products.id,
            productName: raw.products.product_name,
            category: raw.products.category,
            status: raw.products.status,
            minimumPrice: Number(raw.products.minimum_price),
            endTime: raw.products.end_time,
            imageUrl: raw.products.image_url ?? null,
          }
        : undefined,
    };
  }

  // ─── 1. Place a Bid ──────────────────────────────────────────────────────────

  async placeBid(buyerId: string, dto: CreateBidDto): Promise<FormattedBid> {
    const client = this.supabaseService.getAdminClient();
    const productId = dto.productId ?? dto.product_id;
    const amount = Number(dto.amount);

    if (!productId) {
      throw new BadRequestException('productId is required');
    }
    if (isNaN(amount) || amount <= 0) {
      throw new BadRequestException('A valid positive bid amount is required');
    }

    // 1. Fetch product details
    const { data: product, error: prodError } = await excludeSoftDeleted(
      client.from('products').select('*').eq('id', productId),
    ).single();

    if (prodError || !product) {
      throw new NotFoundException(`Product with ID "${productId}" not found`);
    }

    // 2. Validate tradeType accepts auction
    if (product.trade_type !== 'auction' && product.trade_type !== 'both') {
      throw new BadRequestException(
        `This product has trade type "${product.trade_type}" and does not accept auction bids`,
      );
    }

    // 3. Validate product status
    if (product.status !== 'active') {
      throw new BadRequestException(
        `Auction is closed. Product listing is currently ${product.status}`,
      );
    }

    // 4. Validate time window (startTime <= now <= endTime)
    const now = new Date();
    const startTime = new Date(product.start_time);
    const endTime = new Date(product.end_time);

    if (now < startTime) {
      throw new BadRequestException(
        `Auction has not started yet. Begins at ${product.start_time}`,
      );
    }
    if (now > endTime) {
      throw new BadRequestException(
        `Auction has already ended at ${product.end_time}`,
      );
    }

    // 5. Prevent farmer from bidding on their own product
    if (product.farmer_id === buyerId) {
      throw new ForbiddenException(
        'Farmers cannot place bids on their own products',
      );
    }

    // 6. Validate amount >= minimum_price
    const minPrice = Number(product.minimum_price);
    if (amount < minPrice) {
      throw new BadRequestException(
        `Bid amount (${amount}) must be at least the starting minimum price (${minPrice})`,
      );
    }

    // 7. Validate amount > current highest bid
    const { data: highestBid } = await excludeSoftDeleted(
      client
        .from('bids')
        .select('amount, buyer_id')
        .eq('product_id', productId),
    )
      .order('amount', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (highestBid && amount <= Number(highestBid.amount)) {
      throw new BadRequestException(
        `Bid amount must be strictly greater than current highest bid of ৳${highestBid.amount}`,
      );
    }

    // 8. Reserve buyer's wallet funds for this bid (or increase existing reservation)
    let reservationResult: any = null;
    if (this.escrowService) {
      reservationResult = await this.escrowService.reserveBidAmount({
        buyerId,
        productId,
        amount,
        idempotencyKey: `bid-${productId}-${buyerId}-${amount}`,
      });
    }

    // 9. Persist the bid (upsert on product_id, buyer_id to keep buyer's latest bid)
    const timestamp = new Date().toISOString();
    const bidPayload: Record<string, any> = {
      product_id: productId,
      buyer_id: buyerId,
      amount,
      created_at: timestamp,
      deleted_at: null,
      deleted_by: null,
    };
    if (reservationResult?.reservationId) {
      bidPayload.status = 'active';
      bidPayload.reservation_id = reservationResult.reservationId;
    }

    const { data: savedBid, error: bidError } = await client
      .from('bids')
      .upsert(bidPayload, { onConflict: 'product_id, buyer_id' })
      .select()
      .single();

    if (bidError || !savedBid) {
      // Rollback reservation if bid persistence fails
      if (this.escrowService && reservationResult && !reservationResult.idempotent) {
        try {
          await this.escrowService.releaseBidReservation({
            buyerId,
            productId,
            reason: 'bid_failed',
          });
        } catch (rollbackErr: any) {
          this.logger.error(
            `Failed to rollback bid reservation: ${rollbackErr.message}`,
          );
        }
      }
      this.logger.error('Failed to save bid in Supabase', bidError);
      throw new InternalServerErrorException(
        bidError?.message ?? 'Failed to place bid',
      );
    }

    // 10. Release the outbid buyer's reservation if a different buyer was previously highest
    if (
      this.escrowService &&
      highestBid &&
      highestBid.buyer_id &&
      highestBid.buyer_id !== buyerId
    ) {
      try {
        await this.escrowService.releaseBidReservation({
          buyerId: highestBid.buyer_id,
          productId,
          reason: 'outbid',
          idempotencyKey: `outbid-${productId}-${highestBid.buyer_id}-${amount}`,
        });
      } catch (outbidErr: any) {
        this.logger.warn(
          `Failed to release outbid reservation for ${highestBid.buyer_id}: ${outbidErr.message}`,
        );
      }
    }

    // 11. Real-time broadcast via WebSocket
    this.bidsGateway.emitBidPlaced({
      productId,
      buyerId,
      amount,
      timestamp: savedBid.created_at || timestamp,
    });

    return this.formatBid(savedBid);
  }

  // ─── 2. Get All Bids for a Product (Sorted by Amount DESC) ──────────────────

  async getBidsForProduct(productId: string): Promise<FormattedBid[]> {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client
        .from('bids')
        .select(
          '*, profiles:buyer_id(id, name, phone, rating, avatar_url, district)',
        )
        .eq('product_id', productId),
    ).order('amount', { ascending: false });

    if (error) {
      this.logger.error(`Failed to get bids for product ${productId}`, error);
      throw new InternalServerErrorException(
        'Failed to retrieve bids for this product',
      );
    }

    return (data || []).map((row) => this.formatBid(row));
  }

  // ─── 3. Get Winning Bid (Only after endTime) ────────────────────────────────

  async getWinningBid(productId: string) {
    const client = this.supabaseService.getAdminClient();

    // 1. Fetch product to verify endTime
    const { data: product, error: prodError } = await excludeSoftDeleted(
      client.from('products').select('*').eq('id', productId),
    ).single();

    if (prodError || !product) {
      throw new NotFoundException(`Product with ID "${productId}" not found`);
    }

    const now = new Date();
    const endTime = new Date(product.end_time);

    // Winner can only be resolved after endTime
    if (now < endTime && product.status === 'active') {
      throw new BadRequestException(
        `Auction is still ongoing until ${product.end_time}. Winning bid can only be determined after the auction ends.`,
      );
    }

    // 2. Fetch the top bid
    const { data: topBid, error: bidError } = await excludeSoftDeleted(
      client
        .from('bids')
        .select(
          '*, profiles:buyer_id(id, name, phone, rating, avatar_url, district)',
        )
        .eq('product_id', productId),
    )
      .order('amount', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (bidError) {
      this.logger.error(
        `Error querying winning bid for ${productId}`,
        bidError,
      );
      throw new InternalServerErrorException('Failed to determine winning bid');
    }

    if (!topBid) {
      return {
        hasWinner: false,
        message: 'No bids were placed on this product listing',
        winningBid: null,
      };
    }

    // 3. Emit auction:ended event
    this.bidsGateway.emitAuctionEnded({
      productId,
      winnerId: topBid.buyer_id,
      winningAmount: Number(topBid.amount),
    });

    return {
      hasWinner: true,
      winningBid: this.formatBid(topBid),
    };
  }

  // ─── 4. Get Buyer's Own Bids ────────────────────────────────────────────────

  async getMyBids(buyerId: string): Promise<FormattedBid[]> {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client
        .from('bids')
        .select('*, products:product_id(*)')
        .eq('buyer_id', buyerId),
    ).order('created_at', { ascending: false });

    if (error) {
      this.logger.error(`Failed to get bids for buyer ${buyerId}`, error);
      throw new InternalServerErrorException('Failed to retrieve your bids');
    }

    return (data || []).map((row) => this.formatBid(row));
  }

  // ─── 5. Close Auction → Convert Winner Reservation to Escrow & Create Order ─

  async closeAuction(productId: string, actorId?: string, actorRole?: string) {
    const client = this.supabaseService.getAdminClient();

    const { data: product, error: prodError } = await excludeSoftDeleted(
      client.from('products').select('*').eq('id', productId),
    ).single();

    if (prodError || !product) {
      throw new NotFoundException(`Auction product "${productId}" not found`);
    }

    if (product.trade_type !== 'auction' && product.trade_type !== 'both') {
      throw new BadRequestException(
        `Product "${productId}" is not an auction listing`,
      );
    }

    // Idempotent check if already closed/sold
    if (product.status === 'sold' || product.status === 'closed') {
      return {
        hasWinner: Boolean(product.winner_id),
        alreadyClosed: true,
        status: product.status,
        winnerId: product.winner_id ?? null,
      };
    }

    const now = new Date();
    const endTime = new Date(product.end_time);
    const isOwnerOrAdmin =
      (actorId && product.farmer_id === actorId) ||
      actorRole?.toUpperCase() === 'ADMIN';

    if (now < endTime && !isOwnerOrAdmin) {
      throw new ForbiddenException(
        'Only the farmer or an admin can close an auction before its scheduled end time',
      );
    }

    // Identify highest valid bid
    const { data: topBid, error: bidError } = await excludeSoftDeleted(
      client
        .from('bids')
        .select(
          '*, profiles:buyer_id(id, name, phone, rating, avatar_url, district)',
        )
        .eq('product_id', productId),
    )
      .order('amount', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (bidError) {
      throw new InternalServerErrorException('Failed to query auction bids');
    }

    const closedAt = now.toISOString();

    if (!topBid) {
      await client
        .from('products')
        .update({ status: 'expired', closed_at: closedAt })
        .eq('id', productId);

      return {
        hasWinner: false,
        status: 'expired',
        message: 'Auction closed with no bids',
      };
    }

    const winningAmount = Number(topBid.amount);
    const quantity = Number(product.quantity ?? 1);
    const finalUnitPrice =
      quantity > 0 ? Number((winningAmount / quantity).toFixed(2)) : winningAmount;

    // 1. Create winning order (skipping direct available_balance lock because we convert reservation)
    let order: any = null;
    if (this.ordersService) {
      order = await this.ordersService.create({
        buyerId: topBid.buyer_id,
        farmerId: product.farmer_id,
        supplyId: productId,
        finalPrice: finalUnitPrice,
        quantity,
        totalAmount: winningAmount,
        orderSource: 'auction',
        status: 'confirmed',
        skipEscrowLock: true,
      });
    }

    // 2. Convert winning buyer's reserved_balance -> escrow_locked_balance (no double deduction)
    let escrowConversion: any = null;
    if (this.escrowService && order) {
      escrowConversion = await this.escrowService.convertReservationToEscrow({
        buyerId: topBid.buyer_id,
        farmerId: product.farmer_id,
        productId,
        orderId: order.id,
        amount: winningAmount,
        idempotencyKey: `close-auction-${productId}-${order.id}`,
      });
    }

    // 3. Release all losing bidders' reservations
    let releasedLosingBidders: any[] = [];
    if (this.escrowService) {
      releasedLosingBidders =
        await this.escrowService.releaseAllAuctionReservations(
          productId,
          topBid.buyer_id,
          'lost',
        );
    }

    // 4. Mark product as sold with winner metadata
    await client
      .from('products')
      .update({
        status: 'sold',
        winner_id: topBid.buyer_id,
        winning_bid_id: topBid.id,
        closed_at: closedAt,
      })
      .eq('id', productId);

    this.bidsGateway.emitAuctionEnded({
      productId,
      winnerId: topBid.buyer_id,
      winningAmount,
    });

    if (this.notificationsService) {
      try {
        await this.notificationsService.sendNotification(
          topBid.buyer_id,
          'Auction Won!',
          `Congratulations! You won the auction for "${product.product_name}" at ৳${winningAmount}. Your bid reservation is now locked in escrow.`,
          'order',
          { productId, orderId: order?.id, winningAmount },
        );
      } catch {
        // ignore notification errors
      }
    }

    return {
      hasWinner: true,
      status: 'sold',
      winningBid: this.formatBid(topBid),
      order,
      escrow: escrowConversion,
      releasedLosingBidders,
    };
  }

  // ─── 6. Cancel Auction → Release All Active Reservations ────────────────────

  async cancelAuction(productId: string, userId: string, userRole?: string) {
    const client = this.supabaseService.getAdminClient();

    const { data: product, error: prodError } = await excludeSoftDeleted(
      client.from('products').select('*').eq('id', productId),
    ).single();

    if (prodError || !product) {
      throw new NotFoundException(`Auction product "${productId}" not found`);
    }

    const isOwnerOrAdmin =
      product.farmer_id === userId || userRole?.toUpperCase() === 'ADMIN';
    if (!isOwnerOrAdmin) {
      throw new ForbiddenException(
        'Only the farmer owner or admin can cancel this auction',
      );
    }

    if (product.status === 'sold') {
      throw new BadRequestException('Cannot cancel a sold auction');
    }

    let releasedReservations: any[] = [];
    if (this.escrowService) {
      releasedReservations =
        await this.escrowService.releaseAllAuctionReservations(
          productId,
          undefined,
          'cancelled',
        );
    }

    await client
      .from('products')
      .update({
        status: 'cancelled',
        closed_at: new Date().toISOString(),
      })
      .eq('id', productId);

    return {
      success: true,
      productId,
      status: 'cancelled',
      releasedReservations,
    };
  }

  // ─── 7. Cancel Buyer's Active Bid & Release Reserved Amount ─────────────────

  async cancelBid(productId: string, buyerId: string, userRole?: string) {
    const client = this.supabaseService.getAdminClient();

    const { data: bid, error: bidError } = await excludeSoftDeleted(
      client
        .from('bids')
        .select('*')
        .eq('product_id', productId)
        .eq('buyer_id', buyerId),
    ).maybeSingle();

    if (bidError || !bid) {
      throw new NotFoundException(
        `Active bid not found for buyer on auction "${productId}"`,
      );
    }

    if (bid.status === 'cancelled' || bid.status === 'won') {
      throw new BadRequestException(`Bid is already "${bid.status}"`);
    }

    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    if (this.escrowService && !isAdmin) {
      const policy = await this.escrowService.getPolicy();
      if (!policy.activeBidCancelAllowed) {
        throw new ForbiddenException(
          'Cancelling an active auction bid is disabled by platform policy',
        );
      }
    }

    let releaseResult: any = null;
    if (this.escrowService) {
      releaseResult = await this.escrowService.releaseBidReservation({
        buyerId,
        productId,
        reason: 'cancelled',
        idempotencyKey: `cancel-bid-${productId}-${buyerId}-${bid.id}`,
      });
    }

    await client
      .from('bids')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', bid.id);

    return {
      success: true,
      productId,
      buyerId,
      releasedAmount: releaseResult?.releasedAmount ?? Number(bid.amount),
      status: 'cancelled',
    };
  }

  // ─── 8. Soft-Delete Bid (Owner Buyer or Admin) ──────────────────────────────

  async remove(
    bidId: string,
    userId: string,
    userRole?: string,
  ): Promise<{ success: boolean; message: string }> {
    const client = this.supabaseService.getAdminClient();

    const { data: bid, error: bidError } = await excludeSoftDeleted(
      client.from('bids').select('*').eq('id', bidId),
    ).single();

    if (bidError || !bid) {
      throw new NotFoundException(`Bid with ID "${bidId}" not found`);
    }

    const isOwner = bid.buyer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'You do not have permission to delete this bid',
      );
    }

    if (bid.status === 'won' && !isAdmin) {
      throw new BadRequestException('Cannot delete a winning bid');
    }

    if (bid.status === 'active' && this.escrowService) {
      if (!isAdmin) {
        const policy = await this.escrowService.getPolicy();
        if (!policy.activeBidCancelAllowed) {
          throw new ForbiddenException(
            'Deleting an active auction bid is disabled by platform policy',
          );
        }
      }

      await this.escrowService.releaseBidReservation({
        buyerId: bid.buyer_id,
        productId: bid.product_id,
        reason: 'cancelled',
        idempotencyKey: `soft-delete-bid-${bid.product_id}-${bid.buyer_id}-${bid.id}`,
      });
    }

    const { error: deleteErr } = await excludeSoftDeleted(
      client
        .from('bids')
        .update(
          buildSoftDeletePayload(userId, {
            table: 'bids',
            extra: { status: 'cancelled' },
          }),
        )
        .eq('id', bidId),
    );

    if (deleteErr) {
      this.logger.error(`Failed to soft-delete bid ${bidId}`, deleteErr);
      throw new InternalServerErrorException('Failed to delete bid');
    }

    return {
      success: true,
      message: 'Bid deleted successfully',
    };
  }
}

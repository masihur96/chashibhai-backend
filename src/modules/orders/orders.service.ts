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
import { WalletService } from '../wallet/wallet.service';
import { EscrowService } from '../wallet/escrow.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ProductsService } from '../products/products.service';
import { PrismaService } from '../../prisma/prisma.service';
import { QueryOrderDto } from './dto/query-order.dto';
import { InvoiceDto } from './dto/invoice.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import {
  buildSoftDeletePayload,
  excludeSoftDeleted,
} from '../../common/soft-delete/soft-delete.helper';

export interface CreateOrderInput {
  buyerId: string;
  farmerId: string;
  productId?: string | null;
  supplyId?: string | null;
  demandId?: string | null;
  negotiationId?: string | null;
  finalPrice?: number;
  totalAmount?: number;
  quantity?: number;
  unit?: string;
  status?: string;
  orderSource?: 'auction' | 'negotiation' | 'demand' | 'direct';
  skipEscrowLock?: boolean;
}

export interface FormattedOrder {
  id: string;
  supplyId: string | null;
  demandId: string | null;
  negotiationId?: string | null;
  buyerId: string;
  farmerId: string;
  finalPrice: number;
  quantity: number;
  commission: number;
  totalAmount: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  product?: any;
  demand?: any;
  buyer?: any;
  farmer?: any;
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly walletService: WalletService,
    private readonly notificationsService: NotificationsService,
    private readonly productsService: ProductsService,
    private readonly prisma: PrismaService,
    @Optional() private readonly escrowService?: EscrowService,
  ) {}

  /**
   * Helper to format raw database order row
   */
  private formatOrder(raw: any): FormattedOrder {
    const finalPrice = Number(raw.final_price ?? 0);
    const quantity = Number(raw.quantity ?? 1);
    const totalAmount = finalPrice * quantity;
    const commission = Number(raw.commission ?? 0);

    return {
      id: raw.id,
      supplyId: raw.supply_id ?? null,
      demandId: raw.demand_id ?? null,
      negotiationId: raw.negotiation_id ?? null,
      buyerId: raw.buyer_id,
      farmerId: raw.farmer_id,
      finalPrice,
      quantity,
      commission,
      totalAmount,
      status: raw.status ?? 'confirmed',
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
      product: raw.products
        ? {
            id: raw.products.id,
            productName: raw.products.product_name,
            unit: raw.products.unit,
            grade: raw.products.grade ?? null,
            gradeDescription: raw.products.grade_description ?? null,
            imageUrl: raw.products.image_url ?? null,
          }
        : undefined,
      demand: raw.demand_posts
        ? {
            id: raw.demand_posts.id,
            productName: raw.demand_posts.product_name,
            grade: raw.demand_posts.grade ?? null,
            gradeDescription: raw.demand_posts.grade_description ?? null,
            deliveryLocation: raw.demand_posts.delivery_location,
          }
        : undefined,
      buyer: raw.buyer
        ? {
            id: raw.buyer.id,
            name: raw.buyer.name,
            phone: raw.buyer.phone ?? null,
            district: raw.buyer.district ?? null,
            avatarUrl: raw.buyer.avatar_url ?? null,
          }
        : undefined,
      farmer: raw.farmer
        ? {
            id: raw.farmer.id,
            name: raw.farmer.name,
            phone: raw.farmer.phone ?? null,
            district: raw.farmer.district ?? null,
            avatarUrl: raw.farmer.avatar_url ?? null,
          }
        : undefined,
    };
  }

  private async lockEscrowForOrder(params: {
    orderId: string;
    buyerId: string;
    farmerId: string;
    orderSource: string;
    negotiationId?: string | null;
    demandId?: string | null;
    supplyId?: string | null;
    amount: number;
  }): Promise<void> {
    const usePrismaEscrow =
      this.escrowService &&
      typeof (this.prisma as any)?.$transaction === 'function';

    if (usePrismaEscrow) {
      if (params.orderSource === 'negotiation' && params.negotiationId) {
        await this.escrowService!.lockNegotiationPayment({
          buyerId: params.buyerId,
          farmerId: params.farmerId,
          negotiationId: params.negotiationId,
          orderId: params.orderId,
          amount: params.amount,
        });
      } else if (params.orderSource === 'demand' && params.demandId) {
        await this.escrowService!.lockDemandPayment({
          buyerId: params.buyerId,
          farmerId: params.farmerId,
          demandId: params.demandId,
          orderId: params.orderId,
          amount: params.amount,
        });
      } else {
        await this.escrowService!.lockDirectEscrow({
          buyerId: params.buyerId,
          farmerId: params.farmerId,
          sourceType: 'direct',
          sourceId: params.supplyId ?? null,
          orderId: params.orderId,
          amount: params.amount,
        });
      }
      return;
    }

    await this.walletService.lockEscrow(
      params.buyerId,
      params.amount,
      params.orderId,
    );
  }

  // ─── 1a. Direct Order Creation & Confirmation (Buyer) ──────────────────────

  async createDirectOrder(
    buyerId: string,
    dto: CreateOrderDto,
  ): Promise<FormattedOrder> {
    const productId = dto.productId ?? dto.supplyId;
    if (!productId) {
      throw new BadRequestException('productId or supplyId is required');
    }

    const client = this.supabaseService.getAdminClient();
    const { data: product, error } = await excludeSoftDeleted(
      client.from('products').select('*').eq('id', productId),
    ).single();

    if (error || !product) {
      throw new NotFoundException(`Product with ID "${productId}" not found`);
    }

    if (product.farmer_id === buyerId) {
      throw new ForbiddenException('You cannot order your own product');
    }

    if (product.status !== 'active') {
      throw new BadRequestException(
        `Product is not active (status: ${product.status})`,
      );
    }

    const quantity = Number(dto.quantity ?? 1);
    const finalPrice = Number(dto.finalPrice ?? product.minimum_price);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new BadRequestException('Quantity must be a positive number');
    }
    if (!Number.isFinite(finalPrice) || finalPrice <= 0) {
      throw new BadRequestException('Price must be a positive number');
    }

    const totalAmount = Number((finalPrice * quantity).toFixed(2));

    await this.productsService.deductQuantity(productId, quantity);

    try {
      return await this.create({
        buyerId,
        farmerId: product.farmer_id,
        supplyId: productId,
        finalPrice,
        quantity,
        totalAmount,
        orderSource: 'direct',
        status: 'confirmed',
      });
    } catch (err) {
      try {
        await this.productsService.restoreQuantity(productId, quantity);
      } catch {
        // best-effort quantity restore
      }
      throw err;
    }
  }

  // ─── 1b. Confirm Pending Order + Lock Escrow (Buyer Only) ──────────────────

  async confirmOrder(
    orderId: string,
    buyerId: string,
    userRole?: string,
  ): Promise<FormattedOrder> {
    const client = this.supabaseService.getAdminClient();

    const { data: order, error: findError } = await excludeSoftDeleted(
      client.from('orders').select('*').eq('id', orderId),
    ).single();

    if (findError || !order) {
      throw new NotFoundException(`Order with ID "${orderId}" not found`);
    }

    const isBuyer = order.buyer_id === buyerId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    if (!isBuyer && !isAdmin) {
      throw new ForbiddenException(
        'Only the buyer can confirm this order',
      );
    }

    if (order.status !== 'pending') {
      throw new BadRequestException({
        code:
          order.status === 'confirmed'
            ? 'ORDER_ALREADY_CONFIRMED'
            : 'INVALID_ORDER_STATE_TRANSITION',
        message:
          order.status === 'confirmed'
            ? `Order "${orderId}" is already confirmed with escrow locked.`
            : `Cannot confirm order with status "${order.status}". Orders start directly in "confirmed" status.`,
      });
    }

    const subtotal = Number(
      (Number(order.final_price ?? 0) * Number(order.quantity ?? 1)).toFixed(2),
    );

    // Lock escrow if not already locked
    const { data: existingLock } = await excludeSoftDeleted(
      client.from('escrow_locks').select('id, status').eq('order_id', orderId),
    ).maybeSingle();

    if (!existingLock) {
      await this.lockEscrowForOrder({
        orderId,
        buyerId: order.buyer_id,
        farmerId: order.farmer_id,
        orderSource: order.order_source ?? 'direct',
        negotiationId: order.negotiation_id ?? null,
        demandId: order.demand_id ?? null,
        supplyId: order.supply_id ?? null,
        amount: subtotal,
      });
    }

    const { data: updated, error: updateError } = await client
      .from('orders')
      .update({
        status: 'confirmed',
        escrow_status: 'locked',
        updated_at: new Date().toISOString(),
      })
      .eq('id', orderId)
      .select()
      .single();

    if (updateError || !updated) {
      this.logger.error(`Failed to confirm order ${orderId}`, updateError);
      throw new InternalServerErrorException('Failed to confirm order');
    }

    await this.notificationsService.sendNotification(
      order.farmer_id,
      'Order Confirmed & Escrow Locked!',
      `Buyer confirmed order #${orderId}. ৳${subtotal} is securely held in escrow.`,
      { orderId, status: 'confirmed' },
    );

    return this.formatOrder(updated);
  }

  // ─── 1. Create Order (Internal via NegotiationsService or DemandsService) ────

  async create(input: CreateOrderInput): Promise<FormattedOrder> {
    const client = this.supabaseService.getAdminClient();

    const quantity = Number(input.quantity ?? 1);
    const finalPrice = Number(
      input.finalPrice ??
        (input.totalAmount !== undefined ? input.totalAmount / quantity : 0),
    );
    const subtotal =
      input.totalAmount !== undefined
        ? Number(input.totalAmount)
        : finalPrice * quantity;

    const commissionRate = Number(process.env.COMMISSION_RATE || 0.02); // default 2%
    const commission = Number((subtotal * commissionRate).toFixed(2));

    const supplyId = input.supplyId ?? input.productId ?? null;
    const demandId = input.demandId ?? null;
    const orderSource =
      input.orderSource ??
      (input.negotiationId
        ? 'negotiation'
        : demandId
          ? 'demand'
          : 'direct');

    const resolvedStatus = input.status ?? 'confirmed';
    if (resolvedStatus === 'pending') {
      throw new BadRequestException({
        code: 'INVALID_ORDER_STATE',
        message:
          'Pending order state is disabled; orders must be created in "confirmed" status.',
      });
    }

    const payload = {
      supply_id: supplyId,
      demand_id: demandId,
      ...(input.negotiationId ? { negotiation_id: input.negotiationId } : {}),
      buyer_id: input.buyerId,
      farmer_id: input.farmerId,
      final_price: finalPrice,
      quantity,
      commission,
      order_source: orderSource,
      escrow_status: 'locked',
      status: resolvedStatus,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await client
      .from('orders')
      .insert(payload)
      .select()
      .single();

    if (error || !data) {
      this.logger.error('Failed to insert order into Supabase', error);
      throw new InternalServerErrorException(
        error?.message ?? 'Failed to create order',
      );
    }

    const createdOrder = data;

    // Lock escrow from buyer's wallet BEFORE confirming order; roll back order if lock fails
    if (!input.skipEscrowLock) {
      try {
        await this.lockEscrowForOrder({
          orderId: createdOrder.id,
          buyerId: input.buyerId,
          farmerId: input.farmerId,
          orderSource,
          negotiationId: input.negotiationId ?? null,
          demandId,
          supplyId,
          amount: subtotal,
        });
      } catch (err: any) {
        this.logger.error(
          `Escrow lock failed for order ${createdOrder.id}: ${err.message}`,
        );
        await excludeSoftDeleted(
          client
            .from('orders')
            .update(
              buildSoftDeletePayload(input.buyerId, { table: 'orders' }),
            )
            .eq('id', createdOrder.id),
        );
        throw err;
      }
    }

    // Send notifications to buyer & farmer
    await this.notificationsService.sendNotification(
      input.buyerId,
      'Order Created (Escrow Locked)',
      `Your order #${createdOrder.id} has been created. ৳${subtotal} is securely held in escrow.`,
      { orderId: createdOrder.id },
    );

    await this.notificationsService.sendNotification(
      input.farmerId,
      'New Order Received',
      `You received a new order #${createdOrder.id}. Please dispatch the goods once ready.`,
      { orderId: createdOrder.id },
    );

    return this.formatOrder(createdOrder);
  }

  // ─── 2. List Own Orders ──────────────────────────────────────────────────────

  async findMyOrders(userId: string, query?: QueryOrderDto) {
    const client = this.supabaseService.getAdminClient();

    let dbQuery = excludeSoftDeleted(
      client
        .from('orders')
        .select(
          '*, products:supply_id(*), demand_posts:demand_id(*), buyer:buyer_id(id, name, phone, avatar_url, district), farmer:farmer_id(id, name, phone, avatar_url, district)',
          { count: 'exact' },
        )
        .or(`buyer_id.eq.${userId},farmer_id.eq.${userId}`),
    );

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
      this.logger.error(`Failed to list orders for user ${userId}`, error);
      throw new InternalServerErrorException('Failed to retrieve your orders');
    }

    const total = count ?? (data?.length || 0);
    const totalPages = Math.ceil(total / limit);

    return {
      data: (data || []).map((row) => this.formatOrder(row)),
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  // ─── 3. Order Details ────────────────────────────────────────────────────────

  async findOne(
    orderId: string,
    userId: string,
    userRole?: string,
  ): Promise<FormattedOrder> {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client
        .from('orders')
        .select(
          '*, products:supply_id(*), demand_posts:demand_id(*), buyer:buyer_id(id, name, phone, avatar_url, district), farmer:farmer_id(id, name, phone, avatar_url, district)',
        )
        .eq('id', orderId),
    ).single();

    if (error || !data) {
      throw new NotFoundException(`Order with ID "${orderId}" not found`);
    }

    const isParticipant =
      data.buyer_id === userId ||
      data.farmer_id === userId ||
      userRole?.toUpperCase() === 'ADMIN';

    if (!isParticipant) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this order',
      );
    }

    return this.formatOrder(data);
  }

  // ─── 4. Mark as Dispatched (Farmer Only) ─────────────────────────────────────

  async dispatch(
    orderId: string,
    farmerId: string,
    userRole?: string,
  ): Promise<FormattedOrder> {
    const client = this.supabaseService.getAdminClient();

    const { data: order, error: findError } = await excludeSoftDeleted(
      client.from('orders').select('*').eq('id', orderId),
    ).single();

    if (findError || !order) {
      throw new NotFoundException(`Order with ID "${orderId}" not found`);
    }

    const isFarmer = order.farmer_id === farmerId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isFarmer && !isAdmin) {
      throw new ForbiddenException(
        'Only the farmer can mark this order as dispatched',
      );
    }

    if (order.status !== 'confirmed') {
      throw new BadRequestException({
        code: 'INVALID_ORDER_STATE_TRANSITION',
        message: `Cannot dispatch order with status "${order.status}". Order must be "confirmed".`,
      });
    }

    const { data: updated, error: updateError } = await client
      .from('orders')
      .update({
        status: 'dispatched',
        updated_at: new Date().toISOString(),
      })
      .eq('id', orderId)
      .eq('status', 'confirmed')
      .select()
      .single();

    if (updateError || !updated) {
      this.logger.error(`Failed to dispatch order ${orderId}`, updateError);
      throw new InternalServerErrorException('Failed to update order status');
    }

    // Send push notification to buyer
    await this.notificationsService.sendNotification(
      order.buyer_id,
      'Order Dispatched!',
      `Farmer has dispatched your order #${orderId}. Please confirm once delivered.`,
      { orderId, status: 'dispatched' },
    );

    return this.formatOrder(updated);
  }

  // ─── 5. Confirm Delivery + Release Escrow (Buyer Only) ───────────────────────

  async deliver(
    orderId: string,
    buyerId: string,
    userRole?: string,
  ): Promise<FormattedOrder> {
    const client = this.supabaseService.getAdminClient();

    const { data: order, error: findError } = await excludeSoftDeleted(
      client.from('orders').select('*').eq('id', orderId),
    ).single();

    if (findError || !order) {
      throw new NotFoundException(`Order with ID "${orderId}" not found`);
    }

    const isBuyer = order.buyer_id === buyerId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isBuyer && !isAdmin) {
      throw new ForbiddenException(
        'Only the buyer can confirm delivery of this order',
      );
    }

    if (order.status !== 'dispatched') {
      throw new BadRequestException({
        code: 'INVALID_ORDER_STATE_TRANSITION',
        message: `Order status is "${order.status}". Only "dispatched" orders can be confirmed as delivered.`,
      });
    }

    const usePrismaEscrow =
      this.escrowService &&
      typeof (this.prisma as any)?.$transaction === 'function';

    if (usePrismaEscrow) {
      await this.escrowService!.releaseEscrow({
        orderId,
        releasedBy: buyerId,
      });

      const { data: refreshed } = await client
        .from('orders')
        .select('*')
        .eq('id', orderId)
        .single();

      return this.formatOrder(refreshed ?? { ...order, status: 'completed' });
    }

    // 1. Update order status to 'delivered'
    const { data: updated, error: updateError } = await client
      .from('orders')
      .update({
        status: 'delivered',
        updated_at: new Date().toISOString(),
      })
      .eq('id', orderId)
      .eq('status', 'dispatched')
      .select()
      .single();

    if (updateError || !updated) {
      this.logger.error(`Failed to deliver order ${orderId}`, updateError);
      throw new InternalServerErrorException('Failed to confirm delivery');
    }

    // 2. Call WalletService.releaseEscrow(orderId): farmer wallet credited; commission deducted
    await this.walletService.releaseEscrow(orderId);

    // 3. Send notification to farmer
    await this.notificationsService.sendNotification(
      order.farmer_id,
      'Delivery Confirmed & Funds Released!',
      `Buyer confirmed delivery for order #${orderId}. Escrow has been released to your wallet.`,
      { orderId, status: 'delivered' },
    );

    return this.formatOrder(updated);
  }

  // ─── 6. Cancel / Reject Order (Participant) ──────────────────────────────────

  async reject(
    orderId: string,
    userId: string,
    userRole?: string,
  ): Promise<FormattedOrder> {
    return this.cancel(orderId, userId, userRole, 'reject');
  }

  async cancel(
    orderId: string,
    userId: string,
    userRole?: string,
    action: 'cancel' | 'reject' = 'cancel',
  ): Promise<FormattedOrder> {
    const client = this.supabaseService.getAdminClient();

    const { data: order, error: findError } = await excludeSoftDeleted(
      client.from('orders').select('*').eq('id', orderId),
    ).single();

    if (findError || !order) {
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

    if (order.status === 'delivered' || order.status === 'completed') {
      throw new BadRequestException({
        code: 'INVALID_ORDER_STATE_TRANSITION',
        message: `Cannot ${action} an already ${order.status} order`,
      });
    }
    if (order.status === 'disputed') {
      throw new BadRequestException({
        code: 'ORDER_DISPUTED',
        message: `Cannot ${action} an order with an active dispute`,
      });
    }
    if (order.status === 'cancelled' || order.status === 'rejected') {
      throw new BadRequestException({
        code: 'ORDER_ALREADY_CANCELLED',
        message: `Order is already ${order.status}`,
      });
    }
    if (order.status !== 'confirmed' && order.status !== 'dispatched') {
      throw new BadRequestException({
        code: 'INVALID_ORDER_STATE_TRANSITION',
        message: `Cannot ${action} order with status "${order.status}". Only "confirmed" or "dispatched" orders can be ${action === 'reject' ? 'rejected' : 'cancelled'}.`,
      });
    }

    const usePrismaEscrow =
      this.escrowService &&
      typeof (this.prisma as any)?.$transaction === 'function';

    let updated: any = null;
    if (usePrismaEscrow) {
      await this.escrowService!.refundEscrow({
        orderId,
        cancelledBy: userId,
        applyPenalty: true,
      });
      const { data: refreshed } = await client
        .from('orders')
        .select('*')
        .eq('id', orderId)
        .single();
      updated = refreshed ?? { ...order, status: 'cancelled' };
    } else {
      // 1. Update status to 'cancelled'
      const { data: upd, error: updateError } = await client
        .from('orders')
        .update({
          status: 'cancelled',
          updated_at: new Date().toISOString(),
        })
        .eq('id', orderId)
        .eq('status', order.status)
        .select()
        .single();

      if (updateError || !upd) {
        this.logger.error(`Failed to cancel order ${orderId}`, updateError);
        throw new InternalServerErrorException('Failed to cancel order');
      }
      updated = upd;

      // 2. Refund escrow to buyer via WalletService
      await this.walletService.refundEscrow(orderId);
    }

    // 3. Restore deducted product quantity (and reactivate 'sold' product if quantity > 0)
    if (order.supply_id && Number(order.quantity) > 0) {
      await this.productsService.restoreQuantity(
        order.supply_id,
        Number(order.quantity),
      );
    }

    // 4. Keep linked negotiation consistent so quantity cannot be double-restored
    if (order.negotiation_id) {
      await client
        .from('negotiations')
        .update({ status: 'rejected' })
        .eq('id', order.negotiation_id)
        .eq('status', 'accepted');
    }

    // 5. Notify the other party
    const otherPartyId =
      order.buyer_id === userId ? order.farmer_id : order.buyer_id;

    await this.notificationsService.sendNotification(
      otherPartyId,
      'Order Cancelled',
      `Order #${orderId} was cancelled. Escrow has been refunded to the buyer.`,
      { orderId, status: 'cancelled' },
    );

    return this.formatOrder(updated);
  }

  // ─── 6b. Open Dispute (Participant) ─────────────────────────────────────────

  async openDispute(
    orderId: string,
    userId: string,
    reason: string,
    evidenceUrls?: string[],
  ) {
    if (!this.escrowService) {
      throw new InternalServerErrorException('EscrowService is unavailable');
    }
    return this.escrowService.openDispute({
      orderId,
      userId,
      reason,
      evidenceUrls,
    });
  }

  // ─── 7. Generate Invoice Data (Participant Only) ─────────────────────────────

  async generateInvoice(
    orderId: string,
    userId: string,
    userRole?: string,
  ): Promise<InvoiceDto> {
    const client = this.supabaseService.getAdminClient();

    const { data: order, error } = await excludeSoftDeleted(
      client
        .from('orders')
        .select(
          '*, products:supply_id(*), demand_posts:demand_id(*), buyer:buyer_id(*), farmer:farmer_id(*)',
        )
        .eq('id', orderId),
    ).single();

    if (error || !order) {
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

    const productName =
      order.products?.product_name ||
      order.demand_posts?.product_name ||
      'Agricultural Produce';
    const quantity = Number(order.quantity ?? 1);
    const unitPrice = Number(order.final_price ?? 0);
    const subtotal = unitPrice * quantity;
    const commission = Number(order.commission ?? 0);

    return {
      invoiceNumber: `INV-${order.id.slice(0, 8).toUpperCase()}`,
      orderId: order.id,
      date: order.created_at,
      status: order.status,
      buyer: {
        id: order.buyer?.id ?? order.buyer_id,
        name: order.buyer?.name ?? 'Buyer',
        phone: order.buyer?.phone ?? null,
        district: order.buyer?.district ?? null,
        avatarUrl: order.buyer?.avatar_url ?? null,
      },
      farmer: {
        id: order.farmer?.id ?? order.farmer_id,
        name: order.farmer?.name ?? 'Farmer',
        phone: order.farmer?.phone ?? null,
        district: order.farmer?.district ?? null,
        avatarUrl: order.farmer?.avatar_url ?? null,
      },
      items: [
        {
          description: productName,
          quantity,
          unitPrice,
          total: subtotal,
        },
      ],
      subtotal,
      commission,
      totalAmount: subtotal,
      paymentStatus: order.status === 'delivered' ? 'settled' : 'escrow_held',
    };
  }

  // ─── 8. Soft-Delete Order (Participant or Admin) ────────────────────────────

  async remove(
    orderId: string,
    userId: string,
    userRole?: string,
  ): Promise<{ success: boolean; message: string }> {
    const client = this.supabaseService.getAdminClient();

    const { data: order, error: findError } = await excludeSoftDeleted(
      client.from('orders').select('*').eq('id', orderId),
    ).single();

    if (findError || !order) {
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

    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    const deletableStatuses = new Set([
      'cancelled',
      'rejected',
      'delivered',
      'completed',
    ]);

    if (!isAdmin && !deletableStatuses.has(String(order.status ?? ''))) {
      throw new BadRequestException(
        `Cannot delete an active order with status "${order.status}". Cancel or complete the order first.`,
      );
    }

    if (
      order.escrow_status === 'locked' &&
      !deletableStatuses.has(String(order.status ?? ''))
    ) {
      throw new BadRequestException(
        'Cannot delete an order while escrow funds are still locked. Release or refund escrow first.',
      );
    }

    const { error: deleteErr } = await excludeSoftDeleted(
      client
        .from('orders')
        .update(buildSoftDeletePayload(userId, { table: 'orders' }))
        .eq('id', orderId),
    );

    if (deleteErr) {
      this.logger.error(`Failed to soft-delete order ${orderId}`, deleteErr);
      throw new InternalServerErrorException('Failed to delete order');
    }

    return {
      success: true,
      message: 'Order deleted successfully',
    };
  }
}

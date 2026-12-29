import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { OrdersService } from '../orders/orders.service';
import { ProductsService } from '../products/products.service';
import { NegotiationsGateway } from './negotiations.gateway';
import { CreateNegotiationDto } from './dto/create-negotiation.dto';
import { CreateOfferDto } from './dto/create-offer.dto';
import {
  buildSoftDeletePayload,
  excludeSoftDeleted,
  filterActiveRows,
} from '../../common/soft-delete/soft-delete.helper';

export interface FormattedOfferSender {
  id: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface FormattedNegotiation {
  id: string;
  productId: string | null;
  demandId: string | null;
  buyerId: string;
  farmerId: string;
  quantity: number | null;
  status: string;
  createdAt: string;
  latestOffer?: {
    id: string;
    amount: number;
    quantity?: number | null;
    senderId: string;
    senderName: string | null;
    senderAvatar: string | null;
    sender?: FormattedOfferSender;
    note?: string | null;
    createdAt: string;
  } | null;
  offers?: Array<{
    id: string;
    negotiationId: string;
    senderId: string;
    senderName: string | null;
    senderAvatar: string | null;
    sender?: FormattedOfferSender;
    amount: number;
    quantity?: number | null;
    note?: string | null;
    createdAt: string;
  }>;
  product?: any;
  buyer?: any;
  farmer?: any;
}

@Injectable()
export class NegotiationsService {
  private readonly logger = new Logger(NegotiationsService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly ordersService: OrdersService,
    private readonly productsService: ProductsService,
    private readonly negotiationsGateway: NegotiationsGateway,
  ) {}

  private resolveOfferSender(
    offer: any,
    raw?: any,
  ): FormattedOfferSender | null {
    if (offer?.sender) {
      return {
        id: offer.sender.id ?? offer.sender_id,
        name: offer.sender.name ?? null,
        avatarUrl: offer.sender.avatar_url ?? null,
      };
    }
    if (raw?.buyer && offer?.sender_id === raw.buyer_id) {
      return {
        id: raw.buyer.id ?? raw.buyer_id,
        name: raw.buyer.name ?? null,
        avatarUrl: raw.buyer.avatar_url ?? null,
      };
    }
    if (raw?.farmer && offer?.sender_id === raw.farmer_id) {
      return {
        id: raw.farmer.id ?? raw.farmer_id,
        name: raw.farmer.name ?? null,
        avatarUrl: raw.farmer.avatar_url ?? null,
      };
    }
    return null;
  }

  /**
   * Helper to format a negotiation record
   */
  private formatNegotiation(raw: any): FormattedNegotiation {
    const rawOffers = Array.isArray(raw.negotiation_offers)
      ? [...filterActiveRows(raw.negotiation_offers)].sort(
          (a, b) =>
            new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
        )
      : [];

    const latest =
      rawOffers.length > 0 ? rawOffers[rawOffers.length - 1] : null;
    const latestSender = latest ? this.resolveOfferSender(latest, raw) : null;

    const negotiationQty =
      raw.quantity !== undefined && raw.quantity !== null
        ? Number(raw.quantity)
        : null;
    const latestOfferQty =
      latest?.quantity !== undefined && latest?.quantity !== null
        ? Number(latest.quantity)
        : negotiationQty;

    return {
      id: raw.id,
      productId: raw.product_id ?? null,
      demandId: raw.demand_id ?? null,
      buyerId: raw.buyer_id,
      farmerId: raw.farmer_id,
      quantity: negotiationQty,
      status: raw.status ?? 'pending',
      createdAt: raw.created_at,
      latestOffer: latest
        ? {
            id: latest.id,
            amount: Number(latest.amount),
            quantity: latestOfferQty,
            senderId: latest.sender_id,
            senderName: latestSender?.name ?? null,
            senderAvatar: latestSender?.avatarUrl ?? null,
            sender: latestSender ?? undefined,
            note: latest.note ?? null,
            createdAt: latest.created_at,
          }
        : null,
      offers: rawOffers.map((o) => {
        const sender = this.resolveOfferSender(o, raw);
        return {
          id: o.id,
          negotiationId: o.negotiation_id,
          senderId: o.sender_id,
          senderName: sender?.name ?? null,
          senderAvatar: sender?.avatarUrl ?? null,
          sender: sender ?? undefined,
          amount: Number(o.amount),
          quantity:
            o.quantity !== undefined && o.quantity !== null
              ? Number(o.quantity)
              : null,
          note: o.note ?? null,
          createdAt: o.created_at,
        };
      }),
      product: raw.products
        ? {
            id: raw.products.id,
            productName: raw.products.product_name,
            category: raw.products.category,
            quantity:
              raw.products.quantity !== undefined &&
              raw.products.quantity !== null
                ? Number(raw.products.quantity)
                : undefined,
            unit: raw.products.unit ?? 'KG',
            minimumPrice: Number(raw.products.minimum_price),
            tradeType: raw.products.trade_type,
            imageUrl: raw.products.image_url ?? null,
            status: raw.products.status,
          }
        : undefined,
      buyer: raw.buyer
        ? {
            id: raw.buyer.id,
            name: raw.buyer.name,
            phone: raw.buyer.phone ?? null,
            avatarUrl: raw.buyer.avatar_url ?? null,
          }
        : undefined,
      farmer: raw.farmer
        ? {
            id: raw.farmer.id,
            name: raw.farmer.name,
            phone: raw.farmer.phone ?? null,
            avatarUrl: raw.farmer.avatar_url ?? null,
          }
        : undefined,
    };
  }

  // ─── 1. Initiate Negotiation ─────────────────────────────────────────────────

  async initiate(
    userId: string,
    userRole: string,
    dto: CreateNegotiationDto,
  ): Promise<FormattedNegotiation> {
    const client = this.supabaseService.getAdminClient();
    const productId = dto.productId ?? dto.product_id;
    const demandId = dto.demandId ?? dto.demand_id;
    const requestedQuantity =
      dto.quantity !== undefined && dto.quantity !== null
        ? Number(dto.quantity)
        : null;

    if (!productId && !demandId) {
      throw new BadRequestException(
        'Either productId (for buyer) or demandId (for farmer) must be provided',
      );
    }
    if (productId && demandId) {
      throw new BadRequestException(
        'Provide either productId or demandId, not both',
      );
    }

    let buyerId: string;
    let farmerId: string;

    if (productId) {
      // Buyer on product
      const { data: product, error: prodError } = await excludeSoftDeleted(
        client.from('products').select('*').eq('id', productId),
      ).single();

      if (prodError || !product) {
        throw new NotFoundException(`Product with ID "${productId}" not found`);
      }

      if (
        product.trade_type !== 'negotiation' &&
        product.trade_type !== 'both'
      ) {
        throw new BadRequestException(
          `Product trade type is "${product.trade_type}". It does not accept price negotiations.`,
        );
      }

      if (product.status !== 'active') {
        throw new BadRequestException(
          `Cannot negotiate on inactive product (status: ${product.status})`,
        );
      }

      if (product.farmer_id === userId) {
        throw new ForbiddenException(
          'Farmers cannot initiate negotiations on their own products',
        );
      }

      const availableQty =
        product.quantity !== undefined && product.quantity !== null
          ? Number(product.quantity)
          : null;
      if (availableQty !== null && availableQty <= 0) {
        throw new BadRequestException('Product is out of stock');
      }
      if (
        requestedQuantity !== null &&
        availableQty !== null &&
        requestedQuantity > availableQty
      ) {
        const unit = product.unit ?? 'KG';
        throw new BadRequestException(
          `Requested quantity (${requestedQuantity} ${unit}) exceeds available product quantity (${availableQty} ${unit})`,
        );
      }

      buyerId = userId;
      farmerId = product.farmer_id;
    } else {
      // Farmer on demand post
      const { data: demand } = await excludeSoftDeleted(
        client.from('demand_posts').select('*').eq('id', demandId!),
      ).maybeSingle();

      if (demand) {
        if (demand.buyer_id === userId) {
          throw new ForbiddenException(
            'Buyers cannot negotiate on their own demand posts',
          );
        }
        buyerId = demand.buyer_id;
        farmerId = userId;
      } else {
        const explicitBuyerId = dto.buyerId ?? dto.buyer_id;
        if (!explicitBuyerId) {
          throw new NotFoundException(
            `Demand post "${demandId}" not found, and no explicit buyerId was provided`,
          );
        }
        buyerId = explicitBuyerId;
        farmerId = userId;
      }
    }

    // Check for existing open active negotiation
    const { data: existing } = await excludeSoftDeleted(
      client
        .from('negotiations')
        .select(
          '*, products(*), negotiation_offers(*, sender:sender_id(id, name, avatar_url)), buyer:buyer_id(id, name, phone, avatar_url), farmer:farmer_id(id, name, phone, avatar_url)',
        )
        .eq('buyer_id', buyerId)
        .eq('farmer_id', farmerId)
        .in('status', ['pending', 'countered']),
    )
      .match(productId ? { product_id: productId } : { demand_id: demandId })
      .maybeSingle();

    if (existing) {
      return this.formatNegotiation(existing);
    }

    // Create negotiation
    const { data: negotiation, error: negError } = await client
      .from('negotiations')
      .insert({
        product_id: productId ?? null,
        demand_id: demandId ?? null,
        buyer_id: buyerId,
        farmer_id: farmerId,
        status: 'pending',
        ...(requestedQuantity !== null ? { quantity: requestedQuantity } : {}),
      })
      .select()
      .single();

    if (negError || !negotiation) {
      this.logger.error('Failed to create negotiation in Supabase', negError);
      throw new InternalServerErrorException(
        negError?.message ?? 'Failed to initiate negotiation',
      );
    }

    // Create initial offer if amount is provided
    const initialAmount = dto.amount ?? dto.initialAmount ?? dto.initial_amount;
    let initialOfferData: any[] | null = null;

    if (initialAmount && initialAmount > 0) {
      const { data: offer, error: offerError } = await client
        .from('negotiation_offers')
        .insert({
          negotiation_id: negotiation.id,
          sender_id: userId,
          amount: initialAmount,
          note: dto.note ?? null,
          ...(requestedQuantity !== null
            ? { quantity: requestedQuantity }
            : {}),
        })
        .select('*, sender:sender_id(id, name, avatar_url)')
        .single();

      if (!offerError && offer) {
        initialOfferData = [offer];

        const recipientId = userId === buyerId ? farmerId : buyerId;
        this.negotiationsGateway.emitOfferReceived({
          negotiationId: negotiation.id,
          offerId: offer.id,
          senderId: userId,
          recipientId,
          amount: Number(offer.amount),
          ...(requestedQuantity !== null
            ? { quantity: requestedQuantity }
            : {}),
          note: offer.note,
          timestamp: offer.created_at,
        });
      }
    }

    return this.formatNegotiation({
      ...negotiation,
      negotiation_offers: initialOfferData || [],
    });
  }

  // ─── 2. List Own Negotiations (Buyer or Farmer) ──────────────────────────────

  async findMyNegotiations(userId: string): Promise<FormattedNegotiation[]> {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client
        .from('negotiations')
        .select(
          '*, products(*), negotiation_offers(*, sender:sender_id(id, name, avatar_url)), buyer:buyer_id(id, name, phone, avatar_url), farmer:farmer_id(id, name, phone, avatar_url)',
        )
        .or(`buyer_id.eq.${userId},farmer_id.eq.${userId}`),
    ).order('created_at', { ascending: false });

    if (error) {
      this.logger.error(`Failed to list negotiations for ${userId}`, error);
      throw new InternalServerErrorException(
        'Failed to retrieve your negotiations',
      );
    }

    return (data || []).map((row) => this.formatNegotiation(row));
  }

  // ─── 2b. List Negotiations by Product ID ────────────────────────────────────

  async findByProduct(
    productId: string,
    userId: string,
    userRole?: string,
  ): Promise<FormattedNegotiation[]> {
    const client = this.supabaseService.getAdminClient();

    const { data: product, error: prodError } = await excludeSoftDeleted(
      client.from('products').select('id, farmer_id').eq('id', productId),
    ).single();

    if (prodError || !product) {
      throw new NotFoundException(`Product with ID "${productId}" not found`);
    }

    const isOwnerOrAdmin =
      product.farmer_id === userId || userRole?.toUpperCase() === 'ADMIN';

    let query = excludeSoftDeleted(
      client
        .from('negotiations')
        .select(
          '*, products(*), negotiation_offers(*, sender:sender_id(id, name, avatar_url)), buyer:buyer_id(id, name, phone, avatar_url), farmer:farmer_id(id, name, phone, avatar_url)',
        )
        .eq('product_id', productId),
    );

    if (!isOwnerOrAdmin) {
      query = query.eq('buyer_id', userId);
    }

    const { data, error } = await query.order('created_at', {
      ascending: false,
    });

    if (error) {
      this.logger.error(
        `Failed to list negotiations for product ${productId}`,
        error,
      );
      throw new InternalServerErrorException(
        'Failed to retrieve negotiations for this product',
      );
    }

    return (data || []).map((row) => this.formatNegotiation(row));
  }

  // ─── 3. Get Negotiation Details + Offers (Participant Only) ──────────────────

  async findOne(
    negotiationId: string,
    userId: string,
    userRole?: string,
  ): Promise<FormattedNegotiation> {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client
        .from('negotiations')
        .select(
          '*, products(*), negotiation_offers(*, sender:sender_id(id, name, avatar_url)), buyer:buyer_id(id, name, phone, avatar_url, rating), farmer:farmer_id(id, name, phone, avatar_url, rating)',
        )
        .eq('id', negotiationId),
    ).single();

    if (error || !data) {
      throw new NotFoundException(
        `Negotiation with ID "${negotiationId}" not found`,
      );
    }

    const isParticipant =
      data.buyer_id === userId ||
      data.farmer_id === userId ||
      userRole?.toUpperCase() === 'ADMIN';

    if (!isParticipant) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this negotiation',
      );
    }

    return this.formatNegotiation(data);
  }

  // ─── 4. Submit Counter-Offer (Participant Only) ──────────────────────────────

  async createOffer(
    negotiationId: string,
    senderId: string,
    dto: CreateOfferDto,
    userRole?: string,
  ) {
    const client = this.supabaseService.getAdminClient();

    const { data: negotiation, error: negError } = await excludeSoftDeleted(
      client.from('negotiations').select('*').eq('id', negotiationId),
    ).single();

    if (negError || !negotiation) {
      throw new NotFoundException(
        `Negotiation with ID "${negotiationId}" not found`,
      );
    }

    const isParticipant =
      negotiation.buyer_id === senderId ||
      negotiation.farmer_id === senderId ||
      userRole?.toUpperCase() === 'ADMIN';

    if (!isParticipant) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this negotiation',
      );
    }

    if (
      negotiation.status === 'accepted' ||
      negotiation.status === 'rejected'
    ) {
      throw new BadRequestException(
        `Cannot submit an offer on a ${negotiation.status} negotiation`,
      );
    }

    const recipientId =
      negotiation.buyer_id === senderId
        ? negotiation.farmer_id
        : negotiation.buyer_id;

    const offerQuantity =
      dto.quantity !== undefined && dto.quantity !== null
        ? Number(dto.quantity)
        : negotiation.quantity !== undefined && negotiation.quantity !== null
          ? Number(negotiation.quantity)
          : null;

    if (
      negotiation.product_id &&
      dto.quantity !== undefined &&
      dto.quantity !== null &&
      offerQuantity !== null
    ) {
      const { data: product, error: prodError } = await excludeSoftDeleted(
        client
          .from('products')
          .select('id, quantity, status, unit')
          .eq('id', negotiation.product_id),
      ).single();

      if (prodError || !product) {
        throw new NotFoundException(
          `Product with ID "${negotiation.product_id}" not found`,
        );
      }

      if (product.status !== 'active') {
        throw new BadRequestException(
          `Cannot submit an offer on inactive product (status: ${product.status})`,
        );
      }

      const availableQty = Number(product.quantity ?? 0);
      if (offerQuantity > availableQty) {
        const unit = product.unit ?? 'KG';
        throw new BadRequestException(
          `Requested quantity (${offerQuantity} ${unit}) exceeds available product quantity (${availableQty} ${unit})`,
        );
      }
    }

    // 1. Create offer
    const { data: offer, error: offerError } = await client
      .from('negotiation_offers')
      .insert({
        negotiation_id: negotiationId,
        sender_id: senderId,
        amount: dto.amount,
        note: dto.note ?? null,
        ...(offerQuantity !== null ? { quantity: offerQuantity } : {}),
      })
      .select('*, sender:sender_id(id, name, avatar_url)')
      .single();

    if (offerError || !offer) {
      this.logger.error('Failed to create offer in Supabase', offerError);
      throw new InternalServerErrorException(
        offerError?.message ?? 'Failed to submit counter-offer',
      );
    }

    // 2. Update negotiation status to 'countered'
    await client
      .from('negotiations')
      .update({
        status: 'countered',
        ...(offerQuantity !== null ? { quantity: offerQuantity } : {}),
      })
      .eq('id', negotiationId);

    // 3. Emit real-time event to the other participant
    this.negotiationsGateway.emitOfferReceived({
      negotiationId,
      offerId: offer.id,
      senderId,
      recipientId,
      amount: Number(offer.amount),
      ...(offerQuantity !== null ? { quantity: offerQuantity } : {}),
      note: offer.note,
      timestamp: offer.created_at,
    });

    const sender = this.resolveOfferSender(offer);

    return {
      success: true,
      data: {
        id: offer.id,
        negotiationId: offer.negotiation_id,
        senderId: offer.sender_id,
        senderName: sender?.name ?? null,
        senderAvatar: sender?.avatarUrl ?? null,
        sender: sender ?? undefined,
        recipientId,
        amount: Number(offer.amount),
        quantity:
          offer.quantity !== undefined && offer.quantity !== null
            ? Number(offer.quantity)
            : offerQuantity,
        note: offer.note ?? null,
        status: 'countered',
        createdAt: offer.created_at,
      },
    };
  }

  // ─── 5. Accept Negotiation → Create Order ───────────────────────────────────

  async acceptNegotiation(
    negotiationId: string,
    userId: string,
    userRole?: string,
  ) {
    const client = this.supabaseService.getAdminClient();

    const { data: negotiation, error: negError } = await excludeSoftDeleted(
      client
        .from('negotiations')
        .select('*, negotiation_offers(*)')
        .eq('id', negotiationId),
    ).single();

    if (negError || !negotiation) {
      throw new NotFoundException(
        `Negotiation with ID "${negotiationId}" not found`,
      );
    }

    const isParticipant =
      negotiation.buyer_id === userId ||
      negotiation.farmer_id === userId ||
      userRole?.toUpperCase() === 'ADMIN';

    if (!isParticipant) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this negotiation',
      );
    }

    if (negotiation.status === 'accepted') {
      throw new BadRequestException('Negotiation is already accepted');
    }
    if (negotiation.status === 'rejected') {
      throw new BadRequestException('Cannot accept a rejected negotiation');
    }

    // Get latest active offer
    const offers = Array.isArray(negotiation.negotiation_offers)
      ? [...filterActiveRows(negotiation.negotiation_offers)].sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        )
      : [];

    if (offers.length === 0) {
      throw new BadRequestException(
        'Cannot accept negotiation: No offers have been submitted yet',
      );
    }

    const latestOffer = offers[0];
    const finalAmount = Number(latestOffer.amount);
    const rawQuantity =
      latestOffer.quantity !== undefined && latestOffer.quantity !== null
        ? latestOffer.quantity
        : negotiation.quantity;
    const requestedQuantity =
      rawQuantity !== undefined && rawQuantity !== null
        ? Number(rawQuantity)
        : null;

    // 1. If tied to a product with a requested quantity, atomically deduct from product quantity
    let quantityDeducted = false;
    if (negotiation.product_id && requestedQuantity !== null) {
      await this.productsService.deductQuantity(
        negotiation.product_id,
        requestedQuantity,
      );
      quantityDeducted = true;
    }

    // 2. Update negotiation status to 'accepted'
    const { error: updateError } = await client
      .from('negotiations')
      .update({
        status: 'accepted',
        ...(requestedQuantity !== null ? { quantity: requestedQuantity } : {}),
      })
      .eq('id', negotiationId);

    if (updateError) {
      if (quantityDeducted && negotiation.product_id && requestedQuantity) {
        await this.productsService.restoreQuantity(
          negotiation.product_id,
          requestedQuantity,
        );
      }
      throw new InternalServerErrorException('Failed to accept negotiation');
    }

    // 3. Automatically call OrdersService.create() with the final agreed amount & quantity
    let order: any;
    try {
      if (requestedQuantity !== null) {
        const totalAmount = Number(
          (finalAmount * requestedQuantity).toFixed(2),
        );
        order = await this.ordersService.create({
          buyerId: negotiation.buyer_id,
          farmerId: negotiation.farmer_id,
          productId: negotiation.product_id,
          demandId: negotiation.demand_id,
          negotiationId: negotiation.id,
          finalPrice: finalAmount,
          quantity: requestedQuantity,
          totalAmount,
          status: 'confirmed',
        });
      } else {
        order = await this.ordersService.create({
          buyerId: negotiation.buyer_id,
          farmerId: negotiation.farmer_id,
          productId: negotiation.product_id,
          demandId: negotiation.demand_id,
          negotiationId: negotiation.id,
          totalAmount: finalAmount,
          status: 'confirmed',
        });
      }
    } catch (err) {
      if (quantityDeducted && negotiation.product_id && requestedQuantity) {
        await this.productsService.restoreQuantity(
          negotiation.product_id,
          requestedQuantity,
        );
      }
      await client
        .from('negotiations')
        .update({ status: negotiation.status })
        .eq('id', negotiationId);
      throw err;
    }

    // 4. Emit real-time event
    this.negotiationsGateway.emitNegotiationAccepted({
      negotiationId,
      acceptedBy: userId,
      orderId: order.id,
      finalAmount,
      ...(requestedQuantity !== null
        ? { quantity: requestedQuantity, totalAmount: order.totalAmount }
        : {}),
    });

    return {
      success: true,
      message: 'Negotiation accepted successfully. Order created.',
      data: {
        negotiationId,
        status: 'accepted',
        finalAmount,
        ...(requestedQuantity !== null
          ? { quantity: requestedQuantity, totalAmount: order.totalAmount }
          : {}),
        order,
      },
    };
  }

  // ─── 6. Reject Negotiation ──────────────────────────────────────────────────

  async rejectNegotiation(
    negotiationId: string,
    userId: string,
    userRole?: string,
  ) {
    const client = this.supabaseService.getAdminClient();

    const { data: negotiation, error: negError } = await excludeSoftDeleted(
      client.from('negotiations').select('*').eq('id', negotiationId),
    ).single();

    if (negError || !negotiation) {
      throw new NotFoundException(
        `Negotiation with ID "${negotiationId}" not found`,
      );
    }

    const isParticipant =
      negotiation.buyer_id === userId ||
      negotiation.farmer_id === userId ||
      userRole?.toUpperCase() === 'ADMIN';

    if (!isParticipant) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this negotiation',
      );
    }

    if (negotiation.status === 'rejected') {
      throw new BadRequestException('Negotiation is already rejected');
    }

    let restoredQuantity: number | null = null;

    if (negotiation.status === 'accepted') {
      const { data: linkedOrder } = await excludeSoftDeleted(
        client
          .from('orders')
          .select('*')
          .eq('negotiation_id', negotiationId),
      ).maybeSingle();

      if (linkedOrder) {
        if (linkedOrder.status === 'delivered') {
          throw new BadRequestException(
            'Cannot reject an accepted negotiation after the order has been delivered',
          );
        }
        if (linkedOrder.status !== 'cancelled') {
          await this.ordersService.cancel(linkedOrder.id, userId, userRole);
          if (linkedOrder.supply_id && Number(linkedOrder.quantity) > 0) {
            restoredQuantity = Number(linkedOrder.quantity);
          }
        }
      } else if (
        negotiation.product_id &&
        negotiation.quantity !== undefined &&
        negotiation.quantity !== null &&
        Number(negotiation.quantity) > 0
      ) {
        const qtyToRestore = Number(negotiation.quantity);
        await this.productsService.restoreQuantity(
          negotiation.product_id,
          qtyToRestore,
        );
        restoredQuantity = qtyToRestore;
      }
    }

    const { error: updateError } = await client
      .from('negotiations')
      .update({ status: 'rejected' })
      .eq('id', negotiationId);

    if (updateError) {
      throw new InternalServerErrorException('Failed to reject negotiation');
    }

    this.negotiationsGateway.emitNegotiationRejected({
      negotiationId,
      rejectedBy: userId,
    });

    return {
      success: true,
      message: 'Negotiation rejected successfully',
      data: {
        negotiationId,
        status: 'rejected',
        ...(restoredQuantity !== null ? { restoredQuantity } : {}),
      },
    };
  }

  // ─── 7. Soft-Delete Negotiation (Participant or Admin) ──────────────────────

  async remove(
    negotiationId: string,
    userId: string,
    userRole?: string,
  ): Promise<{ success: boolean; message: string }> {
    const client = this.supabaseService.getAdminClient();

    const { data: negotiation, error: negError } = await excludeSoftDeleted(
      client.from('negotiations').select('*').eq('id', negotiationId),
    ).single();

    if (negError || !negotiation) {
      throw new NotFoundException(
        `Negotiation with ID "${negotiationId}" not found`,
      );
    }

    const isParticipant =
      negotiation.buyer_id === userId ||
      negotiation.farmer_id === userId ||
      userRole?.toUpperCase() === 'ADMIN';

    if (!isParticipant) {
      throw new ForbiddenException(
        'Access denied: You are not a participant in this negotiation',
      );
    }

    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    if (negotiation.status === 'accepted' && !isAdmin) {
      throw new BadRequestException(
        'Cannot delete an accepted negotiation. Reject or cancel the linked order first.',
      );
    }

    const deletedAt = new Date().toISOString();

    // Cascade soft-delete associated offers
    await excludeSoftDeleted(
      client
        .from('negotiation_offers')
        .update(
          buildSoftDeletePayload(userId, {
            table: 'negotiation_offers',
            now: deletedAt,
          }),
        )
        .eq('negotiation_id', negotiationId),
    );

    const { error: deleteErr } = await excludeSoftDeleted(
      client
        .from('negotiations')
        .update(
          buildSoftDeletePayload(userId, {
            table: 'negotiations',
            now: deletedAt,
          }),
        )
        .eq('id', negotiationId),
    );

    if (deleteErr) {
      this.logger.error(
        `Failed to soft-delete negotiation ${negotiationId}`,
        deleteErr,
      );
      throw new InternalServerErrorException('Failed to delete negotiation');
    }

    return {
      success: true,
      message: 'Negotiation deleted successfully',
    };
  }

  // ─── 8. Soft-Delete Negotiation Offer (Sender or Admin) ─────────────────────

  async removeOffer(
    negotiationId: string,
    offerId: string,
    userId: string,
    userRole?: string,
  ): Promise<{ success: boolean; message: string }> {
    const client = this.supabaseService.getAdminClient();

    const { data: negotiation, error: negError } = await excludeSoftDeleted(
      client.from('negotiations').select('*').eq('id', negotiationId),
    ).single();

    if (negError || !negotiation) {
      throw new NotFoundException(
        `Negotiation with ID "${negotiationId}" not found`,
      );
    }

    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    if (
      (negotiation.status === 'accepted' ||
        negotiation.status === 'rejected') &&
      !isAdmin
    ) {
      throw new BadRequestException(
        `Cannot delete an offer on a ${negotiation.status} negotiation`,
      );
    }

    const { data: offer, error: offerError } = await excludeSoftDeleted(
      client
        .from('negotiation_offers')
        .select('*')
        .eq('id', offerId)
        .eq('negotiation_id', negotiationId),
    ).single();

    if (offerError || !offer) {
      throw new NotFoundException(
        `Offer with ID "${offerId}" not found in negotiation "${negotiationId}"`,
      );
    }

    if (offer.sender_id !== userId && !isAdmin) {
      throw new ForbiddenException(
        'Only the offer sender or an admin can delete this offer',
      );
    }

    const { error: deleteErr } = await excludeSoftDeleted(
      client
        .from('negotiation_offers')
        .update(buildSoftDeletePayload(userId, { table: 'negotiation_offers' }))
        .eq('id', offerId),
    );

    if (deleteErr) {
      this.logger.error(
        `Failed to soft-delete negotiation offer ${offerId}`,
        deleteErr,
      );
      throw new InternalServerErrorException(
        'Failed to delete negotiation offer',
      );
    }

    return {
      success: true,
      message: 'Negotiation offer deleted successfully',
    };
  }
}

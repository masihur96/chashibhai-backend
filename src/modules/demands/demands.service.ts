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
import { NotificationsService } from '../notifications/notifications.service';
import { CreateDemandDto, DemandTradeType } from './dto/create-demand.dto';
import { UpdateDemandDto } from './dto/update-demand.dto';
import { QueryDemandDto } from './dto/query-demand.dto';
import { CreateDemandOfferDto } from './dto/create-demand-offer.dto';
import {
  buildSoftDeletePayload,
  excludeSoftDeleted,
  filterActiveRows,
} from '../../common/soft-delete/soft-delete.helper';

export interface FormattedDemand {
  id: string;
  buyerId: string;
  productName: string;
  quantity: number;
  callingPrice: number;
  deliveryLocation: string;
  expiryTime: string;
  status: string;
  tradeType: DemandTradeType;
  grade: string | null;
  gradeDescription: string | null;
  grade_description?: string | null;
  imageUrl: string | null;
  createdAt?: string;
  buyer?: any;
  offersCount?: number;
}

export interface FormattedDemandOffer {
  id: string;
  demandId: string;
  farmerId: string;
  offerPrice: number;
  note?: string | null;
  createdAt: string;
  farmer?: any;
}

@Injectable()
export class DemandsService {
  private readonly logger = new Logger(DemandsService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly ordersService: OrdersService,
    private readonly notificationsService: NotificationsService,
  ) {}

  /**
   * Helper to format raw database demand row
   */
  private formatDemand(raw: any): FormattedDemand {
    return {
      id: raw.id,
      buyerId: raw.buyer_id,
      productName: raw.product_name,
      quantity: Number(raw.quantity),
      callingPrice: Number(raw.calling_price),
      deliveryLocation: raw.delivery_location,
      expiryTime: raw.expiry_time,
      status: raw.status ?? 'active',
      tradeType: raw.trade_type,
      grade: raw.grade ?? null,
      gradeDescription: raw.grade_description ?? null,
      grade_description: raw.grade_description ?? null,
      imageUrl: raw.image_url ?? null,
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
      offersCount: Array.isArray(raw.demand_offers)
        ? filterActiveRows(raw.demand_offers).length
        : undefined,
    };
  }

  /**
   * Helper to format raw demand offer row
   */
  private formatOffer(raw: any): FormattedDemandOffer {
    return {
      id: raw.id,
      demandId: raw.demand_id,
      farmerId: raw.farmer_id,
      offerPrice: Number(raw.offer_price),
      note: raw.note ?? null,
      createdAt: raw.created_at,
      farmer: raw.profiles
        ? {
            id: raw.profiles.id,
            name: raw.profiles.name,
            phone: raw.profiles.phone ?? null,
            rating: Number(raw.profiles.rating ?? 0),
            avatarUrl: raw.profiles.avatar_url ?? null,
            district: raw.profiles.district ?? null,
          }
        : undefined,
    };
  }

  // ─── 1. Post a Demand (Buyer) ────────────────────────────────────────────────

  async create(
    buyerId: string,
    dto: CreateDemandDto,
    file?: Express.Multer.File,
  ): Promise<FormattedDemand> {
    const client = this.supabaseService.getAdminClient();

    const productName = dto.productName ?? dto.product_name;
    const callingPrice = dto.callingPrice ?? dto.calling_price;
    const deliveryLocation = dto.deliveryLocation ?? dto.delivery_location;
    const expiryTime = dto.expiryTime ?? dto.expiry_time;
    const tradeType = dto.tradeType ?? dto.trade_type;
    const grade = dto.grade ? dto.grade.toUpperCase().trim() : null;
    const rawGradeDescription = dto.gradeDescription ?? dto.grade_description;
    const gradeDescription =
      rawGradeDescription !== undefined && rawGradeDescription !== null
        ? rawGradeDescription.trim() || null
        : null;
    const imageUrl = dto.imageUrl ?? dto.image_url ?? null;

    if (
      !productName ||
      !callingPrice ||
      !deliveryLocation ||
      !expiryTime ||
      !tradeType
    ) {
      throw new BadRequestException(
        'All required demand fields must be provided',
      );
    }

    const expiryDate = new Date(expiryTime);
    if (isNaN(expiryDate.getTime())) {
      throw new BadRequestException('Invalid date format for expiryTime');
    }
    if (expiryDate <= new Date()) {
      throw new BadRequestException('expiryTime must be in the future');
    }

    const payload: any = {
      buyer_id: buyerId,
      product_name: productName.trim(),
      quantity: dto.quantity,
      calling_price: callingPrice,
      delivery_location: deliveryLocation.trim(),
      expiry_time: expiryDate.toISOString(),
      trade_type: tradeType,
      grade,
      grade_description: gradeDescription,
      image_url: imageUrl,
      status: 'active',
    };

    const { data: created, error } = await client
      .from('demand_posts')
      .insert(payload)
      .select()
      .single();

    if (error || !created) {
      this.logger.error('Failed to create demand post in Supabase', error);
      throw new InternalServerErrorException(
        error?.message ?? 'Failed to create demand post',
      );
    }

    // If file provided, upload to Supabase storage
    if (file) {
      try {
        const uploadedUrl = await this.supabaseService.uploadDemandImage(
          created.id,
          file,
        );
        await client
          .from('demand_posts')
          .update({ image_url: uploadedUrl })
          .eq('id', created.id);
        created.image_url = uploadedUrl;
      } catch (err: any) {
        this.logger.warn(`Could not upload demand image: ${err.message}`);
      }
    }

    return this.formatDemand(created);
  }

  // ─── 2. Browse All Active Demands (Farmers Marketplace) ──────────────────────

  async findAll(query: QueryDemandDto) {
    const client = this.supabaseService.getAdminClient();

    let dbQuery = excludeSoftDeleted(
      client
        .from('demand_posts')
        .select(
          '*, profiles:buyer_id(id, name, phone, rating, avatar_url, district), demand_offers(id, deleted_at)',
          { count: 'exact' },
        ),
    );

    if (query.status && query.status !== 'all') {
      dbQuery = dbQuery.eq('status', query.status);
    } else if (!query.status) {
      dbQuery = dbQuery.eq('status', 'active');
    }

    const search = query.search ?? query.productName ?? query.product_name;
    if (search?.trim()) {
      dbQuery = dbQuery.ilike('product_name', `%${search.trim()}%`);
    }

    if (query.grade) {
      dbQuery = dbQuery.eq('grade', query.grade.toUpperCase().trim());
    }

    const minPrice = query.minPrice ?? query.min_price;
    if (minPrice !== undefined && !isNaN(minPrice)) {
      dbQuery = dbQuery.gte('calling_price', minPrice);
    }

    const maxPrice = query.maxPrice ?? query.max_price;
    if (maxPrice !== undefined && !isNaN(maxPrice)) {
      dbQuery = dbQuery.lte('calling_price', maxPrice);
    }

    const tradeType = query.tradeType ?? query.trade_type;
    if (tradeType) {
      dbQuery = dbQuery.eq('trade_type', tradeType);
    }

    if (query.grade) {
      dbQuery = dbQuery.eq('grade', query.grade.toUpperCase().trim());
    }

    const page = query.page && query.page > 0 ? query.page : 1;
    const limit = query.limit && query.limit > 0 ? query.limit : 10;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    dbQuery = dbQuery.order('created_at', { ascending: false }).range(from, to);

    const { data, count, error } = await dbQuery;

    if (error) {
      this.logger.error('Failed to query demands from Supabase', error);
      throw new InternalServerErrorException('Failed to retrieve demands');
    }

    const total = count ?? (data?.length || 0);
    const totalPages = Math.ceil(total / limit);

    return {
      data: (data || []).map((row) => this.formatDemand(row)),
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  // ─── 3. Buyer's Own Demands ──────────────────────────────────────────────────

  async findMyDemands(buyerId: string, query: QueryDemandDto) {
    const client = this.supabaseService.getAdminClient();

    let dbQuery = excludeSoftDeleted(
      client
        .from('demand_posts')
        .select('*, demand_offers(id, deleted_at)', { count: 'exact' })
        .eq('buyer_id', buyerId),
    );

    if (query.status && query.status !== 'all') {
      dbQuery = dbQuery.eq('status', query.status);
    }

    const search = query.search ?? query.productName ?? query.product_name;
    if (search?.trim()) {
      dbQuery = dbQuery.ilike('product_name', `%${search.trim()}%`);
    }

    if (query.grade) {
      dbQuery = dbQuery.eq('grade', query.grade.toUpperCase().trim());
    }

    const page = query.page && query.page > 0 ? query.page : 1;
    const limit = query.limit && query.limit > 0 ? query.limit : 10;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    dbQuery = dbQuery.order('created_at', { ascending: false }).range(from, to);

    const { data, count, error } = await dbQuery;

    if (error) {
      this.logger.error(`Failed to get demands for buyer ${buyerId}`, error);
      throw new InternalServerErrorException('Failed to retrieve your demands');
    }

    const total = count ?? (data?.length || 0);
    const totalPages = Math.ceil(total / limit);

    return {
      data: (data || []).map((row) => this.formatDemand(row)),
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  // ─── 4. Get Demand Details by ID ─────────────────────────────────────────────

  async findOne(id: string): Promise<FormattedDemand> {
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await excludeSoftDeleted(
      client
        .from('demand_posts')
        .select(
          '*, profiles:buyer_id(id, name, phone, rating, avatar_url, district), demand_offers(*)',
        )
        .eq('id', id),
    ).single();

    if (error || !data) {
      throw new NotFoundException(`Demand with ID "${id}" not found`);
    }

    return this.formatDemand({
      ...data,
      demand_offers: filterActiveRows(data.demand_offers),
    });
  }

  // ─── 5. Update Demand (Owner Buyer Only) ─────────────────────────────────────

  async update(
    id: string,
    userId: string,
    dto: UpdateDemandDto,
    userRole?: string,
  ): Promise<FormattedDemand> {
    const client = this.supabaseService.getAdminClient();

    const { data: existing, error: findError } = await excludeSoftDeleted(
      client.from('demand_posts').select('*').eq('id', id),
    ).single();

    if (findError || !existing) {
      throw new NotFoundException(`Demand with ID "${id}" not found`);
    }

    const isOwner = existing.buyer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'You do not have permission to update this demand post',
      );
    }

    const updatePayload: Record<string, any> = {};

    const productName = dto.productName ?? dto.product_name;
    if (productName !== undefined)
      updatePayload.product_name = productName.trim();

    if (dto.quantity !== undefined) updatePayload.quantity = dto.quantity;

    const callingPrice = dto.callingPrice ?? dto.calling_price;
    if (callingPrice !== undefined) updatePayload.calling_price = callingPrice;

    const deliveryLocation = dto.deliveryLocation ?? dto.delivery_location;
    if (deliveryLocation !== undefined)
      updatePayload.delivery_location = deliveryLocation.trim();

    const expiryTime = dto.expiryTime ?? dto.expiry_time;
    if (expiryTime !== undefined) {
      const expDate = new Date(expiryTime);
      if (isNaN(expDate.getTime())) {
        throw new BadRequestException('Invalid date for expiryTime');
      }
      updatePayload.expiry_time = expDate.toISOString();
    }

    const tradeType = dto.tradeType ?? dto.trade_type;
    if (tradeType !== undefined) updatePayload.trade_type = tradeType;

    if (dto.grade !== undefined) {
      updatePayload.grade = dto.grade ? dto.grade.toUpperCase().trim() : null;
    }

    const gradeDescription = dto.gradeDescription ?? dto.grade_description;
    if (gradeDescription !== undefined) {
      updatePayload.grade_description =
        gradeDescription !== null ? gradeDescription.trim() || null : null;
    }

    if (dto.status !== undefined) updatePayload.status = dto.status;

    const imageUrl = dto.imageUrl ?? dto.image_url;
    if (imageUrl !== undefined) updatePayload.image_url = imageUrl;

    const { data: updated, error: updateError } = await excludeSoftDeleted(
      client.from('demand_posts').update(updatePayload).eq('id', id),
    )
      .select()
      .single();

    if (updateError || !updated) {
      this.logger.error(`Failed to update demand ${id}`, updateError);
      throw new InternalServerErrorException('Failed to update demand post');
    }

    return this.formatDemand(updated);
  }

  // ─── 6. Soft-Delete Demand (Owner Buyer or Admin) ────────────────────────────

  async remove(id: string, userId: string, userRole?: string) {
    const client = this.supabaseService.getAdminClient();

    const { data: existing, error: findError } = await excludeSoftDeleted(
      client.from('demand_posts').select('*').eq('id', id),
    ).single();

    if (findError || !existing) {
      throw new NotFoundException(`Demand with ID "${id}" not found`);
    }

    const isOwner = existing.buyer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'You do not have permission to delete this demand post',
      );
    }

    const softDeletePayload = buildSoftDeletePayload(userId, {
      table: 'demand_posts',
    });

    const { error: deleteError } = await excludeSoftDeleted(
      client.from('demand_posts').update(softDeletePayload).eq('id', id),
    );

    if (deleteError) {
      this.logger.error(`Failed to delete demand ${id}`, deleteError);
      throw new InternalServerErrorException('Failed to delete demand post');
    }

    // Cascade soft-delete to associated active offers
    await excludeSoftDeleted(
      client
        .from('demand_offers')
        .update(
          buildSoftDeletePayload(userId, {
            table: 'demand_offers',
            now: softDeletePayload.deleted_at as string,
          }),
        )
        .eq('demand_id', id),
    );

    return {
      success: true,
      message: 'Demand post deleted successfully',
    };
  }

  // ─── 6b. Soft-Delete Demand Offer (Offer Farmer or Admin) ───────────────────

  async removeOffer(
    demandId: string,
    offerId: string,
    userId: string,
    userRole?: string,
  ) {
    const client = this.supabaseService.getAdminClient();

    const { data: offer, error: offerError } = await excludeSoftDeleted(
      client
        .from('demand_offers')
        .select('*')
        .eq('id', offerId)
        .eq('demand_id', demandId),
    ).single();

    if (offerError || !offer) {
      throw new NotFoundException(
        `Offer with ID "${offerId}" not found for demand "${demandId}"`,
      );
    }

    const isOwner = offer.farmer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'You do not have permission to delete this demand offer',
      );
    }

    if (offer.status === 'accepted' && !isAdmin) {
      throw new BadRequestException(
        'Cannot delete an offer that has already been accepted',
      );
    }

    const { error: deleteError } = await excludeSoftDeleted(
      client
        .from('demand_offers')
        .update(buildSoftDeletePayload(userId, { table: 'demand_offers' }))
        .eq('id', offerId),
    );

    if (deleteError) {
      this.logger.error(
        `Failed to delete demand offer ${offerId}`,
        deleteError,
      );
      throw new InternalServerErrorException('Failed to delete demand offer');
    }

    return {
      success: true,
      message: 'Demand offer deleted successfully',
    };
  }

  // ─── 7. Farmer Makes an Offer on a Demand ───────────────────────────────────

  async createOffer(
    demandId: string,
    farmerId: string,
    dto: CreateDemandOfferDto,
  ): Promise<FormattedDemandOffer> {
    const client = this.supabaseService.getAdminClient();
    const offerPrice = Number(dto.offerPrice ?? dto.offer_price);

    if (isNaN(offerPrice) || offerPrice <= 0) {
      throw new BadRequestException('A valid positive offerPrice is required');
    }

    const { data: demand, error: demError } = await excludeSoftDeleted(
      client.from('demand_posts').select('*').eq('id', demandId),
    ).single();

    if (demError || !demand) {
      throw new NotFoundException(`Demand with ID "${demandId}" not found`);
    }

    if (demand.status !== 'active') {
      throw new BadRequestException(
        `Cannot submit an offer on a ${demand.status} demand post`,
      );
    }

    if (new Date() > new Date(demand.expiry_time)) {
      throw new BadRequestException('This demand post has already expired');
    }

    // Farmer cannot offer on their own demand
    if (demand.buyer_id === farmerId) {
      throw new ForbiddenException(
        'Buyers cannot submit offers on their own demand posts',
      );
    }

    const { data: offer, error: offerError } = await client
      .from('demand_offers')
      .insert({
        demand_id: demandId,
        farmer_id: farmerId,
        offer_price: offerPrice,
        note: dto.note ?? null,
      })
      .select()
      .single();

    if (offerError || !offer) {
      this.logger.error('Failed to create demand offer', offerError);
      throw new InternalServerErrorException(
        'Failed to submit offer on demand',
      );
    }

    // Send notification to buyer
    await this.notificationsService.sendNotification(
      demand.buyer_id,
      'New Demand Offer Received',
      `A farmer offered ৳${offerPrice} on your demand for "${demand.product_name}".`,
      { demandId, offerId: offer.id, offerPrice },
    );

    return this.formatOffer(offer);
  }

  // ─── 8. List Offers on a Demand (Buyer / Owner Only) ─────────────────────────

  async getOffers(
    demandId: string,
    userId: string,
    userRole?: string,
  ): Promise<FormattedDemandOffer[]> {
    const client = this.supabaseService.getAdminClient();

    const { data: demand, error: demError } = await excludeSoftDeleted(
      client.from('demand_posts').select('*').eq('id', demandId),
    ).single();

    if (demError || !demand) {
      throw new NotFoundException(`Demand with ID "${demandId}" not found`);
    }

    const isOwner = demand.buyer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Only the creator of this demand post can view its offers',
      );
    }

    const { data: offers, error: offersError } = await excludeSoftDeleted(
      client
        .from('demand_offers')
        .select(
          '*, profiles:farmer_id(id, name, phone, rating, avatar_url, district)',
        )
        .eq('demand_id', demandId),
    ).order('offer_price', { ascending: true });

    if (offersError) {
      this.logger.error(
        `Failed to get offers for demand ${demandId}`,
        offersError,
      );
      throw new InternalServerErrorException(
        'Failed to retrieve demand offers',
      );
    }

    return (offers || []).map((row) => this.formatOffer(row));
  }

  // ─── 9. Accept Offer → Create Order ─────────────────────────────────────────

  async acceptOffer(
    demandId: string,
    offerId: string,
    userId: string,
    userRole?: string,
  ) {
    const client = this.supabaseService.getAdminClient();

    const { data: demand, error: demError } = await excludeSoftDeleted(
      client.from('demand_posts').select('*').eq('id', demandId),
    ).single();

    if (demError || !demand) {
      throw new NotFoundException(`Demand with ID "${demandId}" not found`);
    }

    const isOwner = demand.buyer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Only the demand creator can accept offers on this demand',
      );
    }

    if (demand.status === 'fulfilled') {
      throw new BadRequestException(
        'This demand post has already been fulfilled',
      );
    }
    if (demand.status === 'expired') {
      throw new BadRequestException(
        'Cannot accept offers on an expired demand',
      );
    }

    const { data: offer, error: offerError } = await excludeSoftDeleted(
      client
        .from('demand_offers')
        .select('*')
        .eq('id', offerId)
        .eq('demand_id', demandId),
    ).single();

    if (offerError || !offer) {
      throw new NotFoundException(
        `Offer with ID "${offerId}" not found for this demand`,
      );
    }

    // 1. Create order via OrdersService (validates buyer balance & locks escrow first)
    const totalAmount = Number(offer.offer_price) * Number(demand.quantity);
    const order = await this.ordersService.create({
      buyerId: demand.buyer_id,
      farmerId: offer.farmer_id,
      demandId: demand.id,
      totalAmount,
      quantity: Number(demand.quantity),
      status: 'confirmed',
    });

    // 2. Mark demand as fulfilled ONLY after order + escrow lock succeeded
    await client
      .from('demand_posts')
      .update({
        status: 'fulfilled',
        selected_offer_id: offerId,
        selected_farmer_id: offer.farmer_id,
        agreed_price: Number(offer.offer_price),
        confirmed_at: new Date().toISOString(),
      })
      .eq('id', demandId);

    // 3. Send notification to farmer
    await this.notificationsService.sendNotification(
      offer.farmer_id,
      'Your Demand Offer Was Accepted!',
      `Congratulations! Your offer of ৳${offer.offer_price} for demand "${demand.product_name}" has been accepted. An order (#${order.id}) has been created.`,
      { demandId, offerId, orderId: order.id, totalAmount },
    );

    return {
      success: true,
      message:
        'Offer accepted successfully. Demand fulfilled and order created.',
      data: {
        demandId,
        offerId,
        status: 'fulfilled',
        order,
      },
    };
  }

  // ─── 9b. Select Supplier (No Wallet Locking) ────────────────────────────────

  async selectSupplier(
    demandId: string,
    offerId: string,
    userId: string,
    userRole?: string,
  ) {
    const client = this.supabaseService.getAdminClient();

    const { data: demand, error: demError } = await excludeSoftDeleted(
      client.from('demand_posts').select('*').eq('id', demandId),
    ).single();

    if (demError || !demand) {
      throw new NotFoundException(`Demand with ID "${demandId}" not found`);
    }

    const isOwner = demand.buyer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Only the demand creator can select a supplier',
      );
    }

    if (demand.status === 'fulfilled' || demand.status === 'expired') {
      throw new BadRequestException(
        `Cannot select supplier on a ${demand.status} demand`,
      );
    }

    const { data: offer, error: offerError } = await excludeSoftDeleted(
      client
        .from('demand_offers')
        .select('*')
        .eq('id', offerId)
        .eq('demand_id', demandId),
    ).single();

    if (offerError || !offer) {
      throw new NotFoundException(
        `Offer with ID "${offerId}" not found for this demand`,
      );
    }

    await client
      .from('demand_posts')
      .update({
        status: 'supplier_selected',
        selected_offer_id: offerId,
        selected_farmer_id: offer.farmer_id,
        agreed_price: Number(offer.offer_price),
      })
      .eq('id', demandId);

    return {
      success: true,
      message: 'Supplier selected. No wallet funds locked until confirmation.',
      data: {
        demandId,
        selectedOfferId: offerId,
        selectedFarmerId: offer.farmer_id,
        agreedPrice: Number(offer.offer_price),
        status: 'supplier_selected',
      },
    };
  }

  // ─── 9c. Confirm Demand (Validate Balance, Lock Escrow, Create Order) ──────

  async confirmDemand(
    demandId: string,
    userId: string,
    userRole?: string,
    dto?: { offerId?: string; agreedPrice?: number },
  ) {
    const client = this.supabaseService.getAdminClient();

    const { data: demand, error: demError } = await excludeSoftDeleted(
      client.from('demand_posts').select('*').eq('id', demandId),
    ).single();

    if (demError || !demand) {
      throw new NotFoundException(`Demand with ID "${demandId}" not found`);
    }

    const isOwner = demand.buyer_id === userId;
    const isAdmin = userRole?.toUpperCase() === 'ADMIN';
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Only the demand creator can confirm this demand',
      );
    }

    if (demand.status === 'fulfilled') {
      throw new BadRequestException(
        'This demand post has already been fulfilled',
      );
    }
    if (demand.status === 'expired' || demand.status === 'cancelled') {
      throw new BadRequestException(
        `Cannot confirm a ${demand.status} demand post`,
      );
    }

    const targetOfferId = dto?.offerId ?? demand.selected_offer_id;
    if (!targetOfferId) {
      throw new BadRequestException(
        'No supplier offer selected. Provide offerId or call select-supplier first.',
      );
    }

    const { data: offer, error: offerError } = await excludeSoftDeleted(
      client
        .from('demand_offers')
        .select('*')
        .eq('id', targetOfferId)
        .eq('demand_id', demandId),
    ).single();

    if (offerError || !offer) {
      throw new NotFoundException(
        `Offer with ID "${targetOfferId}" not found for this demand`,
      );
    }

    const finalUnitPrice = Number(
      dto?.agreedPrice ?? demand.agreed_price ?? offer.offer_price,
    );
    if (isNaN(finalUnitPrice) || finalUnitPrice <= 0) {
      throw new BadRequestException('A valid positive agreedPrice is required');
    }

    const quantity = Number(demand.quantity);
    const totalAmount = Number((finalUnitPrice * quantity).toFixed(2));

    // Create order & lock escrow (if balance insufficient, throws and does NOT mark fulfilled)
    const order = await this.ordersService.create({
      buyerId: demand.buyer_id,
      farmerId: offer.farmer_id,
      demandId: demand.id,
      finalPrice: finalUnitPrice,
      quantity,
      totalAmount,
      orderSource: 'demand',
      status: 'confirmed',
    });

    await client
      .from('demand_posts')
      .update({
        status: 'fulfilled',
        selected_offer_id: targetOfferId,
        selected_farmer_id: offer.farmer_id,
        agreed_price: finalUnitPrice,
        confirmed_at: new Date().toISOString(),
      })
      .eq('id', demandId);

    await this.notificationsService.sendNotification(
      offer.farmer_id,
      'Demand Confirmed & Escrow Locked!',
      `Buyer confirmed your offer for "${demand.product_name}". Order #${order.id} is confirmed with ৳${totalAmount} locked in escrow.`,
      { demandId, offerId: targetOfferId, orderId: order.id, totalAmount },
    );

    return {
      success: true,
      message: 'Demand confirmed, escrow locked, and order created.',
      data: {
        demandId,
        offerId: targetOfferId,
        status: 'fulfilled',
        order,
      },
    };
  }

  // ─── 10. Auto-Expire Demands ────────────────────────────────────────────────

  async expireOverdueDemands(): Promise<number> {
    try {
      const now = new Date().toISOString();
      const client = this.supabaseService.getAdminClient();

      const { data, error } = await excludeSoftDeleted(
        client
          .from('demand_posts')
          .update({ status: 'expired' })
          .eq('status', 'active')
          .lt('expiry_time', now),
      ).select('id');

      if (error) {
        this.logger.error('Failed to auto-expire demands', error);
        return 0;
      }

      const count = data?.length || 0;
      if (count > 0) {
        this.logger.log(`Expired ${count} overdue demands at ${now}`);
      }
      return count;
    } catch (err: any) {
      this.logger.error(`Error in expireOverdueDemands: ${err.message}`);
      return 0;
    }
  }
}

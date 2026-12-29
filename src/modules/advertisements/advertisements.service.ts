import {
  Injectable,
  BadRequestException,
  NotFoundException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import {
  AdvertisementType,
  CreateAdvertisementDto,
  UpdateAdvertisementDto,
  QueryAdvertisementDto,
  AdminQueryAdvertisementDto,
} from './dto';
import {
  buildSoftDeletePayload,
  excludeSoftDeleted,
} from '../../common/soft-delete/soft-delete.helper';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AdvertisementProductSummary {
  id: string;
  productName: string;
  imageUrl: string | null;
  minimumPrice: number;
  quantity: number;
  unit: string;
  category: string;
  tradeType: string;
  status: string;
}

export interface AdvertisementDemandSummary {
  id: string;
  productName: string;
  imageUrl: string | null;
  callingPrice: number;
  quantity: number;
  deliveryLocation: string;
  tradeType: string;
  status: string;
}

export interface FormattedAdvertisement {
  id: string;
  title: string | null;
  bannerUrl: string;
  banner_url: string;
  type: AdvertisementType;
  productId: string | null;
  product_id: string | null;
  demandId: string | null;
  demand_id: string | null;
  targetId: string;
  isActive: boolean;
  is_active: boolean;
  displayOrder: number;
  display_order: number;
  startDate: string | null;
  endDate: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  product?: AdvertisementProductSummary | null;
  demand?: AdvertisementDemandSummary | null;
}

interface AdvertisementRow {
  id: string;
  title?: string | null;
  banner_url: string;
  type: AdvertisementType;
  product_id?: string | null;
  demand_id?: string | null;
  is_active: boolean;
  display_order: number;
  start_date?: string | null;
  end_date?: string | null;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

interface ProductSummaryRow {
  id: string;
  product_name: string;
  image_url?: string | null;
  minimum_price: number | string;
  quantity: number | string;
  unit?: string | null;
  category: string;
  trade_type: string;
  status?: string | null;
}

interface DemandSummaryRow {
  id: string;
  product_name: string;
  image_url?: string | null;
  calling_price: number | string;
  quantity: number | string;
  delivery_location: string;
  trade_type: string;
  status?: string | null;
}

@Injectable()
export class AdvertisementsService {
  private readonly logger = new Logger(AdvertisementsService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  private assertUuid(value: string, fieldName = 'id'): void {
    if (!UUID_REGEX.test(value)) {
      throw new BadRequestException(`Invalid ${fieldName} format`);
    }
  }

  private validateDateRange(
    startDate: string | null,
    endDate: string | null,
  ): void {
    if (startDate && endDate) {
      const start = new Date(startDate);
      const end = new Date(endDate);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        throw new BadRequestException('Invalid startDate or endDate value');
      }
      if (end <= start) {
        throw new BadRequestException('endDate must be after startDate');
      }
    }
  }

  private async validateTargetExists(
    type: AdvertisementType,
    productId: string | null,
    demandId: string | null,
  ): Promise<{ productId: string | null; demandId: string | null }> {
    const client = this.supabaseService.getAdminClient();

    if (type === AdvertisementType.PRODUCT) {
      if (!productId) {
        throw new BadRequestException(
          'productId is required when advertisement type is "product"',
        );
      }
      if (demandId) {
        throw new BadRequestException(
          'demandId must not be provided when advertisement type is "product"',
        );
      }
      this.assertUuid(productId, 'productId');

      const { data: product, error } = await excludeSoftDeleted(
        client.from('products').select('id').eq('id', productId),
      ).single();

      if (error || !product) {
        throw new NotFoundException('Referenced product not found');
      }

      return { productId, demandId: null };
    }

    if (type === AdvertisementType.DEMAND) {
      if (!demandId) {
        throw new BadRequestException(
          'demandId is required when advertisement type is "demand"',
        );
      }
      if (productId) {
        throw new BadRequestException(
          'productId must not be provided when advertisement type is "demand"',
        );
      }
      this.assertUuid(demandId, 'demandId');

      const { data: demand, error } = await excludeSoftDeleted(
        client.from('demand_posts').select('id').eq('id', demandId),
      ).single();

      if (error || !demand) {
        throw new NotFoundException('Referenced demand not found');
      }

      return { productId: null, demandId };
    }

    throw new BadRequestException(
      'Invalid advertisement type. Must be "product" or "demand"',
    );
  }

  private formatRow(
    raw: AdvertisementRow,
    productMap?: Map<string, AdvertisementProductSummary>,
    demandMap?: Map<string, AdvertisementDemandSummary>,
  ): FormattedAdvertisement {
    const productId = raw.product_id ?? null;
    const demandId = raw.demand_id ?? null;
    const targetId =
      raw.type === AdvertisementType.PRODUCT
        ? (productId ?? '')
        : (demandId ?? '');

    const formatted: FormattedAdvertisement = {
      id: raw.id,
      title: raw.title ?? null,
      bannerUrl: raw.banner_url,
      banner_url: raw.banner_url,
      type: raw.type,
      productId,
      product_id: productId,
      demandId,
      demand_id: demandId,
      targetId,
      isActive: Boolean(raw.is_active),
      is_active: Boolean(raw.is_active),
      displayOrder: Number(raw.display_order ?? 0),
      display_order: Number(raw.display_order ?? 0),
      startDate: raw.start_date ?? null,
      endDate: raw.end_date ?? null,
      createdBy: raw.created_by ?? null,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
    };

    if (productId && productMap) {
      formatted.product = productMap.get(productId) ?? null;
    }
    if (demandId && demandMap) {
      formatted.demand = demandMap.get(demandId) ?? null;
    }

    return formatted;
  }

  private async enrichRows(
    rows: AdvertisementRow[],
  ): Promise<FormattedAdvertisement[]> {
    if (!rows.length) return [];

    const client = this.supabaseService.getAdminClient();
    const productIds = Array.from(
      new Set(
        rows
          .filter((r) => r.type === AdvertisementType.PRODUCT && r.product_id)
          .map((r) => r.product_id as string),
      ),
    );
    const demandIds = Array.from(
      new Set(
        rows
          .filter((r) => r.type === AdvertisementType.DEMAND && r.demand_id)
          .map((r) => r.demand_id as string),
      ),
    );

    const productMap = new Map<string, AdvertisementProductSummary>();
    const demandMap = new Map<string, AdvertisementDemandSummary>();

    const [productsRes, demandsRes] = await Promise.all([
      productIds.length > 0
        ? excludeSoftDeleted(
            client
              .from('products')
              .select(
                'id, product_name, image_url, minimum_price, quantity, unit, category, trade_type, status',
              )
              .in('id', productIds),
          )
        : Promise.resolve({ data: [], error: null }),
      demandIds.length > 0
        ? excludeSoftDeleted(
            client
              .from('demand_posts')
              .select(
                'id, product_name, image_url, calling_price, quantity, delivery_location, trade_type, status',
              )
              .in('id', demandIds),
          )
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (productsRes.error) {
      this.logger.warn(
        `Failed to load linked products for advertisements: ${productsRes.error.message}`,
      );
    } else if (Array.isArray(productsRes.data)) {
      for (const p of productsRes.data as ProductSummaryRow[]) {
        productMap.set(p.id, {
          id: p.id,
          productName: p.product_name,
          imageUrl: p.image_url ?? null,
          minimumPrice: Number(p.minimum_price),
          quantity: Number(p.quantity),
          unit: p.unit ?? 'KG',
          category: p.category,
          tradeType: p.trade_type,
          status: p.status ?? 'active',
        });
      }
    }

    if (demandsRes.error) {
      this.logger.warn(
        `Failed to load linked demands for advertisements: ${demandsRes.error.message}`,
      );
    } else if (Array.isArray(demandsRes.data)) {
      for (const d of demandsRes.data as DemandSummaryRow[]) {
        demandMap.set(d.id, {
          id: d.id,
          productName: d.product_name,
          imageUrl: d.image_url ?? null,
          callingPrice: Number(d.calling_price),
          quantity: Number(d.quantity),
          deliveryLocation: d.delivery_location,
          tradeType: d.trade_type,
          status: d.status ?? 'active',
        });
      }
    }

    return rows.map((row) => this.formatRow(row, productMap, demandMap));
  }

  // ─── 1. Create Advertisement (Admin) ────────────────────────────────────────

  async create(
    adminId: string,
    dto: CreateAdvertisementDto,
    file?: Express.Multer.File,
  ): Promise<FormattedAdvertisement> {
    const client = this.supabaseService.getAdminClient();

    const type = dto.type;
    const rawProductId = dto.productId ?? dto.product_id ?? null;
    const rawDemandId = dto.demandId ?? dto.demand_id ?? null;
    const providedBannerUrl = dto.bannerUrl ?? dto.banner_url ?? null;
    const isActive = dto.isActive ?? dto.is_active ?? true;
    const displayOrder = dto.displayOrder ?? dto.display_order ?? 0;
    const startDate = dto.startDate ?? dto.start_date ?? null;
    const endDate = dto.endDate ?? dto.end_date ?? null;
    const title = dto.title ? dto.title.trim() : null;

    if (!file && !providedBannerUrl) {
      throw new BadRequestException(
        'Banner image file or bannerUrl is required',
      );
    }

    this.validateDateRange(startDate, endDate);
    const { productId, demandId } = await this.validateTargetExists(
      type,
      rawProductId,
      rawDemandId,
    );

    let bannerUrl = providedBannerUrl;
    let uploadedBannerUrl: string | null = null;

    if (file) {
      uploadedBannerUrl =
        await this.supabaseService.uploadAdvertisementBanner(file);
      bannerUrl = uploadedBannerUrl;
    }

    const insertRes = await client
      .from('advertisements')
      .insert({
        title,
        banner_url: bannerUrl,
        type,
        product_id: productId,
        demand_id: demandId,
        is_active: isActive,
        display_order: displayOrder,
        start_date: startDate,
        end_date: endDate,
        created_by: adminId,
      })
      .select('*')
      .single();

    const createdRow = insertRes.data as AdvertisementRow | null;
    if (insertRes.error || !createdRow) {
      if (uploadedBannerUrl) {
        await this.supabaseService.deleteAdvertisementBanner(uploadedBannerUrl);
      }
      this.logger.error('Failed to create advertisement', insertRes.error);
      throw new InternalServerErrorException('Failed to create advertisement');
    }

    const [enriched] = await this.enrichRows([createdRow]);
    return enriched;
  }

  // ─── 2. List Active & Scheduled Advertisements (Public) ─────────────────────

  async findAllActive(query: QueryAdvertisementDto) {
    const client = this.supabaseService.getAdminClient();
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const from = (page - 1) * limit;
    const to = from + limit - 1;
    const nowIso = new Date().toISOString();

    let dbQuery = excludeSoftDeleted(
      client
        .from('advertisements')
        .select('*', { count: 'exact' })
        .eq('is_active', true),
    )
      .or(`start_date.is.null,start_date.lte.${nowIso}`)
      .or(`end_date.is.null,end_date.gte.${nowIso}`);

    if (query.type) {
      dbQuery = dbQuery.eq('type', query.type);
    }

    const { data, error, count } = await dbQuery
      .order('display_order', { ascending: true })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) {
      this.logger.error('Failed to fetch active advertisements', error);
      throw new InternalServerErrorException('Failed to fetch advertisements');
    }

    const total = count ?? 0;
    const enriched = await this.enrichRows((data ?? []) as AdvertisementRow[]);

    return {
      data: enriched,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ─── 3. List All Advertisements (Admin) ─────────────────────────────────────

  async findAllAdmin(query: AdminQueryAdvertisementDto) {
    const client = this.supabaseService.getAdminClient();
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const from = (page - 1) * limit;
    const to = from + limit - 1;
    const isActiveFilter = query.isActive ?? query.is_active;

    let dbQuery = excludeSoftDeleted(
      client.from('advertisements').select('*', { count: 'exact' }),
    );

    if (query.type) {
      dbQuery = dbQuery.eq('type', query.type);
    }
    if (isActiveFilter !== undefined) {
      dbQuery = dbQuery.eq('is_active', isActiveFilter);
    }
    if (query.search && query.search.trim().length > 0) {
      dbQuery = dbQuery.ilike('title', `%${query.search.trim()}%`);
    }

    const { data, error, count } = await dbQuery
      .order('display_order', { ascending: true })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) {
      this.logger.error('Failed to fetch advertisements for admin', error);
      throw new InternalServerErrorException('Failed to fetch advertisements');
    }

    const total = count ?? 0;
    const enriched = await this.enrichRows((data ?? []) as AdvertisementRow[]);

    return {
      data: enriched,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ─── 4. Get Single Advertisement (Public) ───────────────────────────────────

  async findOne(id: string): Promise<FormattedAdvertisement> {
    this.assertUuid(id, 'advertisement id');
    const client = this.supabaseService.getAdminClient();

    const fetchRes = await excludeSoftDeleted(
      client.from('advertisements').select('*').eq('id', id),
    ).single();

    const row = fetchRes.data as AdvertisementRow | null;
    if (fetchRes.error || !row) {
      throw new NotFoundException('Advertisement not found');
    }

    const [enriched] = await this.enrichRows([row]);
    return enriched;
  }

  // ─── 5. Update Advertisement (Admin) ────────────────────────────────────────

  async update(
    id: string,
    dto: UpdateAdvertisementDto,
    file?: Express.Multer.File,
  ): Promise<FormattedAdvertisement> {
    this.assertUuid(id, 'advertisement id');
    const client = this.supabaseService.getAdminClient();

    const fetchRes = await excludeSoftDeleted(
      client.from('advertisements').select('*').eq('id', id),
    ).single();

    const current = fetchRes.data as AdvertisementRow | null;
    if (fetchRes.error || !current) {
      throw new NotFoundException('Advertisement not found');
    }

    const nextType = dto.type ?? current.type;

    const hasProductIdInput =
      dto.productId !== undefined || dto.product_id !== undefined;
    const hasDemandIdInput =
      dto.demandId !== undefined || dto.demand_id !== undefined;

    const inputProductId =
      dto.productId !== undefined ? dto.productId : dto.product_id;
    const inputDemandId =
      dto.demandId !== undefined ? dto.demandId : dto.demand_id;

    let nextProductId: string | null;
    let nextDemandId: string | null;

    if (dto.type && dto.type !== current.type) {
      // Switching target type: clear the old target unless caller explicitly passed a conflicting ID
      nextProductId = hasProductIdInput ? (inputProductId ?? null) : null;
      nextDemandId = hasDemandIdInput ? (inputDemandId ?? null) : null;
    } else {
      nextProductId = hasProductIdInput
        ? (inputProductId ?? null)
        : (current.product_id ?? null);
      nextDemandId = hasDemandIdInput
        ? (inputDemandId ?? null)
        : (current.demand_id ?? null);
    }

    const targetChanged =
      dto.type !== undefined || hasProductIdInput || hasDemandIdInput;

    if (targetChanged) {
      const validated = await this.validateTargetExists(
        nextType,
        nextProductId,
        nextDemandId,
      );
      nextProductId = validated.productId;
      nextDemandId = validated.demandId;
    }

    const hasStartDateInput =
      dto.startDate !== undefined || dto.start_date !== undefined;
    const hasEndDateInput =
      dto.endDate !== undefined || dto.end_date !== undefined;

    const nextStartDate = hasStartDateInput
      ? ((dto.startDate !== undefined ? dto.startDate : dto.start_date) ?? null)
      : (current.start_date ?? null);
    const nextEndDate = hasEndDateInput
      ? ((dto.endDate !== undefined ? dto.endDate : dto.end_date) ?? null)
      : (current.end_date ?? null);

    this.validateDateRange(nextStartDate, nextEndDate);

    const updatePayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (dto.title !== undefined) {
      updatePayload.title = dto.title === null ? null : dto.title.trim();
    }
    if (targetChanged) {
      updatePayload.type = nextType;
      updatePayload.product_id = nextProductId;
      updatePayload.demand_id = nextDemandId;
    }

    const isActiveInput =
      dto.isActive !== undefined ? dto.isActive : dto.is_active;
    if (isActiveInput !== undefined) {
      updatePayload.is_active = isActiveInput;
    }

    const displayOrderInput =
      dto.displayOrder !== undefined ? dto.displayOrder : dto.display_order;
    if (displayOrderInput !== undefined) {
      updatePayload.display_order = displayOrderInput;
    }

    if (hasStartDateInput) {
      updatePayload.start_date = nextStartDate;
    }
    if (hasEndDateInput) {
      updatePayload.end_date = nextEndDate;
    }

    let uploadedBannerUrl: string | null = null;
    const providedBannerUrl = dto.bannerUrl ?? dto.banner_url;

    if (file) {
      uploadedBannerUrl = await this.supabaseService.uploadAdvertisementBanner(
        file,
        id,
      );
      updatePayload.banner_url = uploadedBannerUrl;
    } else if (providedBannerUrl !== undefined) {
      updatePayload.banner_url = providedBannerUrl;
    }

    const updateRes = await excludeSoftDeleted(
      client.from('advertisements').update(updatePayload).eq('id', id),
    )
      .select('*')
      .single();

    const updatedRow = updateRes.data as AdvertisementRow | null;
    if (updateRes.error || !updatedRow) {
      if (uploadedBannerUrl) {
        await this.supabaseService.deleteAdvertisementBanner(uploadedBannerUrl);
      }
      this.logger.error('Failed to update advertisement', updateRes.error);
      throw new InternalServerErrorException('Failed to update advertisement');
    }

    if (
      updatePayload.banner_url &&
      current.banner_url &&
      updatePayload.banner_url !== current.banner_url
    ) {
      await this.supabaseService.deleteAdvertisementBanner(current.banner_url);
    }

    const [enriched] = await this.enrichRows([updatedRow]);
    return enriched;
  }

  // ─── 6. Upload / Replace Banner Image (Admin) ───────────────────────────────

  async uploadBanner(
    id: string,
    file: Express.Multer.File,
  ): Promise<FormattedAdvertisement> {
    this.assertUuid(id, 'advertisement id');
    const client = this.supabaseService.getAdminClient();

    const fetchRes = await excludeSoftDeleted(
      client.from('advertisements').select('*').eq('id', id),
    ).single();

    const current = fetchRes.data as AdvertisementRow | null;
    if (fetchRes.error || !current) {
      throw new NotFoundException('Advertisement not found');
    }

    const newBannerUrl = await this.supabaseService.uploadAdvertisementBanner(
      file,
      id,
    );

    const updateRes = await excludeSoftDeleted(
      client
        .from('advertisements')
        .update({
          banner_url: newBannerUrl,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id),
    )
      .select('*')
      .single();

    const updatedRow = updateRes.data as AdvertisementRow | null;
    if (updateRes.error || !updatedRow) {
      await this.supabaseService.deleteAdvertisementBanner(newBannerUrl);
      this.logger.error(
        'Failed to update advertisement banner',
        updateRes.error,
      );
      throw new InternalServerErrorException(
        'Failed to update advertisement banner',
      );
    }

    if (current.banner_url && current.banner_url !== newBannerUrl) {
      await this.supabaseService.deleteAdvertisementBanner(current.banner_url);
    }

    const [enriched] = await this.enrichRows([updatedRow]);
    return enriched;
  }

  // ─── 7. Soft-Delete Advertisement (Admin) ───────────────────────────────────

  async remove(
    id: string,
    deletedBy?: string,
  ): Promise<{ success: boolean; message: string }> {
    this.assertUuid(id, 'advertisement id');
    const client = this.supabaseService.getAdminClient();

    const fetchRes = await excludeSoftDeleted(
      client.from('advertisements').select('id, banner_url').eq('id', id),
    ).single();

    const existing = fetchRes.data as {
      id: string;
      banner_url?: string | null;
    } | null;
    if (fetchRes.error || !existing) {
      throw new NotFoundException('Advertisement not found');
    }

    // Soft-delete and deactivate while preserving stored banner for restoration
    const { error: deleteError } = await excludeSoftDeleted(
      client
        .from('advertisements')
        .update(
          buildSoftDeletePayload(deletedBy, {
            table: 'advertisements',
            extra: { is_active: false },
          }),
        )
        .eq('id', id),
    );

    if (deleteError) {
      this.logger.error('Failed to delete advertisement', deleteError);
      throw new InternalServerErrorException('Failed to delete advertisement');
    }

    return {
      success: true,
      message: 'Advertisement deleted successfully',
    };
  }
}

import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { extname } from 'path';
import { randomUUID } from 'crypto';
import { wrapSupabaseClientWithSoftDelete } from '../../common/soft-delete/supabase-soft-delete.proxy';

@Injectable()
export class SupabaseService {
  private readonly logger = new Logger(SupabaseService.name);
  private readonly anonClient: SupabaseClient;
  private readonly rawAdminClient: SupabaseClient;
  private readonly adminClient: SupabaseClient;

  constructor() {
    const url = process.env.SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const anonKey = process.env.SUPABASE_ANON_KEY;

    if (!url || !serviceKey) {
      throw new Error(
        'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be defined',
      );
    }

    // a) anonClient: createClient(url, anonKey) — for auth operations
    this.anonClient = createClient(url, anonKey || serviceKey, {
      auth: { autoRefreshToken: true, persistSession: false },
    });

    // b) rawAdminClient: unfiltered service-role client (for admin restore / hard delete)
    this.rawAdminClient = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // c) adminClient: soft-delete-aware service-role client — default for all DB queries
    this.adminClient = wrapSupabaseClientWithSoftDelete(this.rawAdminClient);
  }

  /**
   * Returns the anonymous / public Supabase client.
   * Used for auth operations (e.g. signInWithPassword, signUp, resetPassword).
   */
  getAnonClient(): SupabaseClient {
    return this.anonClient;
  }

  /**
   * Property getter for anon client.
   */
  get anon(): SupabaseClient {
    return this.anonClient;
  }

  /**
   * Returns the service-role (admin) Supabase client.
   * Used for server-side operations: auth.admin.*, storage, direct DB writes.
   */
  getAdminClient(): SupabaseClient {
    return this.adminClient;
  }

  /**
   * Property getter for admin client.
   */
  get admin(): SupabaseClient {
    return this.adminClient;
  }

  /**
   * Returns the unfiltered service-role Supabase client (bypasses soft-delete filters).
   * Use ONLY for admin soft-delete inspection, restoration, and permanent purge operations.
   */
  getRawAdminClient(): SupabaseClient {
    return this.rawAdminClient;
  }

  /**
   * Property getter for unfiltered admin client.
   */
  get rawAdmin(): SupabaseClient {
    return this.rawAdminClient;
  }

  /**
   * Returns a user-scoped Supabase client using the caller's access token.
   * RLS policies and soft-delete filters will be enforced for this client.
   */
  getUserClient(accessToken: string): SupabaseClient {
    const url = process.env.SUPABASE_URL!;
    const anonKey =
      process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY!;

    const rawUserClient = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { autoRefreshToken: false, persistSession: false },
    });

    return wrapSupabaseClientWithSoftDelete(rawUserClient);
  }

  // ─── Storage helpers ──────────────────────────────────────────────────────────

  /** Upload a user avatar to the 'avatars' bucket; returns the public URL. */
  async uploadAvatar(
    userId: string,
    file: Express.Multer.File,
  ): Promise<string> {
    try {
      const fileExt = extname(file.originalname);
      const filePath = `public/${userId}${fileExt}`;

      const { error } = await this.adminClient.storage
        .from('avatars')
        .upload(filePath, file.buffer, {
          contentType: file.mimetype,
          upsert: true,
        });

      if (error) throw error;

      const { data } = this.adminClient.storage
        .from('avatars')
        .getPublicUrl(filePath);

      return data.publicUrl;
    } catch (error) {
      this.logger.error('Avatar upload failed', error);
      throw new InternalServerErrorException('Failed to upload avatar');
    }
  }

  /** Delete a user avatar from the 'avatars' bucket. */
  async deleteAvatar(avatarUrl: string): Promise<void> {
    try {
      const fileName = avatarUrl.split('/').pop();
      if (!fileName) return;
      await this.adminClient.storage
        .from('avatars')
        .remove([`public/${fileName}`]);
    } catch (error) {
      this.logger.warn('Error deleting avatar', error);
    }
  }

  /** Upload a file with custom ID to any Supabase storage bucket; returns the public URL. */
  async uploadFileWithCustomId(
    id: string,
    file: Express.Multer.File,
    bucket: string = 'product-images',
    folder: string = 'products',
  ): Promise<string> {
    try {
      const ext = extname(file.originalname || '');
      const mimeExtMap: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
        'image/svg+xml': '.svg',
      };
      const fileExt = ext || mimeExtMap[file.mimetype] || '.jpg';
      const filePath = `${folder}/${id}-${Date.now()}${fileExt}`;

      let { error } = await this.adminClient.storage
        .from(bucket)
        .upload(filePath, file.buffer, {
          contentType: file.mimetype || 'image/jpeg',
          upsert: true,
        });

      if (
        error &&
        (error.message?.toLowerCase().includes('not found') ||
          (error as any).statusCode === 404 ||
          (error as any).statusCode === '404' ||
          (error as any).status === 404)
      ) {
        try {
          await this.adminClient.storage.createBucket(bucket, {
            public: true,
          });
          const retry = await this.adminClient.storage
            .from(bucket)
            .upload(filePath, file.buffer, {
              contentType: file.mimetype || 'image/jpeg',
              upsert: true,
            });
          error = retry.error;
        } catch (bucketErr) {
          this.logger.warn(`Failed to auto-create ${bucket} bucket`, bucketErr);
        }
      }

      if (error) throw error;

      const { data } = this.adminClient.storage
        .from(bucket)
        .getPublicUrl(filePath);

      return data.publicUrl;
    } catch (error) {
      this.logger.error(`File upload to ${bucket} failed`, error);
      throw new InternalServerErrorException('Failed to upload file');
    }
  }

  /** Upload a single file with auto-generated UUID; returns the public URL. */
  async uploadSingleFile(
    file: Express.Multer.File,
    bucket: string = 'product-images',
    folder: string = 'products',
  ): Promise<string> {
    const fileId = randomUUID();
    return this.uploadFileWithCustomId(fileId, file, bucket, folder);
  }

  /** Upload multiple files in parallel to a Supabase storage bucket; returns list of public URLs. */
  async uploadFiles(
    files: Express.Multer.File[],
    bucket: string = 'product-images',
    folder: string = 'products',
  ): Promise<string[]> {
    if (!files || files.length === 0) {
      return [];
    }
    return Promise.all(
      files.map((file) => this.uploadSingleFile(file, bucket, folder)),
    );
  }

  /** Upload a product image to the 'product-images' bucket; returns the public URL. */
  async uploadProductImage(
    productId: string,
    file: Express.Multer.File,
  ): Promise<string> {
    return this.uploadFileWithCustomId(
      productId,
      file,
      'product-images',
      'products',
    );
  }

  /** Delete a product image from the 'product-images' bucket. */
  async deleteProductImage(imageUrl: string): Promise<void> {
    try {
      const pathParts = imageUrl.split('product-images/');
      const filePath = pathParts[1] || imageUrl.split('/').pop();
      if (!filePath) return;
      await this.adminClient.storage.from('product-images').remove([filePath]);
    } catch (error) {
      this.logger.warn('Error deleting product image', error);
    }
  }

  /** Upload a demand image to the 'demand-images' (or 'product-images') bucket; returns public URL. */
  async uploadDemandImage(
    demandId: string,
    file: Express.Multer.File,
  ): Promise<string> {
    try {
      const fileExt = extname(file.originalname);
      const filePath = `demands/${demandId}-${Date.now()}${fileExt}`;

      let { error } = await this.adminClient.storage
        .from('demand-images')
        .upload(filePath, file.buffer, {
          contentType: file.mimetype,
          upsert: true,
        });

      let bucket = 'demand-images';
      if (error) {
        // Fallback to 'product-images' if 'demand-images' bucket does not exist
        const fb = await this.adminClient.storage
          .from('product-images')
          .upload(filePath, file.buffer, {
            contentType: file.mimetype,
            upsert: true,
          });
        if (!fb.error) {
          bucket = 'product-images';
          error = null;
        }
      }

      if (error) throw error;

      const { data } = this.adminClient.storage
        .from(bucket)
        .getPublicUrl(filePath);

      return data.publicUrl;
    } catch (error) {
      this.logger.error('Demand image upload failed', error);
      throw new InternalServerErrorException('Failed to upload demand image');
    }
  }

  /** Upload an advertisement banner to the 'advertisement-banners' bucket; returns public URL. */
  async uploadAdvertisementBanner(
    file: Express.Multer.File,
    adId?: string,
  ): Promise<string> {
    return this.uploadFileWithCustomId(
      adId || randomUUID(),
      file,
      'advertisement-banners',
      'banners',
    );
  }

  /** Delete an advertisement banner from Supabase storage (best-effort). */
  async deleteAdvertisementBanner(bannerUrl: string): Promise<void> {
    try {
      const marker = '/object/public/';
      const idx = bannerUrl.indexOf(marker);
      if (idx === -1) return;
      const afterPublic = bannerUrl.slice(idx + marker.length);
      const slashIdx = afterPublic.indexOf('/');
      if (slashIdx === -1) return;
      const bucket = afterPublic.slice(0, slashIdx);
      const filePath = afterPublic.slice(slashIdx + 1);
      if (!bucket || !filePath) return;
      await this.adminClient.storage.from(bucket).remove([filePath]);
    } catch (error) {
      this.logger.warn('Error deleting advertisement banner', error);
    }
  }
}

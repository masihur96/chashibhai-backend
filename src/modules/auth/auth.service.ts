import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SupabaseService } from '../supabase/supabase.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import {
  LoginOrRegisterDto,
  RegistrationRole,
} from './dto/login-or-register.dto';
import { OtpSendDto } from './dto/otp-send.dto';
import { OtpVerifyDto } from './dto/otp-verify.dto';
import { RefreshDto } from './dto/refresh.dto';
import { KycDto } from './dto/kyc.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { excludeSoftDeleted } from '../../common/soft-delete/soft-delete.helper';

interface AuthUserRecord {
  id: string;
  phone?: string;
  email?: string;
}

interface AccountLookupResult {
  exists: boolean;
  passwordValid: boolean;
  authUser: AuthUserRecord | null;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly inFlightPhoneLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  // ─── Helpers ────────────────────────────────────────────────────────────────

  /** Normalize a Bangladeshi phone number to E.164 format (+880XXXXXXXXXX) */
  private normalizePhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    if (digits.startsWith('880')) return `+${digits}`;
    if (digits.startsWith('0')) return `+88${digits}`;
    return `+88${digits}`;
  }

  /** Produce canonical phone variants so DB lookups match 017..., 88017..., and +88017... */
  private getPhoneVariants(phone: string): string[] {
    const trimmed = phone.trim();
    const digits = trimmed.replace(/\D/g, '');
    let local = digits;
    if (digits.startsWith('880') && digits.length >= 13) {
      local = digits.slice(2);
    }
    const withCountry = local.startsWith('880') ? local : `88${local}`;
    const withPlus = `+${withCountry}`;
    return Array.from(
      new Set([trimmed, local, digits, withCountry, withPlus].filter(Boolean)),
    );
  }

  /** Serialize concurrent registration attempts for the same phone number */
  private async withPhoneLock<T>(
    normalizedPhone: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previous =
      this.inFlightPhoneLocks.get(normalizedPhone) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const currentGate = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const chain = previous.then(
      () => currentGate,
      () => currentGate,
    );
    this.inFlightPhoneLocks.set(normalizedPhone, chain);

    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      releaseCurrent();
      if (this.inFlightPhoneLocks.get(normalizedPhone) === chain) {
        this.inFlightPhoneLocks.delete(normalizedPhone);
      }
    }
  }

  private isDuplicatePhoneError(error: any): boolean {
    if (!error) return false;
    const msg = String(error.message ?? '').toLowerCase();
    const code = String(error.code ?? '');
    const status = Number(error.status ?? 0);
    return (
      code === '23505' ||
      code === 'phone_exists' ||
      code === 'user_already_exists' ||
      status === 422 ||
      msg.includes('already registered') ||
      msg.includes('already been registered') ||
      msg.includes('already exists') ||
      msg.includes('duplicate')
    );
  }

  private throwDuplicatePhoneError(asConflict: boolean): never {
    if (asConflict) {
      throw new ConflictException({
        message: 'Phone number is already registered',
        code: 'PHONE_ALREADY_EXISTS',
      });
    }
    throw new BadRequestException('Phone number is already registered');
  }

  /** Build a pair of access + refresh tokens from a Supabase user record */
  private buildTokens(supabaseUser: AuthUserRecord, role: string) {
    const payload = {
      sub: supabaseUser.id,
      phone: supabaseUser.phone,
      email: supabaseUser.email,
      role,
    };
    const accessToken = this.jwtService.sign(payload, { expiresIn: '15m' });
    const refreshToken = this.jwtService.sign(payload, { expiresIn: '7d' });
    return { accessToken, refreshToken };
  }

  /**
   * Look up whether a phone number already exists in auth.users / profiles / users,
   * and verify the password when an auth account exists.
   */
  private async lookupExistingAuthAccount(
    phoneVariants: string[],
    normalizedPhone: string,
    password: string,
  ): Promise<AccountLookupResult> {
    const client = this.supabaseService.getAdminClient();

    const authUsers = await this.prisma.$queryRaw<
      Array<{
        id: string;
        phone: string | null;
        email: string | null;
        is_valid: boolean | null;
      }>
    >`
      SELECT id, phone, email, (encrypted_password IS NOT NULL AND encrypted_password = crypt(${password}, encrypted_password)) AS is_valid
      FROM auth.users
      WHERE phone = ANY(${phoneVariants}::text[])
      LIMIT 1;
    `;

    if (authUsers.length > 0) {
      const found = authUsers[0];
      let passwordValid = found.is_valid === true;

      // Fallback check via Supabase Auth in case of non-bcrypt password hash
      if (!passwordValid) {
        const signInPhone = found.phone
          ? found.phone.startsWith('+')
            ? found.phone
            : `+${found.phone}`
          : normalizedPhone;
        const { data, error } = await client.auth.signInWithPassword({
          phone: signInPhone,
          password,
        });
        if (!error && data?.user) {
          passwordValid = true;
        }
      }

      return {
        exists: true,
        passwordValid,
        authUser: {
          id: found.id,
          phone: found.phone ?? normalizedPhone,
          email: found.email ?? '',
        },
      };
    }

    // Cross-check profiles and users tables to prevent orphaned/duplicate registrations
    const [{ data: existingProfiles }, existingPrismaUser] = await Promise.all([
      client.from('profiles').select('id, phone').in('phone', phoneVariants).limit(1),
      this.prisma.user.findFirst({
        where: { phone: { in: phoneVariants } },
        select: { id: true, phone: true },
      }),
    ]);

    if ((existingProfiles && existingProfiles.length > 0) || existingPrismaUser) {
      const { data, error } = await client.auth.signInWithPassword({
        phone: normalizedPhone,
        password,
      });
      if (!error && data?.user) {
        return {
          exists: true,
          passwordValid: true,
          authUser: {
            id: data.user.id,
            phone: data.user.phone ?? normalizedPhone,
            email: data.user.email ?? '',
          },
        };
      }
      return {
        exists: true,
        passwordValid: false,
        authUser: null,
      };
    }

    return {
      exists: false,
      passwordValid: false,
      authUser: null,
    };
  }

  private async fetchProfileForAuth(userId: string) {
    const client = this.supabaseService.getAdminClient();
    const { data: profile, error: profileError } = await excludeSoftDeleted(
      client
        .from('profiles')
        .select(
          'id, name, phone, role, is_verified, is_banned, nid_verified, wallet_balance, avatar_url',
        )
        .eq('id', userId),
    ).single();

    if (profileError || !profile) {
      throw new UnauthorizedException({
        message: 'User profile not found',
        code: 'USER_PROFILE_NOT_FOUND',
      });
    }

    if (profile.is_banned) {
      throw new UnauthorizedException({
        message: 'Your account has been suspended. Please contact support.',
        code: 'ACCOUNT_SUSPENDED',
      });
    }

    return profile;
  }

  private async createUserAccount(params: {
    name: string;
    normalizedPhone: string;
    password: string;
    role: string;
    duplicateAsConflict: boolean;
  }) {
    const client = this.supabaseService.getAdminClient();

    // 1. Create the Supabase Auth user (Supabase hashes the password via bcrypt)
    const { data: authData, error: signUpError } =
      await client.auth.admin.createUser({
        phone: params.normalizedPhone,
        password: params.password,
        phone_confirm: false, // OTP verification required separately
        user_metadata: { name: params.name, role: params.role },
      });

    if (signUpError || !authData?.user) {
      if (this.isDuplicatePhoneError(signUpError)) {
        this.throwDuplicatePhoneError(params.duplicateAsConflict);
      }
      this.logger.error('Supabase register error', signUpError);
      throw new InternalServerErrorException('Registration failed');
    }

    const userId = authData.user.id;
    const profileRole = params.role.toLowerCase();

    // 2. Insert extended profile row
    const { error: profileError } = await client.from('profiles').insert({
      id: userId,
      name: params.name,
      phone: params.normalizedPhone,
      role: profileRole,
    });

    if (profileError) {
      // Rollback: delete the auth user so the data stays consistent
      await client.auth.admin.deleteUser(userId).catch((err) => {
        this.logger.warn(`Rollback deleteUser failed for ${userId}`, err);
      });
      if (this.isDuplicatePhoneError(profileError)) {
        this.throwDuplicatePhoneError(params.duplicateAsConflict);
      }
      this.logger.error(
        'Profile insert error: ' + JSON.stringify(profileError),
      );
      throw new InternalServerErrorException('Failed to create user profile');
    }

    // 3. Sync to users table for Prisma compatibility
    await client.from('users').upsert(
      {
        id: userId,
        name: params.name,
        phone: params.normalizedPhone,
        role: params.role,
        status: 'PENDING',
        deleted_at: null,
        deleted_by: null,
      },
      { onConflict: 'id' },
    );

    return {
      userId,
      authUser: {
        id: userId,
        phone: authData.user.phone ?? params.normalizedPhone,
        email: authData.user.email ?? '',
      } as AuthUserRecord,
      profileRole,
    };
  }

  // ─── Unified Login or Register ───────────────────────────────────────────────

  async loginOrRegister(dto: LoginOrRegisterDto): Promise<{
    statusCode: number;
    body: Record<string, any>;
  }> {
    const trimmedName = dto.name?.trim();
    const hasName = Boolean(trimmedName);
    const hasRole = Boolean(dto.role);

    if (hasName !== hasRole) {
      throw new BadRequestException(
        'Both name and role (FARMER or BUYER) are required to complete registration',
      );
    }

    const isRegistrationSubmission = hasName && hasRole;
    if (
      isRegistrationSubmission &&
      dto.role !== RegistrationRole.FARMER &&
      dto.role !== RegistrationRole.BUYER
    ) {
      throw new BadRequestException('role must be either FARMER or BUYER');
    }

    const normalizedPhone = this.normalizePhone(dto.phone);
    const phoneVariants = this.getPhoneVariants(dto.phone);

    const existing = await this.lookupExistingAuthAccount(
      phoneVariants,
      normalizedPhone,
      dto.password,
    );

    // Case A: Existing User
    if (existing.exists) {
      if (isRegistrationSubmission) {
        this.throwDuplicatePhoneError(true);
      }

      if (!existing.passwordValid || !existing.authUser) {
        throw new UnauthorizedException({
          message: 'Invalid phone number or password',
          code: 'INVALID_CREDENTIALS',
        });
      }

      const profile = await this.fetchProfileForAuth(existing.authUser.id);
      const { accessToken, refreshToken } = this.buildTokens(
        existing.authUser,
        profile.role,
      );

      return {
        statusCode: HttpStatus.OK,
        body: {
          success: true,
          data: {
            status: 'LOGIN_SUCCESS',
            requiresRegistration: false,
            accessToken,
            refreshToken,
            user: {
              id: profile.id,
              name: profile.name,
              phone:
                profile.phone ?? existing.authUser.phone ?? normalizedPhone,
              role: profile.role,
              isVerified: Boolean(profile.is_verified),
              nidVerified: Boolean(profile.nid_verified),
              walletBalance: Number(profile.wallet_balance ?? 0),
              avatarUrl: profile.avatar_url ?? null,
            },
          },
        },
      };
    }

    // Case B1: New User — initial check (do NOT create an account yet)
    if (!isRegistrationSubmission) {
      return {
        statusCode: HttpStatus.OK,
        body: {
          success: true,
          data: {
            status: 'REGISTRATION_REQUIRED',
            requiresRegistration: true,
            phone: dto.phone.trim(),
            message: 'Account not found. Please complete registration.',
          },
        },
      };
    }

    // Case B2: New User — registration completion (locked per phone against concurrent requests)
    return this.withPhoneLock(normalizedPhone, async () => {
      const recheck = await this.lookupExistingAuthAccount(
        phoneVariants,
        normalizedPhone,
        dto.password,
      );
      if (recheck.exists) {
        this.throwDuplicatePhoneError(true);
      }

      const created = await this.createUserAccount({
        name: trimmedName!,
        normalizedPhone,
        password: dto.password,
        role: dto.role!,
        duplicateAsConflict: true,
      });

      const { accessToken, refreshToken } = this.buildTokens(
        created.authUser,
        created.profileRole,
      );

      return {
        statusCode: HttpStatus.CREATED,
        body: {
          success: true,
          data: {
            status: 'REGISTRATION_SUCCESS',
            requiresRegistration: false,
            accessToken,
            refreshToken,
            user: {
              id: created.userId,
              name: trimmedName!,
              phone: normalizedPhone,
              role: created.profileRole,
              isVerified: false,
              nidVerified: false,
              walletBalance: 0,
              avatarUrl: null,
            },
          },
        },
      };
    });
  }

  // ─── Register ────────────────────────────────────────────────────────────────

  async register(dto: RegisterDto) {
    const normalizedPhone = this.normalizePhone(dto.phone);
    const phoneVariants = this.getPhoneVariants(dto.phone);

    return this.withPhoneLock(normalizedPhone, async () => {
      const existing = await this.lookupExistingAuthAccount(
        phoneVariants,
        normalizedPhone,
        dto.password,
      );
      if (existing.exists) {
        this.throwDuplicatePhoneError(false);
      }

      const created = await this.createUserAccount({
        name: dto.name.trim(),
        normalizedPhone,
        password: dto.password,
        role: dto.role,
        duplicateAsConflict: false,
      });

      const { accessToken, refreshToken } = this.buildTokens(
        created.authUser,
        dto.role,
      );

      return {
        success: true,
        data: {
          accessToken,
          refreshToken,
          user: {
            id: created.userId,
            name: dto.name.trim(),
            role: dto.role,
            isVerified: false,
          },
        },
      };
    });
  }

  // ─── Login ───────────────────────────────────────────────────────────────────

  async login(dto: LoginDto) {
    const normalizedPhone = this.normalizePhone(dto.phone);
    const phoneVariants = this.getPhoneVariants(dto.phone);

    const existing = await this.lookupExistingAuthAccount(
      phoneVariants,
      normalizedPhone,
      dto.password,
    );

    if (!existing.exists || !existing.passwordValid || !existing.authUser) {
      throw new UnauthorizedException('Invalid phone number or password');
    }

    const profile = await this.fetchProfileForAuth(existing.authUser.id);
    const { accessToken, refreshToken } = this.buildTokens(
      existing.authUser,
      profile.role,
    );

    return {
      success: true,
      data: {
        accessToken,
        refreshToken,
        user: {
          id: profile.id,
          name: profile.name,
          role: profile.role,
          isVerified: profile.is_verified,
          nidVerified: profile.nid_verified,
          walletBalance: profile.wallet_balance,
          avatarUrl: profile.avatar_url,
        },
      },
    };
  }

  // ─── OTP ─────────────────────────────────────────────────────────────────────

  async sendOtp(dto: OtpSendDto) {
    const phone = this.normalizePhone(dto.phone);
    const client = this.supabaseService.getAdminClient();

    const { error } = await client.auth.signInWithOtp({ phone });

    if (error) {
      this.logger.error('OTP send error', error);
      throw new BadRequestException(error.message ?? 'Failed to send OTP');
    }

    return { success: true, message: `OTP sent to ${dto.phone}` };
  }

  async verifyOtp(dto: OtpVerifyDto) {
    const phone = this.normalizePhone(dto.phone);
    const client = this.supabaseService.getAdminClient();

    const { data, error } = await client.auth.verifyOtp({
      phone,
      token: dto.otp,
      type: 'sms',
    });

    if (error || !data.user) {
      throw new UnauthorizedException('Invalid or expired OTP');
    }

    // Mark the phone as confirmed in the profile
    await client
      .from('profiles')
      .update({ is_verified: true })
      .eq('id', data.user.id);

    // Fetch profile for role
    const { data: profile } = await client
      .from('profiles')
      .select('role, name, is_verified')
      .eq('id', data.user.id)
      .single();

    const { accessToken, refreshToken } = this.buildTokens(
      data.user,
      profile?.role ?? 'buyer',
    );

    return {
      success: true,
      data: {
        accessToken,
        refreshToken,
        user: {
          id: data.user.id,
          name: profile?.name,
          role: profile?.role,
          isVerified: profile?.is_verified,
        },
      },
    };
  }

  // ─── KYC ─────────────────────────────────────────────────────────────────────

  async submitKyc(
    userId: string,
    dto: KycDto,
    nidFront: Express.Multer.File,
    nidBack: Express.Multer.File,
  ) {
    const client = this.supabaseService.getAdminClient();
    const bucket = 'kyc-docs';
    const timestamp = Date.now();

    // Upload NID front
    const frontPath = `${userId}/nid-front-${timestamp}${this.ext(nidFront)}`;
    const { error: frontError } = await client.storage
      .from(bucket)
      .upload(frontPath, nidFront.buffer, {
        contentType: nidFront.mimetype,
        upsert: true,
      });
    if (frontError) {
      this.logger.error('KYC front upload error', frontError);
      throw new InternalServerErrorException(
        'Failed to upload NID front image',
      );
    }

    // Upload NID back
    const backPath = `${userId}/nid-back-${timestamp}${this.ext(nidBack)}`;
    const { error: backError } = await client.storage
      .from(bucket)
      .upload(backPath, nidBack.buffer, {
        contentType: nidBack.mimetype,
        upsert: true,
      });
    if (backError) {
      this.logger.error('KYC back upload error', backError);
      throw new InternalServerErrorException('Failed to upload NID back image');
    }

    // Build signed/public URLs
    const frontUrl = client.storage.from(bucket).getPublicUrl(frontPath)
      .data.publicUrl;
    const backUrl = client.storage.from(bucket).getPublicUrl(backPath)
      .data.publicUrl;

    // Persist in profiles table
    const { error: updateError } = await client
      .from('profiles')
      .update({
        nid_number: dto.nidNumber,
        nid_front_url: frontUrl,
        nid_back_url: backUrl,
        nid_verified: false, // admin reviews manually
      })
      .eq('id', userId);

    if (updateError) {
      this.logger.error('KYC profile update error', updateError);
      throw new InternalServerErrorException('Failed to save KYC data');
    }

    return {
      success: true,
      message: 'KYC documents submitted. Verification in progress.',
    };
  }

  // ─── Refresh Token ────────────────────────────────────────────────────────────

  async refresh(dto: RefreshDto) {
    let payload: any;
    try {
      payload = this.jwtService.verify(dto.refreshToken, {
        secret: process.env.SUPABASE_JWT_SECRET,
      });
    } catch {
      throw new UnauthorizedException(
        'Invalid or expired refresh token. Please login again.',
      );
    }

    const newPayload = {
      sub: payload.sub,
      phone: payload.phone,
      email: payload.email,
      role: payload.role,
    };

    return {
      success: true,
      data: {
        accessToken: this.jwtService.sign(newPayload, { expiresIn: '15m' }),
        refreshToken: this.jwtService.sign(newPayload, { expiresIn: '7d' }),
      },
    };
  }

  // ─── Logout ───────────────────────────────────────────────────────────────────

  async logout(accessToken: string) {
    // Supabase admin can revoke sessions; for JWT-only setups this is a no-op
    // but we still call signOut on a user-scoped client if the token is valid.
    const client = this.supabaseService.getUserClient(accessToken);
    await client.auth.signOut();
    return { success: true, message: 'Logged out successfully' };
  }

  // ─── Private util ─────────────────────────────────────────────────────────────

  private ext(file: Express.Multer.File): string {
    const parts = file.originalname.split('.');
    return parts.length > 1 ? `.${parts.pop()}` : '';
  }
}

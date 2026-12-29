import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFiles,
  BadRequestException,
  UnauthorizedException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiConsumes,
  ApiBody,
  ApiParam,
} from '@nestjs/swagger';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Role } from '@prisma/client';
import { AdvertisementsService } from './advertisements.service';
import {
  AdvertisementType,
  CreateAdvertisementDto,
  UpdateAdvertisementDto,
  QueryAdvertisementDto,
  AdminQueryAdvertisementDto,
} from './dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

const BANNER_UPLOAD_FIELDS = [
  { name: 'file', maxCount: 1 },
  { name: 'banner', maxCount: 1 },
];

const BANNER_UPLOAD_OPTIONS = {
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (
    _req: unknown,
    file: Express.Multer.File,
    cb: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    if (!file.mimetype.match(/\/(jpg|jpeg|png|webp|gif)$/i)) {
      return cb(
        new BadRequestException(
          'Only image files (jpg, jpeg, png, webp, gif) are allowed!',
        ),
        false,
      );
    }
    cb(null, true);
  },
};

type BannerUploadFiles = {
  file?: Express.Multer.File[];
  banner?: Express.Multer.File[];
};

interface AuthenticatedUser {
  supabaseId?: string;
  sub?: string;
  id?: string;
  role?: string;
}

@ApiTags('Advertisements')
@Controller('advertisements')
export class AdvertisementsController {
  constructor(private readonly advertisementsService: AdvertisementsService) {}

  private extractUser(user?: AuthenticatedUser): {
    userId: string;
    role?: string;
  } {
    const userId = user?.supabaseId || user?.sub || user?.id;
    if (!userId) {
      throw new UnauthorizedException('User identifier not found in token');
    }
    return { userId, role: user?.role };
  }

  private extractBannerFile(
    files?: BannerUploadFiles,
  ): Express.Multer.File | undefined {
    return files?.banner?.[0] ?? files?.file?.[0];
  }

  // ─── 1. POST / (Upload & create advertisement banner, Role: Admin) ──────────

  @Post()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary:
      'Create an advertisement banner linked to a product or demand (Admin only)',
  })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['type'],
      properties: {
        banner: {
          type: 'string',
          format: 'binary',
          description: 'Banner image file (field name "banner" or "file")',
        },
        bannerUrl: {
          type: 'string',
          description:
            'Pre-uploaded banner image URL (required if no file is uploaded)',
        },
        title: {
          type: 'string',
          example: 'Fresh Boro Rice Offer',
        },
        type: {
          type: 'string',
          enum: [AdvertisementType.PRODUCT, AdvertisementType.DEMAND],
          example: AdvertisementType.PRODUCT,
        },
        productId: {
          type: 'string',
          format: 'uuid',
          description: 'Required when type is "product"',
        },
        demandId: {
          type: 'string',
          format: 'uuid',
          description: 'Required when type is "demand"',
        },
        isActive: {
          type: 'boolean',
          default: true,
        },
        displayOrder: {
          type: 'integer',
          default: 0,
        },
        startDate: {
          type: 'string',
          format: 'date-time',
        },
        endDate: {
          type: 'string',
          format: 'date-time',
        },
      },
    },
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Advertisement banner created successfully.',
  })
  @UseInterceptors(
    FileFieldsInterceptor(BANNER_UPLOAD_FIELDS, BANNER_UPLOAD_OPTIONS),
  )
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateAdvertisementDto,
    @UploadedFiles() files?: BannerUploadFiles,
  ) {
    const { userId } = this.extractUser(user);
    const file = this.extractBannerFile(files);
    const ad = await this.advertisementsService.create(userId, dto, file);
    return {
      success: true,
      data: ad,
    };
  }

  // ─── 2. GET / (List active & scheduled banners, Public) ─────────────────────

  @Get()
  @ApiOperation({
    summary:
      'List all active and currently scheduled advertisement banners (Public)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Paginated list of active advertisement banners.',
  })
  async findAll(@Query() query: QueryAdvertisementDto) {
    const result = await this.advertisementsService.findAllActive(query);
    return {
      success: true,
      ...result,
    };
  }

  // ─── 3. GET /admin (List all banners for management, Role: Admin) ───────────

  @Get('admin')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary:
      'List all advertisement banners including inactive and scheduled (Admin only)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Paginated list of all advertisement banners.',
  })
  async findAllAdmin(@Query() query: AdminQueryAdvertisementDto) {
    const result = await this.advertisementsService.findAllAdmin(query);
    return {
      success: true,
      ...result,
    };
  }

  // ─── 4. GET /:id (Get single advertisement banner, Public) ──────────────────

  @Get(':id')
  @ApiOperation({ summary: 'Get advertisement banner details by ID (Public)' })
  @ApiParam({ name: 'id', description: 'Advertisement UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Advertisement banner details returned successfully.',
  })
  async findOne(@Param('id') id: string) {
    const ad = await this.advertisementsService.findOne(id);
    return {
      success: true,
      data: ad,
    };
  }

  // ─── 5. PATCH /:id (Update advertisement banner, Role: Admin) ───────────────

  @Patch(':id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Update advertisement banner details or image (Admin only)',
  })
  @ApiParam({ name: 'id', description: 'Advertisement UUID' })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Advertisement banner updated successfully.',
  })
  @UseInterceptors(
    FileFieldsInterceptor(BANNER_UPLOAD_FIELDS, BANNER_UPLOAD_OPTIONS),
  )
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateAdvertisementDto,
    @UploadedFiles() files?: BannerUploadFiles,
  ) {
    const file = this.extractBannerFile(files);
    const updated = await this.advertisementsService.update(id, dto, file);
    return {
      success: true,
      data: updated,
    };
  }

  // ─── 6. POST /:id/banner (Replace banner image, Role: Admin) ────────────────

  @Post(':id/banner')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Upload or replace banner image for an advertisement (Admin only)',
  })
  @ApiParam({ name: 'id', description: 'Advertisement UUID' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        banner: {
          type: 'string',
          format: 'binary',
          description: 'Banner image file (field name "banner" or "file")',
        },
      },
    },
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Advertisement banner image updated successfully.',
  })
  @UseInterceptors(
    FileFieldsInterceptor(BANNER_UPLOAD_FIELDS, BANNER_UPLOAD_OPTIONS),
  )
  async uploadBanner(
    @Param('id') id: string,
    @UploadedFiles() files?: BannerUploadFiles,
  ) {
    const file = this.extractBannerFile(files);
    if (!file) {
      throw new BadRequestException('Banner image file is required');
    }
    const updated = await this.advertisementsService.uploadBanner(id, file);
    return {
      success: true,
      message: 'Advertisement banner uploaded successfully',
      data: updated,
    };
  }

  // ─── 7. DELETE /:id (Delete advertisement banner, Role: Admin) ──────────────

  @Delete(':id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Soft-delete an advertisement banner (Admin only)' })
  @ApiParam({ name: 'id', description: 'Advertisement UUID' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Advertisement banner deleted successfully.',
  })
  async remove(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const adminId = user?.supabaseId || user?.sub || user?.id;
    return adminId
      ? this.advertisementsService.remove(id, adminId)
      : this.advertisementsService.remove(id);
  }
}

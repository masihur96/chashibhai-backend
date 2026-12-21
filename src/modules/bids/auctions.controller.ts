import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { BidsService } from './bids.service';
import { CreateBidDto } from './dto/create-bid.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Role } from '@prisma/client';

@ApiTags('Auctions')
@Controller('auctions')
export class AuctionsController {
  constructor(private readonly bidsService: BidsService) {}

  private extractUser(user: any): { userId: string; role?: string } {
    const userId = user?.supabaseId || user?.sub || user?.id;
    if (!userId) {
      throw new UnauthorizedException('User identifier not found in token');
    }
    return { userId, role: user?.role };
  }

  @Post(':id/bids')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.BUYER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Place or increase an auction bid (reserves buyer available wallet balance)',
  })
  @ApiParam({ name: 'id', description: 'Auction Product UUID' })
  @ApiResponse({ status: 201, description: 'Bid placed and funds reserved.' })
  async placeBid(
    @Param('id') productId: string,
    @CurrentUser() user: any,
    @Body() dto: CreateBidDto,
  ) {
    const { userId } = this.extractUser(user);
    const bid = await this.bidsService.placeBid(buyerIdOrSelf(userId), {
      ...dto,
      productId,
    });
    return {
      success: true,
      data: bid,
    };
  }

  @Get(':id/bids')
  @ApiOperation({
    summary: 'Get all bids for an auction sorted by amount descending',
  })
  @ApiParam({ name: 'id', description: 'Auction Product UUID' })
  @ApiResponse({ status: 200, description: 'List of auction bids.' })
  async getBids(@Param('id') productId: string) {
    const bids = await this.bidsService.getBidsForProduct(productId);
    return {
      success: true,
      data: bids,
    };
  }

  @Post(':id/close')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary:
      'Close auction: convert winner reservation to escrow, release losing bidders, and create order',
  })
  @ApiParam({ name: 'id', description: 'Auction Product UUID' })
  @ApiResponse({ status: 200, description: 'Auction closed and settled.' })
  async closeAuction(@Param('id') productId: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const result = await this.bidsService.closeAuction(productId, userId, role);
    return {
      success: true,
      data: result,
    };
  }

  @Post(':id/cancel')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.FARMER, Role.ADMIN)
  @ApiOperation({
    summary: 'Cancel auction and release all active bid reservations',
  })
  @ApiParam({ name: 'id', description: 'Auction Product UUID' })
  @ApiResponse({ status: 200, description: 'Auction cancelled.' })
  async cancelAuction(
    @Param('id') productId: string,
    @CurrentUser() user: any,
  ) {
    const { userId, role } = this.extractUser(user);
    return this.bidsService.cancelAuction(productId, userId, role);
  }

  @Post(':id/bids/cancel')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.BUYER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Cancel own active bid (when allowed by policy) and return reserved amount to available wallet balance',
  })
  @ApiParam({ name: 'id', description: 'Auction Product UUID' })
  @ApiResponse({ status: 200, description: 'Bid cancelled and reservation released.' })
  async cancelBid(@Param('id') productId: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    return this.bidsService.cancelBid(productId, userId, role);
  }
}

function buyerIdOrSelf(userId: string): string {
  return userId;
}

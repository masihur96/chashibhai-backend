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
  UnauthorizedException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { OrdersService } from './orders.service';
import { QueryOrderDto } from './dto/query-order.dto';
import { InvoiceDto } from './dto/invoice.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrderParticipantGuard } from './guards/order-participant.guard';
import { Role } from '@prisma/client';

@ApiTags('Orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  private extractUser(user: any): { userId: string; role?: string } {
    const userId = user?.supabaseId || user?.sub || user?.id;
    if (!userId) {
      throw new UnauthorizedException('User identifier not found in token');
    }
    return { userId, role: user?.role };
  }

  // ─── 1. POST / (Create & Confirm Direct Order, Buyer Only) ─────────────────

  @Post()
  @UseGuards(RolesGuard)
  @Roles(Role.BUYER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Create and confirm a direct product order: deducts from buyer wallet and locks in escrow',
  })
  @ApiResponse({
    status: 201,
    description: 'Order created, confirmed, and escrow locked.',
  })
  async create(@CurrentUser() user: any, @Body() dto: CreateOrderDto) {
    const { userId } = this.extractUser(user);
    const order = await this.ordersService.createDirectOrder(userId, dto);
    return {
      success: true,
      data: order,
    };
  }

  // ─── 1b. GET /my (List Own Orders, Role: Any) ───────────────────────────────

  @Get('my')
  @ApiOperation({
    summary:
      'List own orders where authenticated user is the buyer or the farmer',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of user orders.',
  })
  async getMyOrders(@CurrentUser() user: any, @Query() query: QueryOrderDto) {
    const { userId } = this.extractUser(user);
    const result = await this.ordersService.findMyOrders(userId, query);
    return {
      success: true,
      ...result,
    };
  }

  // ─── 2. GET /:id/invoice (Generate Invoice Data, Participant Only) ──────────

  @Get(':id/invoice')
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary:
      'Generate structured invoice data for an order (buyer and farmer only)',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Structured invoice data.',
    type: InvoiceDto,
  })
  async getInvoice(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const invoice = await this.ordersService.generateInvoice(id, userId, role);
    return {
      success: true,
      data: invoice,
    };
  }

  // ─── 3. GET /:id (Order Details, Participant Only) ──────────────────────────

  @Get(':id')
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary: 'Get order details by order ID (participant only)',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Order details returned successfully.',
  })
  async findOne(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const order = await this.ordersService.findOne(id, userId, role);
    return {
      success: true,
      data: order,
    };
  }

  // ─── 3b. PATCH/POST /:id/confirm (Deprecated — Direct Orders Start Confirmed) ─

  @Patch(':id/confirm')
  @UseGuards(RolesGuard, OrderParticipantGuard)
  @Roles(Role.BUYER, Role.ADMIN)
  @ApiOperation({
    deprecated: true,
    summary:
      'Deprecated: Orders start as confirmed with escrow locked. Rejects already confirmed or non-pending orders with 400.',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 400,
    description: 'Order is already confirmed or cannot be confirmed.',
  })
  async confirmPatch(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const order = await this.ordersService.confirmOrder(id, userId, role);
    return {
      success: true,
      data: order,
    };
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard, OrderParticipantGuard)
  @Roles(Role.BUYER, Role.ADMIN)
  @ApiOperation({
    deprecated: true,
    summary:
      'Deprecated (POST alias): Orders start as confirmed with escrow locked.',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 400,
    description: 'Order is already confirmed or cannot be confirmed.',
  })
  async confirmPost(@Param('id') id: string, @CurrentUser() user: any) {
    return this.confirmPatch(id, user);
  }

  // ─── 4. PATCH /:id/dispatch (Mark as Dispatched, Farmer Only) ───────────────

  @Patch(':id/dispatch')
  @UseGuards(RolesGuard, OrderParticipantGuard)
  @Roles(Role.FARMER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Mark order as dispatched; sends push notification to buyer (Farmer only)',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Order marked as dispatched.',
  })
  async dispatch(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const order = await this.ordersService.dispatch(id, userId, role);
    return {
      success: true,
      data: order,
    };
  }

  // ─── 5. PATCH /:id/deliver (Confirm Delivery + Release Escrow, Buyer Only) ──

  @Patch(':id/deliver')
  @UseGuards(RolesGuard, OrderParticipantGuard)
  @Roles(Role.BUYER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Confirm delivery: releases escrow to farmer wallet after deducting commission (Buyer only)',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Delivery confirmed and escrow released.',
  })
  async deliver(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const order = await this.ordersService.deliver(id, userId, role);
    return {
      success: true,
      data: order,
    };
  }

  @Post(':id/confirm-delivery')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard, OrderParticipantGuard)
  @Roles(Role.BUYER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Confirm delivery (POST alias): verifies escrow is locked, deducts commission, credits farmer wallet, and marks order completed',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Delivery confirmed and escrow released.',
  })
  async confirmDelivery(@Param('id') id: string, @CurrentUser() user: any) {
    return this.deliver(id, user);
  }

  @Post(':id/dispute')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary:
      'Open a delivery/order dispute; keeps escrow locked until admin resolution',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({ status: 201, description: 'Dispute opened and escrow held.' })
  async openDispute(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() body: { reason: string; evidenceUrls?: string[] },
  ) {
    const { userId } = this.extractUser(user);
    const dispute = await this.ordersService.openDispute(
      id,
      userId,
      body.reason,
      body.evidenceUrls,
    );
    return {
      success: true,
      data: dispute,
    };
  }

  // ─── 6. PATCH /:id/cancel (Cancel Order, Participant) ───────────────────────

  @Patch(':id/cancel')
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary: 'Cancel order: refunds escrow to buyer wallet (Participant only)',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Order cancelled and escrow refunded.',
  })
  async cancel(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const order = await this.ordersService.cancel(id, userId, role);
    return {
      success: true,
      data: order,
    };
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary:
      'Cancel order (POST alias): refunds escrow vault back into buyer wallet',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  async cancelPost(@Param('id') id: string, @CurrentUser() user: any) {
    return this.cancel(id, user);
  }

  @Patch(':id/reject')
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary:
      'Reject order: cancels order (only before delivered) and refunds escrow back into buyer wallet',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  async rejectPatch(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    const order = await this.ordersService.reject(id, userId, role);
    return {
      success: true,
      data: order,
    };
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary:
      'Reject order (POST alias): cancels order (only before delivered) and refunds escrow back into buyer wallet',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  async rejectPost(@Param('id') id: string, @CurrentUser() user: any) {
    return this.rejectPatch(id, user);
  }

  // ─── 7. DELETE /:id (Soft-Delete Order, Participant or Admin) ───────────────

  @Delete(':id')
  @UseGuards(OrderParticipantGuard)
  @ApiOperation({
    summary:
      'Soft-delete a completed, delivered, or cancelled order (Participant or Admin)',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiResponse({
    status: 200,
    description: 'Order soft-deleted successfully.',
  })
  async remove(@Param('id') id: string, @CurrentUser() user: any) {
    const { userId, role } = this.extractUser(user);
    return this.ordersService.remove(id, userId, role);
  }
}

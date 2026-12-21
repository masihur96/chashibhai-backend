import { Module } from '@nestjs/common';
import { BidsController } from './bids.controller';
import { AuctionsController } from './auctions.controller';
import { BidsService } from './bids.service';
import { BidsGateway } from './bids.gateway';
import { SupabaseModule } from '../supabase/supabase.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { WalletModule } from '../wallet/wallet.module';
import { OrdersModule } from '../orders/orders.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    SupabaseModule,
    PrismaModule,
    WalletModule,
    OrdersModule,
    NotificationsModule,
  ],
  controllers: [BidsController, AuctionsController],
  providers: [BidsService, BidsGateway],
  exports: [BidsService, BidsGateway],
})
export class BidsModule {}

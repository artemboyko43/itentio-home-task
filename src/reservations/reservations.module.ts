import { Module } from '@nestjs/common';
import { CapacityModule } from '../capacity/capacity.module';
import { ReservationsController } from './reservations.controller';

@Module({
  imports: [CapacityModule],
  controllers: [ReservationsController],
})
export class ReservationsModule {}

import { Module } from '@nestjs/common';
import { AdvancesModule } from '../advances/advances.module';
import { LeavesModule } from '../leaves/leaves.module';
import { LoansModule } from '../loans/loans.module';
import { ResignationsModule } from '../resignations/resignations.module';
import { RequestsController } from './requests.controller';
import { RequestsService } from './requests.service';

/** مركز الطلبات (docs/modules/requests.md) */
@Module({
  imports: [LeavesModule, AdvancesModule, LoansModule, ResignationsModule],
  controllers: [RequestsController],
  providers: [RequestsService],
})
export class RequestsModule {}

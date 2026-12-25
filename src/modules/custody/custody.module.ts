// src/modules/custody/custody.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DeductionsModule } from '../deduction/deduction.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { EmployeeCustody } from './entities/employee-custody.entity';
import { CustodyController } from './custody.controller';
import { CustodyService } from './custody.service';

/** عهد الموظفين: التسليم والإقرار والاسترجاع أو الفقد، ولإخلاء الطرف */
@Module({
  imports: [
    TypeOrmModule.forFeature([EmployeeCustody]),
    DeductionsModule,
    SubscriptionsModule,
  ],
  controllers: [CustodyController],
  providers: [CustodyService],
  exports: [CustodyService],
})
export class CustodyModule {}

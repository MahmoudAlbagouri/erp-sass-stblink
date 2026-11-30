import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApprovalsService } from './approvals.service';
import { DelegationsController } from './delegations.controller';
import { DelegationsService } from './delegations.service';
import { PermissionDelegation } from './entities/permission-delegation.entity';
import { RequestApproval } from './entities/request-approval.entity';

/**
 * مسار اعتماد الطلبات حسب الهيكل، وتفويض صلاحيات البديل (docs/modules/approvals.md).
 * عام: كل موديول له طلب يفتح مساره ويقرر فيه بلا استيراد.
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([RequestApproval, PermissionDelegation])],
  controllers: [DelegationsController],
  providers: [ApprovalsService, DelegationsService],
  exports: [ApprovalsService, DelegationsService],
})
export class ApprovalsModule {}

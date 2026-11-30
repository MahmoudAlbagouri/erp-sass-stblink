import { Injectable, Logger, Module } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { TENANT_TODAY_SQL } from '../../common/utils/payout.util';
import { BonusesModule } from '../bonuses/bonuses.module';
import { BonusesService } from '../bonuses/bonuses.service';
import { DeductionsModule } from '../deduction/deduction.module';
import { DeductionsService } from '../deduction/deduction.service';
import { EOSModule } from '../eos/eos.module';
import { EOSService } from '../eos/eos.service';
import { scannersDisabled } from '../notifications/scanners/scanner.util';
import { SettlementsModule } from '../settlements/settlements.module';
import { SettlementsService } from '../settlements/settlements.service';

interface PayoutSource {
  label: string;
  /** مستحقات مباشرة حان تاريخها ولم تُصرف */
  sql: string;
  pay: (id: string) => Promise<void>;
}

/**
 * ما اختير له «صرف مباشر بتاريخ» يُصرف في يومه بتوقيت شركته: مكافأة، بدل إجازة،
 * نهاية خدمة، أو تحصيل خصم — والقيد المحاسبي يتبعه كأي صرف.
 */
@Injectable()
export class DirectPayoutsCron {
  private readonly logger = new Logger(DirectPayoutsCron.name);
  private readonly sources: PayoutSource[];

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    bonuses: BonusesService,
    deductions: DeductionsService,
    settlements: SettlementsService,
    eos: EOSService,
  ) {
    this.sources = [
      {
        label: 'مكافأة',
        sql: `SELECT x.id FROM bonuses x JOIN tenants t ON t.id = x.tenant_id
               WHERE x.payout_method = 'direct' AND x.status = 'approved'
                 AND NOT x.is_disbursed AND x."payoutDate" <= ${TENANT_TODAY_SQL}`,
        pay: (id) => bonuses.payDue(id),
      },
      {
        label: 'خصم',
        sql: `SELECT x.id FROM deductions x JOIN tenants t ON t.id = x.tenant_id
               WHERE x.payout_method = 'direct' AND x.status = 'active'
                 AND NOT x.is_disbursed AND x."startDate" <= ${TENANT_TODAY_SQL}`,
        pay: (id) => deductions.payDue(id),
      },
      {
        label: 'بدل إجازة',
        sql: `SELECT x.id FROM settlements x JOIN tenants t ON t.id::text = x.tenant_id
               WHERE x.payout_method = 'direct' AND NOT x.is_disbursed
                 AND COALESCE(x.payout_date, x.settlement_date) <= ${TENANT_TODAY_SQL}`,
        pay: (id) => settlements.payDue(id),
      },
      {
        label: 'نهاية خدمة',
        sql: `SELECT x.id FROM end_of_service x JOIN tenants t ON t.id = x.tenant_id
               WHERE x.payout_method = 'direct' AND NOT x.is_disbursed
                 AND x."payoutDate" <= ${TENANT_TODAY_SQL}`,
        pay: (id) => eos.payDue(id),
      },
    ];
  }

  @Cron('7 * * * *', { name: 'direct-payouts' })
  async scheduled(): Promise<void> {
    if (!scannersDisabled()) await this.run();
  }

  async run(): Promise<number> {
    let paid = 0;
    for (const source of this.sources) {
      const due = await this.dataSource.query<{ id: string }[]>(source.sql);
      for (const { id } of due) {
        try {
          await source.pay(id);
          paid += 1;
        } catch (error) {
          this.logger.error(
            `${source.label} ${id}: ${(error as Error).message}`,
          );
        }
      }
    }
    if (paid) this.logger.log(`صُرف ${paid} مستحقاً مباشراً حان تاريخه`);
    return paid;
  }
}

@Module({
  imports: [BonusesModule, DeductionsModule, SettlementsModule, EOSModule],
  providers: [DirectPayoutsCron],
  exports: [DirectPayoutsCron],
})
export class PayoutsModule {}

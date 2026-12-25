// src/modules/payroll/entities/payroll-bank-file.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import type { BankFileFormat } from '../bank-files/bank-file-formats';
import { Payroll } from './payroll.entity';

/** موظف كما أُرسل للبنك: الحساب والمبلغ يومها */
export interface BankFileLine {
  employeeId: string;
  account: string;
  amount: number;
}

/**
 * ملف رواتب أُصدر للبنك: ماذا أُرسل ومتى ومن أصدره. لا يُعدَّل: إصدار جديد يُسجَّل
 * سطراً جديداً (تتبّع وقت التحويل الفعلي مقابل موعد المسير).
 */
@Entity('payroll_bank_files')
@Index(['tenantId', 'payrollId'])
export class PayrollBankFile extends TenantOwnedEntity {
  @Column({ name: 'payroll_id', type: 'uuid' })
  payrollId!: string;

  @ManyToOne(() => Payroll, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'payroll_id' })
  payroll?: Payroll;

  @Column({ type: 'varchar', length: 12 })
  format!: BankFileFormat;

  @Column({ name: 'file_name', type: 'varchar', length: 80 })
  fileName!: string;

  @Column({ name: 'employee_count', type: 'int' })
  employeeCount!: number;

  @Column({
    type: 'decimal',
    precision: 15,
    scale: 3,
    transformer: decimalTransformer,
  })
  total!: number;

  /** موظفو المسير الذين لم يدخلوا الملف (نقداً، أو ناقص البيانات مع التخطي) */
  @Column({ name: 'skipped_count', type: 'int', default: 0 })
  skippedCount!: number;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  lines!: BankFileLine[];

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById?: string | null;
}

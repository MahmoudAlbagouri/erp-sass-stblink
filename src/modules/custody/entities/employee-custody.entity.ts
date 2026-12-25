// src/modules/custody/entities/employee-custody.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Employee } from '../../employees/entities/employee.entity';
import { Branch } from '../../branches/entities/branch.entity';
import { Deduction } from '../../deduction/entities/deduction.entity';
import type {
  CustodyCategory,
  CustodyLossReason,
  CustodyStatus,
  IssueCondition,
  ReturnCondition,
} from '../custody.constants';

/**
 * عهدة سُلّمت لموظف (جهاز، سيارة، مفاتيح، بطاقة…): متى ومن سلّمها وبأي حالة
 * وقيمة، وإقراره باستلامها، ثم استرجاعها أو فقدها وسببه. إخلاء الطرف يقرأ ما بقي
 * في عهدته.
 */
@Entity('employee_custodies')
@Index(['tenantId', 'employeeId'])
@Index(['tenantId', 'status'])
export class EmployeeCustody extends TenantOwnedEntity {
  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee?: Employee;

  /** فرع الموظف يوم التسليم (منسوخ: نقله لاحقاً لا يغيّره) */
  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId?: string | null;

  @ManyToOne(() => Branch, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'branch_id' })
  branch?: Branch | null;

  @Column({ type: 'varchar', length: 20 })
  category!: CustodyCategory;

  @Column({ type: 'varchar', length: 150 })
  name!: string;

  /** الرقم التسلسلي أو رقم الأصل أو اللوحة */
  @Column({
    name: 'serial_number',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  serialNumber?: string | null;

  @Column({ type: 'int', default: 1 })
  quantity!: number;

  /** القيمة الإجمالية يوم التسليم (منسوخة) */
  @Column({
    type: 'decimal',
    precision: 15,
    scale: 3,
    nullable: true,
    transformer: decimalTransformer,
  })
  value?: number | null;

  @Column({ name: 'issued_on', type: 'date' })
  issuedOn!: string;

  @Column({
    name: 'issue_condition',
    type: 'varchar',
    length: 10,
    default: 'good',
  })
  issueCondition!: IssueCondition;

  @Column({ name: 'issue_note', type: 'text', nullable: true })
  issueNote?: string | null;

  /** موعد الإرجاع المخطط (فارغ = حتى نهاية الخدمة) */
  @Column({ name: 'expected_return_on', type: 'date', nullable: true })
  expectedReturnOn?: string | null;

  @Column({ name: 'issued_by_id', type: 'uuid', nullable: true })
  issuedById?: string | null;

  /** أقرّ الموظف باستلامها (من ملفه أو التطبيق) */
  @Column({ name: 'acknowledged_at', type: 'timestamptz', nullable: true })
  acknowledgedAt?: Date | null;

  @Column({ type: 'varchar', length: 10, default: 'issued' })
  status!: CustodyStatus;

  /** يوم الاسترجاع أو الفقد (بتقويم الشركة) */
  @Column({ name: 'closed_on', type: 'date', nullable: true })
  closedOn?: string | null;

  @Column({
    name: 'return_condition',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  returnCondition?: ReturnCondition | null;

  @Column({ name: 'loss_reason', type: 'varchar', length: 20, nullable: true })
  lossReason?: CustodyLossReason | null;

  @Column({ name: 'close_note', type: 'text', nullable: true })
  closeNote?: string | null;

  /** من استلمها أو سجّل فقدها */
  @Column({ name: 'closed_by_id', type: 'uuid', nullable: true })
  closedById?: string | null;

  /** لحظة التسجيل الفعلية (قد تتأخر عن يوم الاسترجاع) */
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt?: Date | null;

  /** ما حُمّل على الموظف عن تلفها أو فقدها */
  @Column({
    name: 'charge_amount',
    type: 'decimal',
    precision: 15,
    scale: 3,
    nullable: true,
    transformer: decimalTransformer,
  })
  chargeAmount?: number | null;

  /** الخصم الذي أُنشئ به التحميل (ينتظر اعتماد الخصومات) */
  @Column({ name: 'deduction_id', type: 'uuid', nullable: true })
  deductionId?: string | null;

  @ManyToOne(() => Deduction, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'deduction_id' })
  deduction?: Deduction | null;
}

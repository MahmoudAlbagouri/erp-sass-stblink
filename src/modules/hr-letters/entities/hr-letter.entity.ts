// src/modules/hr-letters/entities/hr-letter.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { Employee } from '../../employees/entities/employee.entity';
import type {
  LetterCancelReason,
  LetterFacts,
  LetterType,
  WarningLevel,
  WarningReason,
} from '../letter-content';

/**
 * خطاب صدر لموظف (تعريف، شهادة خبرة، إنذار): رقمه عند الإصدار، وحقائقه يومها
 * محفوظة فيُعاد طبعه كما صدر. لا يُعدَّل: يُلغى بسبب ويُصدر غيره.
 */
@Entity('hr_letters')
@Index(['tenantId', 'employeeId'])
@Index(['tenantId', 'number'], { unique: true })
export class HrLetter extends TenantOwnedEntity {
  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee?: Employee;

  @Column({ type: 'varchar', length: 30 })
  type!: LetterType;

  @Column({ type: 'varchar', length: 20 })
  number!: string;

  @Column({ name: 'issued_on', type: 'date' })
  issuedOn!: string;

  /** الجهة الموجّه إليها (فارغ = إلى من يهمه الأمر) */
  @Column({ type: 'varchar', length: 150, nullable: true })
  addressee?: string | null;

  @Column({ type: 'jsonb' })
  facts!: LetterFacts;

  /** الإنذار: سببه (قائمة ثابتة) ودرجته ويوم المخالفة — أعمدة للتحليل */
  @Column({
    name: 'warning_reason',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  warningReason?: WarningReason | null;

  @Column({
    name: 'warning_level',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  warningLevel?: WarningLevel | null;

  @Column({ name: 'incident_on', type: 'date', nullable: true })
  incidentOn?: string | null;

  /** ملاحظة داخلية لا تُطبع */
  @Column({ type: 'text', nullable: true })
  note?: string | null;

  @Column({ name: 'issued_by_id', type: 'uuid', nullable: true })
  issuedById?: string | null;

  /** أقرّ الموظف باستلام الإنذار */
  @Column({ name: 'acknowledged_at', type: 'timestamptz', nullable: true })
  acknowledgedAt?: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  @Column({ name: 'cancelled_by_id', type: 'uuid', nullable: true })
  cancelledById?: string | null;

  @Column({
    name: 'cancel_reason',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  cancelReason?: LetterCancelReason | null;

  @Column({ name: 'cancel_note', type: 'text', nullable: true })
  cancelNote?: string | null;
}

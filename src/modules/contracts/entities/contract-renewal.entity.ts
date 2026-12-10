import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Contract } from './contract.entity';

/**
 * تجديد عقد: من أي تاريخ انتهاء إلى أي تاريخ، وبأي مدة، ومن جدّده ومتى. سجل لا
 * يُعدَّل — تاريخ لا يُسترجع: كم يُجدَّد لكل موظف وكل وظيفة، ومتى يُجدَّد قبل
 * الانتهاء أو بعده (تخطيط القوى العاملة لاحقاً). الاسم منسوخ وقت التجديد.
 */
@Entity('contract_renewals')
@Index(['tenantId', 'contractId'])
export class ContractRenewal {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'contract_id', type: 'uuid' })
  contractId!: string;

  @ManyToOne(() => Contract, (contract) => contract.renewals, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'contract_id' })
  contract?: Contract;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  /** تاريخ انتهاء العقد قبل التجديد */
  @Column({ name: 'previous_end_date', type: 'date' })
  previousEndDate!: string;

  /** تاريخ الانتهاء الجديد = السابق + المدة (بلا فجوة بين الفترتين) */
  @Column({ name: 'new_end_date', type: 'date' })
  newEndDate!: string;

  @Column({ name: 'duration_months', type: 'int' })
  durationMonths!: number;

  @Column({ name: 'renewed_by_id', type: 'uuid', nullable: true })
  renewedById!: string | null;

  @Column({
    name: 'renewed_by_name',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  renewedByName!: string | null;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToMany,
  JoinTable,
  OneToMany,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import { StoredFile } from '../../files/entities/stored-file.entity';
import { ContractRenewal } from './contract-renewal.entity';

export enum ContractType {
  PERMANENT = 'دائم',
  PART_TIME = 'جزئي',
  FLEXIBLE = 'مرن',
  REMOTE = 'عن بعد',
  OTHER = 'أخرى',
}

export enum TicketType {
  NONE = 'بدون',
  ONE_WAY = 'ذهاب فقط',
  ROUND_TRIP = 'ذهاب وعودة',
}

export enum ProbationPeriod {
  NONE = 'بدون',
  THREE_MONTHS = '3 شهور',
  SIX_MONTHS = '6 شهور',
}

// ✅ إضافة Enum للتأمين الطبي
export enum MedicalInsuranceType {
  NONE = 'بدون',
  INDIVIDUAL = 'فردي',
  FAMILY = 'عائلي',
}

@Entity('employee_contracts')
export class Contract {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({
    type: 'enum',
    enum: ContractType,
    default: ContractType.PERMANENT,
  })
  contractType!: ContractType;

  @Column({ type: 'date' })
  startDate!: Date;

  @Column({ type: 'date', nullable: true })
  endDate?: Date;

  @Column({ type: 'int', default: 30 })
  annualLeaveDays!: number;

  @Column({ name: 'contract_duration_years', type: 'int', nullable: true })
  contractDurationYears?: number;

  /** مدة العقد بالشهور كما أُدخلت — منها تقترح شاشة التجديد مدته */
  @Column({ name: 'contract_duration_months', type: 'int', nullable: true })
  contractDurationMonths?: number | null;

  @Column({
    type: 'enum',
    enum: TicketType,
    default: TicketType.NONE,
    nullable: true,
  })
  ticketType?: TicketType;

  @Column({
    type: 'enum',
    enum: ProbationPeriod,
    default: ProbationPeriod.NONE,
    nullable: true,
  })
  probationPeriod?: ProbationPeriod;

  // ✅ حقل جديد لحفظ تاريخ نهاية فترة التجربة المحسوب
  @Column({ type: 'date', nullable: true })
  probationEndDate?: Date | null;

  // ✅ حقل التأمين الطبي
  @Column({
    type: 'enum',
    enum: MedicalInsuranceType,
    default: MedicalInsuranceType.NONE,
    nullable: true,
  })
  medicalInsurance?: MedicalInsuranceType;

  // ✅ حقل الجنسية (للعقود)
  @Column({ name: 'nationality', nullable: true, length: 100 })
  nationality?: string;

  @Column({ type: 'text', nullable: true })
  notes?: string;

  // مرفقات العقد: ملفات في جدول files (تصل الواجهة بروابط موقَّعة)
  @ManyToMany(() => StoredFile)
  @JoinTable({
    name: 'employee_contract_attachments',
    joinColumn: { name: 'contract_id', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'file_id', referencedColumnName: 'id' },
  })
  attachments?: StoredFile[];

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @OneToOne(() => Employee, (emp) => emp.contract, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  /** تجديدات العقد، الأحدث أولاً حين يُطلب العقد وحده */
  @OneToMany(() => ContractRenewal, (renewal) => renewal.contract)
  renewals?: ContractRenewal[];

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}

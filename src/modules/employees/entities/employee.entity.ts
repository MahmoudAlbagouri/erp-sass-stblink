// src/modules/employees/entities/employee.entity.ts
import {
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  ManyToOne,
  JoinColumn,
  OneToOne,
  OneToMany,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { User } from '../../users/entities/user.entity';
import { Contract } from '../../contracts/entities/contract.entity';
import { Loan } from '../../loans/entities/loan.entity';
import { Advance } from '../../advances/entities/advance.entity';
import { Shift } from '../../shifts/entities/shift.entity';
import { Education } from './education.entity';
import { Department } from '../../departments/entities/department.entity';
import { Branch } from '../../branches/entities/branch.entity';
import { StoredFile } from '../../files/entities/stored-file.entity';

import { Bonus } from '../../bonuses/entities/bonus.entity';
import { Deduction } from '../../deduction/entities/deduction.entity';
import { EndOfService } from '../../eos/entities/eos.entity';
import { ResignationRequest } from '../../resignations/entities/resignation.entity';
import { Salary } from '../../salaries/entities/salary.entity';
import type { TerminationReason } from '../termination-reasons';
import { Settlement } from '../../settlements/entities/settlement.entity';
import { LeaveRequest } from '../../leaves/entities/leave-request.entity';

export enum NationalityType {
  SAUDI = 'saudi',
  NON_SAUDI = 'non_saudi',
  OUTSIDE_SPONSORSHIP = 'outside_sponsorship',
}

@Entity('employees')
@Index('UQ_employees_mobile_device', ['tenantId', 'mobileDeviceId'], {
  unique: true,
  where: '"mobile_device_id" IS NOT NULL',
})
export class Employee {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ length: 255 })
  fullName!: string;

  @Column({ unique: true, length: 50 })
  employeeCode!: string;

  /**
   * رقم الموظف على جهاز البصمة إن اختلف عن كوده (موظفون سُجّلوا على الجهاز
   * قبل النظام). فارغ = الجهاز يعرفه بكوده.
   */
  @Column({
    name: 'attendance_pin',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  attendancePin?: string | null;

  /** يُسمح له بالبصمة من تطبيق الجوال، داخل نطاق فرعه */
  @Column({ name: 'mobile_punch_enabled', default: false })
  mobilePunchEnabled!: boolean;

  /**
   * الجوال المربوط بالموظف: يُربط بأول بصمة، ولا تُقبل بصمته من غيره حتى تفكّه
   * الإدارة. الجوال الواحد لا يُربط بموظفين في نفس الشركة.
   */
  @Column({
    name: 'mobile_device_id',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  mobileDeviceId?: string | null;

  @Column({
    name: 'mobile_device_name',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  mobileDeviceName?: string | null;

  @Column({
    name: 'mobile_device_bound_at',
    type: 'timestamptz',
    nullable: true,
  })
  mobileDeviceBoundAt?: Date | null;

  @Column({
    type: 'enum',
    enum: NationalityType,
    default: NationalityType.SAUDI,
  })
  nationalityType!: NationalityType;

  @Column({ type: 'date', nullable: true })
  iqamaExpiryDate?: Date | null;

  @Column({ nullable: true })
  nationalId?: string;

  /** الرقم الشخصي في وزارة الموارد البشرية (الإمارات، 14 رقماً): لملف حماية الأجور */
  @Column({
    name: 'labor_person_id',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  laborPersonId?: string | null;

  // صورة الهوية/الإقامة: ملف في جدول files (يصل الواجهة برابط موقَّع)
  @Column({ name: 'national_id_card_file_id', type: 'uuid', nullable: true })
  nationalIdCardFileId?: string | null;

  @ManyToOne(() => StoredFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'national_id_card_file_id' })
  nationalIdCard?: StoredFile | null;

  // صورة الموظف (بطاقته في الهيكل التنظيمي وملفه): ملف في جدول files
  @Column({ name: 'photo_file_id', type: 'uuid', nullable: true })
  photoFileId?: string | null;

  @ManyToOne(() => StoredFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'photo_file_id' })
  photo?: StoredFile | null;

  @Column({ nullable: true, length: 20 })
  phone?: string;

  @Column({ nullable: true, length: 100 })
  jobTitle?: string;

  // ✅ القسم أصبح علاقة (Relation) بدل نص حر
  @Column({ name: 'department_id', nullable: true })
  departmentId?: string;

  @ManyToOne(() => Department, (department) => department.employees, {
    nullable: true,
  })
  @JoinColumn({ name: 'department_id' })
  department?: Department;

  /**
   * المدير المباشر: منه تُبنى شجرة الهيكل التنظيمي، وإليه تصل طلبات الموظف
   * أولاً. فارغ = قمة الهيكل (أو لم يُوزَّع بعد).
   */
  @Index()
  @Column({ name: 'manager_id', type: 'uuid', nullable: true })
  managerId?: string | null;

  @ManyToOne(() => Employee, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'manager_id' })
  manager?: Employee | null;

  /** ترتيبه بين زملائه تحت المدير نفسه في الهيكل */
  @Column({ name: 'org_order', type: 'int', default: 0 })
  orgOrder!: number;

  /**
   * بعد كم يوم من التحاقه يقدّم طلبات (إجازة، سلفة، قرض…). فارغ = المدة العامة
   * في إعدادات الموارد البشرية.
   */
  @Column({ name: 'request_eligibility_days', type: 'int', nullable: true })
  requestEligibilityDays?: number | null;

  /** الفرع الذي يعمل فيه الموظف */
  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId?: string | null;

  @ManyToOne(() => Branch, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'branch_id' })
  branch?: Branch | null;

  @Column({
    type: 'enum',
    enum: ['active', 'inactive', 'terminated'],
    default: 'active',
  })
  status!: 'active' | 'inactive' | 'terminated';

  // --- نهاية الخدمة (POST /employees/:id/terminate) ---

  /**
   * آخر يوم عمل: يُصرف له حتى هذا اليوم (جزء الشهر)، ولا يُحاسب بالحضور بعده.
   * في المستقبل = إنهاء مجدول تنفّذه مهمة كل ساعة في اليوم التالي له.
   */
  @Column({ name: 'termination_date', type: 'date', nullable: true })
  terminationDate?: string | null;

  /** سبب الانتهاء من قائمة ثابتة (termination-reasons.ts) */
  @Column({
    name: 'termination_reason',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  terminationReason?: TerminationReason | null;

  @Column({ name: 'termination_note', type: 'text', nullable: true })
  terminationNote?: string | null;

  /** متى سُجّل القرار، ومن سجّله (اسمه منسوخ وقتها) */
  @Column({ name: 'terminated_at', type: 'timestamptz', nullable: true })
  terminatedAt?: Date | null;

  @Column({ name: 'terminated_by_id', type: 'uuid', nullable: true })
  terminatedById?: string | null;

  @Column({
    name: 'terminated_by_name',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  terminatedByName?: string | null;

  /** يبقى حساب دخوله نشطاً بعد الإنهاء (ليرى قسائمه مثلاً)؛ الافتراضي يُوقف */
  @Column({ name: 'termination_keep_account', default: false })
  terminationKeepAccount!: boolean;

  /** متى نُفّذ: الحالة، إيقاف الحساب، والحذف من أجهزة البصمة */
  @Column({
    name: 'termination_applied_at',
    type: 'timestamptz',
    nullable: true,
  })
  terminationAppliedAt?: Date | null;

  // --- العلاقات (Relations) ---

  @OneToOne(() => User, (user) => user.employee)
  @JoinColumn({ name: 'user_id' })
  user?: User;

  @OneToOne(() => Contract, (contract) => contract.employee)
  contract?: Contract;

  @ManyToOne(() => Shift, { nullable: true })
  @JoinColumn({ name: 'shift_id' })
  shift?: Shift;

  @Column({ name: 'shift_id', nullable: true })
  shiftId?: string;

  @OneToMany(() => Education, (edu) => edu.employee, { cascade: true })
  educations?: Education[];

  @OneToMany(() => Advance, (advance) => advance.employee)
  advances?: Advance[];

  @OneToMany(() => Loan, (loan) => loan.employee)
  loans?: Loan[];

  @OneToMany(() => Bonus, (bonus) => bonus.employee)
  bonuses?: Bonus[];

  @OneToMany(() => Deduction, (deduction) => deduction.employee)
  deductions?: Deduction[];

  @OneToMany(() => EndOfService, (eos) => eos.employee)
  endOfServices?: EndOfService[];

  @OneToMany(() => ResignationRequest, (req) => req.employee)
  resignationRequests?: ResignationRequest[];

  @OneToMany(() => LeaveRequest, (leave) => leave.employee)
  leaveRequests?: LeaveRequest[];

  @OneToMany(() => Settlement, (settlement) => settlement.employee)
  settlements?: Settlement[];

  @OneToMany(() => Salary, (salary) => salary.employee)
  salaries?: Salary[];

  // --- بيانات النظام ---

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt?: Date;
}

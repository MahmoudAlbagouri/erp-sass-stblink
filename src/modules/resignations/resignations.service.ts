import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import {
  ResignationRequest,
  ResignationStatus,
} from './entities/resignation.entity';
import { CreateResignationDto } from './dto/create-resignation.dto';
import { DecisionResignationDto } from './dto/decision-resignation.dto';
import { Employee } from '../employees/entities/employee.entity';
import { DomainEvents } from '../../common/events/domain-events';
import type { CurrentUserData } from '../../common/types/auth.types';
import { PERMS } from '../../common/constants/permissions';
import { actorOf, ApprovalsService } from '../approvals/approvals.service';
import { lockRequest } from '../approvals/request-lock';
import { EmploymentRulesService } from '../hr-settings/employment-rules.service';
import { OffboardingService } from '../offboarding/offboarding.service';

@Injectable()
export class ResignationsService {
  constructor(
    @InjectRepository(ResignationRequest)
    private reqRepo: Repository<ResignationRequest>,
    @InjectRepository(Employee) private empRepo: Repository<Employee>,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
    private readonly rules: EmploymentRulesService,
    private readonly offboarding: OffboardingService,
  ) {}

  // ✅ دالة جديدة لجلب طلبات الموظف الحالي
  async findMyRequests(
    employeeId: string,
    tenantId: string,
  ): Promise<ResignationRequest[]> {
    return this.reqRepo.find({
      where: { employeeId, tenantId },
      relations: ['employee'],
      order: { createdAt: 'DESC' },
    });
  }

  async create(
    dto: CreateResignationDto,
    employeeId: string,
    tenantId: string,
    actorUserId?: string,
  ): Promise<ResignationRequest> {
    const employee = await this.empRepo.findOne({
      where: { id: employeeId, tenantId },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    await this.rules.assertCanRequest(tenantId, employeeId);

    const pendingReq = await this.reqRepo.findOne({
      where: { employeeId, tenantId, status: ResignationStatus.PENDING },
    });
    if (pendingReq)
      throw new BadRequestException(
        'لديك بالفعل طلب استقالة معلق بانتظار الموافقة',
      );

    const lastDay = new Date(dto.lastWorkingDay);
    if (lastDay < new Date())
      throw new BadRequestException('لا يمكن تحديد آخر يوم عمل في الماضي');

    const request = this.reqRepo.create({
      ...dto,
      employeeId,
      requestDate: new Date(),
      lastWorkingDay: lastDay,
      tenantId,
      status: ResignationStatus.PENDING,
    });

    const saved = await this.reqRepo.save(request);
    await this.approvals.open(
      { tenantId, type: 'resignation', requestId: saved.id, employeeId },
      actorUserId,
    );
    this.events.emit('resignation.submitted', {
      tenantId,
      actorUserId,
      requestId: saved.id,
      employeeId,
      lastWorkingDay: dto.lastWorkingDay,
      reason: dto.reason,
    });
    return saved;
  }

  async makeDecision(
    id: string,
    dto: DecisionResignationDto,
    user: CurrentUserData,
  ): Promise<ResignationRequest> {
    const { tenantId } = user;
    const request = await this.reqRepo.findOne({ where: { id, tenantId } });
    if (!request) throw new NotFoundException('طلب الاستقالة غير موجود');
    assertEmployeeInTeam(request.employeeId, 'طلب الاستقالة غير موجود');

    if (request.status !== ResignationStatus.PENDING) {
      throw new BadRequestException(
        `لا يمكن اتخاذ قرار على طلب حالته الحالية: ${request.status}`,
      );
    }

    const { final, saved } = await this.reqRepo.manager.transaction(
      async (manager) => {
        await lockRequest(manager, ResignationRequest, {
          id,
          tenantId,
          status: ResignationStatus.PENDING,
        });
        const outcome = await this.approvals.decide(
          {
            tenantId,
            type: 'resignation',
            requestId: request.id,
            employeeId: request.employeeId,
          },
          actorOf(user),
          PERMS.RESIGNATION_APPROVE.name,
          {
            status: dto.newStatus,
            notes: dto.managerNotes,
            reasonCode: dto.reasonCode,
          },
          manager,
        );
        if (!outcome.final) return { final: false, saved: request };
        request.status = dto.newStatus;
        request.managerNotes = dto.managerNotes;
        request.decisionDate = new Date();
        // القبول يجدول إنهاء الخدمة بآخر يوم عمل فيها (جزء الشهر، الحساب، الأجهزة)
        if (dto.newStatus === ResignationStatus.APPROVED) {
          await this.offboarding.scheduleFromResignation(manager, {
            tenantId,
            employeeId: request.employeeId,
            lastWorkingDay: request.lastWorkingDay,
            note: request.reason ?? null,
            actorUserId: user.id,
          });
        }
        return { final: true, saved: await manager.save(request) };
      },
    );
    if (!final) {
      this.events.emit('request.step_approved', {
        tenantId,
        actorUserId: user.id,
        type: 'resignation',
        requestId: request.id,
        employeeId: request.employeeId,
      });
      return request;
    }

    this.events.emit('resignation.decided', {
      tenantId,
      actorUserId: user.id,
      requestId: saved.id,
      employeeId: saved.employeeId,
      status: saved.status,
      notes: saved.managerNotes,
    });
    return saved;
  }

  async cancelMyRequest(
    employeeId: string,
    tenantId: string,
    actorUserId?: string,
  ): Promise<ResignationRequest> {
    const request = await this.reqRepo.findOne({
      where: { employeeId, tenantId, status: ResignationStatus.PENDING },
    });
    if (!request)
      throw new NotFoundException('لا يوجد طلب استقالة معلق لإلغائه');

    // سحب وقرار في اللحظة نفسها: أيهما سبق، والثاني يُخبَر
    const saved = await this.reqRepo.manager.transaction(async (manager) => {
      await lockRequest(manager, ResignationRequest, {
        id: request.id,
        tenantId,
        status: ResignationStatus.PENDING,
      });
      request.status = ResignationStatus.CANCELLED;
      const row = await manager.save(request);
      await this.approvals.withdraw(
        { tenantId, type: 'resignation', requestId: row.id },
        manager,
      );
      return row;
    });
    this.events.emit('resignation.cancelled', {
      tenantId,
      actorUserId,
      requestId: saved.id,
      employeeId,
    });
    return saved;
  }

  async findAll(
    tenantId: string,
    status?: ResignationStatus,
  ): Promise<ResignationRequest[]> {
    const where: FindOptionsWhere<ResignationRequest> = {
      tenantId,
      ...scopedEmployeeWhere(),
    };
    if (status) where.status = status;

    const rows = await this.reqRepo.find({
      where,
      relations: ['employee'],
      order: { createdAt: 'DESC' },
    });
    return attachDeletedEmployees(this.reqRepo.manager, tenantId, rows);
  }

  async findOne(id: string, tenantId: string): Promise<ResignationRequest> {
    const request = await this.reqRepo.findOne({
      where: { id, tenantId },
      relations: ['employee'],
    });
    if (!request) throw new NotFoundException('طلب الاستقالة غير موجود');
    await attachDeletedEmployees(this.reqRepo.manager, tenantId, [request]);
    assertEmployeeInTeam(request.employeeId, 'طلب الاستقالة غير موجود');
    return request;
  }
}

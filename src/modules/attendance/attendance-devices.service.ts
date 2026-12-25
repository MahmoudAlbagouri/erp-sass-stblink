// src/modules/attendance/attendance-devices.service.ts
// أجهزة البصمة: التسجيل والإعداد والمفاتيح وتوثيق العنوان، وإرسال الموظفين
// لأجهزة ZKTeco، وأرقام البصمة غير المربوطة بموظفين وربطها.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { assertBranchVisible, scopedBranchIds } from '../branches/branch-scope';
import { resolveBranchId } from '../branches/branches.util';
import {
  BiometricDevice,
  DeviceProtocol,
  DeviceStatus,
} from './entities/biometric-device.entity';
import { DeviceCommand } from './entities/device-command.entity';
import { CreateDeviceDto } from './dto/create-device.dto';
import { UpdateDeviceDto } from './dto/update-device.dto';
import { LinkPinDto } from './dto/link-pin.dto';
import { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { Employee } from '../employees/entities/employee.entity';
import {
  BiometricSyncService,
  type DeviceCommandView,
} from './biometric-sync.service';
import {
  assertPinFree,
  pinKey,
  pinKeySql,
  relinkPunches,
} from './utils/attendance-pin';
import { parseAllowedIps } from './utils/ip-allowlist';
import { generateDeviceKey, hashDeviceKey } from '../pos/utils/pos-crypto.util';

/**
 * الجهاز يسأل السيرفر كل ~10 ثوانٍ: غيابه أطول من هذا يعني أنه غير متصل.
 * الحالة تُحسب عند القراءة — لا أحد يُبلغنا حين ينقطع الجهاز.
 */
const ONLINE_WINDOW_MS = 2 * 60 * 1000;

export interface UnlinkedPin {
  pin: string;
  punches: number;
  firstPunch: Date;
  lastPunch: Date;
  devices: string[];
}

/** الجهاز ومفتاح إرساله (يُعرض مرة واحدة عند إنشائه أو تجديده) */
export type DeviceWithKey = BiometricDevice & { pushKey?: string };

export interface DeviceSetup {
  protocol: DeviceProtocol;
  serialNumber: string;
  /** ZKTeco: ما يُكتب في إعدادات "Cloud Server" على الجهاز */
  zk?: {
    serverAddress: string;
    serverPort: number;
    https: boolean;
    path: string;
  };
  /** Hikvision: ما يُكتب في HTTP Listening؛ المفتاح يُعرض عند توليده فقط */
  hikvision?: {
    host: string;
    port: number;
    https: boolean;
    urlPath: string;
  };
  /** API: الرابط والترويسات */
  api?: { url: string; deviceIdHeader: string; deviceKeyHeader: string };
}

@Injectable()
export class AttendanceDevicesService {
  constructor(
    @InjectRepository(BiometricDevice)
    private readonly deviceRepo: Repository<BiometricDevice>,
    private readonly dataSource: DataSource,
    private readonly sync: BiometricSyncService,
  ) {}

  // ==========================================================
  // إدارة الأجهزة
  // ==========================================================

  /** يضع أمر تسجيل الموظف (وبصماته المحفوظة) في طابور جهاز ZKTeco */
  async pushUserToDevice(
    deviceId: string,
    employeeId: string,
    user: CurrentUserData,
  ): Promise<{ queued: number }> {
    const device = await this.commandableDevice(deviceId, user);
    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: { id: employeeId, tenantId: user.tenantId },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertBranchVisible(employee.branchId, 'الموظف غير موجود');

    const commands = await this.sync.queueEmployee(device, employee);
    return { queued: commands.length };
  }

  /** كل الموظفين النشطين (أو موظفو فرع الجهاز) إلى جهاز ZKTeco */
  async syncAllUsersToDevice(
    deviceId: string,
    branchOnly: boolean,
    user: CurrentUserData,
  ): Promise<{ employees: number }> {
    const device = await this.commandableDevice(deviceId, user);
    const employees = await this.sync.queueAllEmployees(
      device,
      branchOnly ? device.branchId : null,
    );
    return { employees };
  }

  private async commandableDevice(
    deviceId: string,
    user: CurrentUserData,
  ): Promise<BiometricDevice> {
    const device = await this.findOneDevice(deviceId, user);
    if (device.status === DeviceStatus.DISABLED) {
      throw new BadRequestException('الجهاز موقوف: فعّله أولاً لإرسال الأوامر');
    }
    if (device.protocol !== DeviceProtocol.ZK_ADMS) {
      throw new BadRequestException(
        'إرسال الموظفين للجهاز متاح لأجهزة ZKTeco فقط؛ سجّل الموظف على الجهاز برقمه',
      );
    }
    return device;
  }

  async createDevice(
    dto: CreateDeviceDto,
    user: CurrentUserData,
  ): Promise<DeviceWithKey> {
    const serialNumber = dto.serialNumber.trim();
    await this.assertSerialFree(serialNumber);
    const protocol = dto.protocol ?? DeviceProtocol.ZK_ADMS;
    const pushKey = usesPushKey(protocol) ? generateDeviceKey() : undefined;

    const device = this.deviceRepo.create({
      ...dto,
      serialNumber,
      protocol,
      allowedIps: cleanAllowedIps(dto.allowedIps),
      pushKeyHash: pushKey ? hashDeviceKey(pushKey) : null,
      tenantId: user.tenantId,
      branchId: await resolveBranchId(
        this.dataSource.manager,
        user.tenantId,
        dto.branchId,
      ),
    });
    const saved = withLiveStatus(await this.deviceRepo.save(device));
    delete saved.pushKeyHash;
    return pushKey ? { ...saved, pushKey } : saved;
  }

  /** مفتاح إرسال جديد (Hikvision / API): القديم يتوقف فوراً */
  async regeneratePushKey(
    id: string,
    user: CurrentUserData,
  ): Promise<DeviceWithKey> {
    const device = await this.findOneDevice(id, user);
    if (!usesPushKey(device.protocol)) {
      throw new BadRequestException('أجهزة ZKTeco لا تستخدم مفتاحاً');
    }
    const pushKey = generateDeviceKey();
    await this.deviceRepo.update(device.id, {
      pushKeyHash: hashDeviceKey(pushKey),
    });
    return { ...device, pushKey };
  }

  /**
   * توثيق العنوان الجديد لجهاز مثبّت على عنوانه: يصير عنوانه الموثوق، فيقبل
   * اتصاله التالي ويرفع الجهاز ما احتفظ به من بصمات.
   */
  async trustDeviceIp(
    id: string,
    user: CurrentUserData,
  ): Promise<BiometricDevice> {
    const device = await this.findOneDevice(id, user);
    if (!device.blockedIp) {
      throw new BadRequestException('لا عنوان موقوف لهذا الجهاز');
    }
    await this.deviceRepo.update(device.id, {
      ipAddress: device.blockedIp,
      blockedIp: null,
      blockedAt: null,
    });
    return this.findOneDevice(id, user);
  }

  async findAllDevices(user: CurrentUserData): Promise<BiometricDevice[]> {
    const allowed = scopedBranchIds();
    const devices = await this.deviceRepo.find({
      where: {
        tenantId: user.tenantId,
        ...(allowed ? { branchId: In(allowed) } : {}),
      },
      relations: { branch: true },
      order: { createdAt: 'DESC' },
    });
    const pending = await this.sync.pendingCounts(devices.map((d) => d.id));
    return devices.map((device) => {
      device.pendingCommands = pending.get(device.id) ?? 0;
      return withLiveStatus(device);
    });
  }

  /** آخر أوامر جهاز ZKTeco وحالاتها: نُفّذ، رُفض، أو لم يرد عليه */
  async deviceCommands(
    id: string,
    user: CurrentUserData,
  ): Promise<DeviceCommandView[]> {
    const device = await this.findOneDevice(id, user);
    return this.sync.history(device.id);
  }

  async findOneDevice(
    id: string,
    user: CurrentUserData,
  ): Promise<BiometricDevice> {
    const device = await this.deviceRepo.findOne({
      where: { id, tenantId: user.tenantId },
    });
    if (!device) throw new NotFoundException('الجهاز غير موجود');
    assertBranchVisible(device.branchId, 'الجهاز غير موجود');
    return withLiveStatus(device);
  }

  /**
   * ما يُكتب في الجهاز ليتصل بالسيرفر. `origin` أصل الـ API العام. أجهزة
   * ZKTeco كثيرة لا تدعم HTTPS: عنوانها DEVICE_SERVER_URL إن ضُبط، وإلا نفس
   * الدومين على HTTP (المنفذ 80).
   */
  async deviceSetup(
    id: string,
    user: CurrentUserData,
    origin: string,
  ): Promise<DeviceSetup> {
    const device = await this.findOneDevice(id, user);
    const api = new URL(origin);
    const base = {
      protocol: device.protocol,
      serialNumber: device.serialNumber,
    };

    if (device.protocol === DeviceProtocol.ZK_ADMS) {
      const server = new URL(
        process.env.DEVICE_SERVER_URL?.trim() || `http://${api.hostname}`,
      );
      const https = server.protocol === 'https:';
      return {
        ...base,
        zk: {
          serverAddress: server.hostname,
          serverPort: Number(server.port) || (https ? 443 : 80),
          https,
          path: '/iclock/cdata',
        },
      };
    }
    if (device.protocol === DeviceProtocol.HIKVISION) {
      const https = api.protocol === 'https:';
      return {
        ...base,
        hikvision: {
          host: api.hostname,
          port: Number(api.port) || (https ? 443 : 80),
          https,
          urlPath: `/attendance-push/hikvision/${device.id}/<المفتاح>`,
        },
      };
    }
    return {
      ...base,
      api: {
        url: `${origin}/attendance-push/api`,
        deviceIdHeader: `X-Device-Id: ${device.id}`,
        deviceKeyHeader: 'X-Device-Key: <المفتاح>',
      },
    };
  }

  async updateDevice(
    id: string,
    dto: UpdateDeviceDto,
    user: CurrentUserData,
  ): Promise<DeviceWithKey> {
    const device = await this.deviceRepo.findOne({
      where: { id, tenantId: user.tenantId },
    });
    if (!device) throw new NotFoundException('الجهاز غير موجود');
    assertBranchVisible(device.branchId, 'الجهاز غير موجود');

    if (dto.branchId && dto.branchId !== device.branchId) {
      await resolveBranchId(
        this.dataSource.manager,
        user.tenantId,
        dto.branchId,
      );
    }
    const serialNumber = dto.serialNumber?.trim();
    if (serialNumber && serialNumber !== device.serialNumber) {
      await this.assertSerialFree(serialNumber);
    }

    // الإيقاف والتفعيل: الحقلان يتحركان معاً (isActive يُحتسب في حد الباقة)
    const disabled =
      dto.status === DeviceStatus.DISABLED || dto.isActive === false;
    const enabled =
      dto.isActive === true ||
      (dto.status !== undefined && dto.status !== DeviceStatus.DISABLED);

    const { allowedIps, ...rest } = dto;
    Object.assign(device, rest, serialNumber ? { serialNumber } : {});
    if (allowedIps !== undefined) {
      device.allowedIps = cleanAllowedIps(allowedIps);
    }
    if (disabled) {
      device.isActive = false;
      device.status = DeviceStatus.DISABLED;
    } else if (enabled) {
      device.isActive = true;
      // الحالة الفعلية تُحسب من آخر اتصال
      device.status = DeviceStatus.OFFLINE;
    }

    // تحويل الجهاز إلى نوع بمفتاح يعطيه مفتاحاً
    let pushKey: string | undefined;
    if (usesPushKey(device.protocol)) {
      const { pushKeyHash } = await this.deviceRepo.findOneOrFail({
        where: { id: device.id },
        select: { id: true, pushKeyHash: true },
      });
      if (!pushKeyHash) {
        pushKey = generateDeviceKey();
        device.pushKeyHash = hashDeviceKey(pushKey);
      }
    }

    const saved = withLiveStatus(await this.deviceRepo.save(device));
    delete saved.pushKeyHash;
    return pushKey ? { ...saved, pushKey } : saved;
  }

  async removeDevice(id: string, user: CurrentUserData): Promise<void> {
    const device = await this.deviceRepo.findOne({
      where: { id, tenantId: user.tenantId },
    });
    if (!device) throw new NotFoundException('الجهاز غير موجود');
    assertBranchVisible(device.branchId, 'الجهاز غير موجود');

    await this.dataSource.transaction(async (manager) => {
      await manager.delete(DeviceCommand, { deviceId: device.id });
      // البصمات المسجّلة تبقى (تفقد ارتباطها بالجهاز فقط)
      await manager.remove(device);
    });
  }

  /** الرقم التسلسلي يعرّف الجهاز عند اتصاله: فريد على مستوى النظام كله */
  private async assertSerialFree(serialNumber: string): Promise<void> {
    const taken = await this.deviceRepo.findOne({ where: { serialNumber } });
    if (taken) {
      throw new ConflictException(
        'جهاز بهذا الرقم التسلسلي مسجّل بالفعل. تحقق من الرقم، أو تواصل مع الدعم إن كان الجهاز انتقل إليكم من شركة أخرى.',
      );
    }
  }

  // ==========================================================
  // أرقام البصمة غير المربوطة بموظفين
  // ==========================================================

  /**
   * أرقام وصلت منها بصمات ولا يقابلها موظف: موظفون مسجّلون على الجهاز بأرقام
   * غير أكوادهم، أو لم يُضافوا للنظام بعد.
   */
  async findUnlinkedPins(user: CurrentUserData): Promise<UnlinkedPin[]> {
    const allowed = scopedBranchIds();
    const rows = await this.dataSource.query<
      {
        pin: string;
        punches: number;
        firstPunch: Date;
        lastPunch: Date;
        devices: string[] | null;
      }[]
    >(
      `SELECT MIN(l."device_user_id") AS "pin",
              COUNT(*)::int AS "punches",
              MIN(l."punch_time") AS "firstPunch",
              MAX(l."punch_time") AS "lastPunch",
              array_agg(DISTINCT COALESCE(d."alias", d."serialNumber"))
                FILTER (WHERE d."id" IS NOT NULL) AS "devices"
         FROM attendance_logs l
         LEFT JOIN biometric_devices d ON d."id" = l."device_id"
        WHERE l."tenant_id" = $1 AND l."employee_id" IS NULL
          AND l."punch_type" <> 'leave'
          AND ($2::uuid[] IS NULL OR d."branch_id" = ANY($2::uuid[]))
        GROUP BY ${pinKeySql('l."device_user_id"')}
        ORDER BY MAX(l."punch_time") DESC
        LIMIT 200`,
      [user.tenantId, allowed],
    );
    return rows.map((row) => ({ ...row, devices: row.devices ?? [] }));
  }

  /**
   * يربط رقماً على الجهاز بموظف: يصبح رقمه على الأجهزة، وتُنسب له كل البصمات
   * التي وصلت بهذا الرقم من قبل.
   */
  async linkPin(
    dto: LinkPinDto,
    user: CurrentUserData,
  ): Promise<{
    employeeId: string;
    attendancePin: string | null;
    linked: number;
  }> {
    return this.dataSource.transaction(async (manager) => {
      const employee = await manager.findOne(Employee, {
        where: { id: dto.employeeId, tenantId: user.tenantId },
      });
      if (!employee) throw new NotFoundException('الموظف غير موجود');
      assertBranchVisible(employee.branchId, 'الموظف غير موجود');

      const pin = dto.pin.trim();
      // رقمه هو كوده: لا حاجة لرقم خاص
      const attendancePin =
        pinKey(pin) === pinKey(employee.employeeCode) ? null : pin;
      if (attendancePin) {
        await assertPinFree(manager, user.tenantId, pin, employee.id);
      }
      await manager.update(Employee, employee.id, { attendancePin });
      const linked = await relinkPunches(
        manager,
        user.tenantId,
        employee.id,
        pin,
      );
      return { employeeId: employee.id, attendancePin, linked };
    });
  }
}

function usesPushKey(protocol: DeviceProtocol): boolean {
  return (
    protocol === DeviceProtocol.HIKVISION || protocol === DeviceProtocol.API
  );
}

/** قائمة العناوين منظَّفة (أو null)؛ عنوان غير صالح يُرفض برسالة */
function cleanAllowedIps(raw?: string | null): string | null {
  try {
    const entries = parseAllowedIps(raw);
    return entries.length > 0 ? entries.join(', ') : null;
  } catch (err) {
    throw new BadRequestException(
      `عنوان IP غير صالح: ${(err as Error).message}`,
    );
  }
}

/**
 * الحالة الفعلية للجهاز: المخزّنة تسجّل آخر اتصال ولا تتغير حين ينقطع، فتُشتق
 * من وقت آخر ظهور.
 */
function withLiveStatus(device: BiometricDevice): BiometricDevice {
  if (!device.isActive || device.status === DeviceStatus.DISABLED) {
    device.status = DeviceStatus.DISABLED;
  } else {
    const lastSeen = device.lastSeenAt?.getTime() ?? 0;
    device.status =
      Date.now() - lastSeen <= ONLINE_WINDOW_MS
        ? DeviceStatus.ONLINE
        : DeviceStatus.OFFLINE;
  }
  return device;
}

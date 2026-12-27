// src/modules/delivery/delivery-settings.service.ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  decryptSecret,
  encryptSecret,
} from '../../common/utils/secret-cipher.util';
import { UpdateDeliverySettingsDto } from './dto/delivery.dto';
import {
  DeliverySettings,
  type WhatsAppTemplates,
} from './entities/delivery.entity';

/** إعدادات التوصيل كما تُعرض (بلا مفتاح واتساب) */
export interface DeliverySettingsView {
  requireDeliveryCode: boolean;
  whatsappEnabled: boolean;
  whatsappPhoneNumberId: string | null;
  /** مفتاح الوصول محفوظ (لا يُعرض نفسه أبداً) */
  whatsappTokenSet: boolean;
  whatsappLanguage: string;
  whatsappTemplates: WhatsAppTemplates;
  /** الربط جاهز للإرسال: مفعّل + رقم + مفتاح يُفك */
  whatsappReady: boolean;
}

/** ما يحتاجه الإرسال: المفتاح مفكوكاً */
export interface WhatsAppConfig {
  phoneNumberId: string;
  token: string;
  language: string;
  templates: WhatsAppTemplates;
}

const DEFAULTS = {
  requireDeliveryCode: false,
  whatsappEnabled: false,
  whatsappPhoneNumberId: null,
  whatsappLanguage: 'ar',
  whatsappTemplates: {},
};

/**
 * إعدادات التوصيل للشركة: إلزام كود التسليم، وربط واتساب. شركة لم تحفظ
 * إعداداً تعمل بالافتراضي (لا كود إلزامي، لا واتساب).
 */
@Injectable()
export class DeliverySettingsService {
  constructor(
    @InjectRepository(DeliverySettings)
    private readonly settings: Repository<DeliverySettings>,
  ) {}

  async get(tenantId: string): Promise<DeliverySettingsView> {
    const row = await this.settings
      .createQueryBuilder('s')
      .addSelect('s.whatsappToken')
      .where('s.tenantId = :tenantId', { tenantId })
      .getOne();
    return view(row);
  }

  async update(
    tenantId: string,
    dto: UpdateDeliverySettingsDto,
  ): Promise<DeliverySettingsView> {
    const patch: Partial<DeliverySettings> = {};
    if (dto.requireDeliveryCode !== undefined) {
      patch.requireDeliveryCode = dto.requireDeliveryCode;
    }
    if (dto.whatsappEnabled !== undefined) {
      patch.whatsappEnabled = dto.whatsappEnabled;
    }
    if (dto.whatsappPhoneNumberId !== undefined) {
      patch.whatsappPhoneNumberId = dto.whatsappPhoneNumberId?.trim() || null;
    }
    if (dto.whatsappToken !== undefined) {
      const token = dto.whatsappToken?.trim();
      patch.whatsappToken = token ? encryptSecret(token) : null;
    }
    if (dto.whatsappLanguage !== undefined) {
      patch.whatsappLanguage = dto.whatsappLanguage.trim() || 'ar';
    }
    if (dto.whatsappTemplates !== undefined) {
      const t = dto.whatsappTemplates;
      patch.whatsappTemplates = {
        dispatched: t.dispatched?.trim() || null,
        delivered: t.delivered?.trim() || null,
        failed: t.failed?.trim() || null,
      };
    }
    await this.settings.upsert({ tenantId, ...patch }, ['tenantId']);
    return this.get(tenantId);
  }

  /** كود التسليم إلزامي على شاشة الطيار */
  async requiresCode(tenantId: string): Promise<boolean> {
    const row = await this.settings.findOne({
      where: { tenantId },
      select: ['tenantId', 'requireDeliveryCode'],
    });
    return !!row?.requireDeliveryCode;
  }

  /** ربط واتساب جاهزاً للإرسال، أو null (معطّل أو ناقص أو مفتاح لا يُفك) */
  async whatsapp(tenantId: string): Promise<WhatsAppConfig | null> {
    const row = await this.settings
      .createQueryBuilder('s')
      .addSelect('s.whatsappToken')
      .where('s.tenantId = :tenantId', { tenantId })
      .getOne();
    const token = decryptSecret(row?.whatsappToken);
    if (!row?.whatsappEnabled || !row.whatsappPhoneNumberId || !token) {
      return null;
    }
    return {
      phoneNumberId: row.whatsappPhoneNumberId,
      token,
      language: row.whatsappLanguage || 'ar',
      templates: row.whatsappTemplates ?? {},
    };
  }
}

function view(row: DeliverySettings | null): DeliverySettingsView {
  if (!row) {
    return { ...DEFAULTS, whatsappTokenSet: false, whatsappReady: false };
  }
  const tokenSet = !!row.whatsappToken;
  return {
    requireDeliveryCode: row.requireDeliveryCode,
    whatsappEnabled: row.whatsappEnabled,
    whatsappPhoneNumberId: row.whatsappPhoneNumberId ?? null,
    whatsappTokenSet: tokenSet,
    whatsappLanguage: row.whatsappLanguage,
    whatsappTemplates: row.whatsappTemplates ?? {},
    whatsappReady:
      row.whatsappEnabled &&
      !!row.whatsappPhoneNumberId &&
      !!decryptSecret(row.whatsappToken),
  };
}

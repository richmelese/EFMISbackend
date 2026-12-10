import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, ILike, Repository } from 'typeorm';
import { UssdSession } from './entities/ussd-session.entity';
import { QuotaAllocation } from '../quota/entities/quota.entities';
import { Vessel } from '../integrations/entities/integration.entities';
import { InventoryBalance, Warehouse } from '../logistics/warehouses/entities/warehouse.entities';
import { round } from '../../common/utils/helpers';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';

const MENU = {
  en: 'Welcome to FDRE EFMIS Mobile Portal\n1. Check Union Quota\n2. Track Vessel/Shipment\n3. Store Stock\n4. Report Delay\n0. Main Menu',
  am: 'እንኳን ወደ ኢፌዲሪ EFMIS ሞባይል በደህና መጡ\n1. የዩኒየን/ማህበር ኮታ እይ\n2. የመርከብ/ጭነት መረጃ\n3. የመጋዘን ክምችት\n4. መዘግየት ሪፖርት አድርግ\n0. ዋና ማውጫ',
  om: 'Baga gara EFMIS Moobaayilii FDRE nagaan dhuftan\n1. Kootaa Waldaa Ilaali\n2. Odeeffannoo Doonii/Fe’umsaa\n3. Kuusaa Mana Kuusaa\n4. Turtii Gabaasi\n0. Baafata Ijoo'
};

const fmt = (n: number) => n.toLocaleString('en-US');

@Injectable()
export class UssdService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(UssdSession) private readonly sessions: Repository<UssdSession>,
    @InjectRepository(QuotaAllocation) private readonly allocations: Repository<QuotaAllocation>,
    @InjectRepository(Vessel) private readonly vessels: Repository<Vessel>,
    @InjectRepository(Warehouse) private readonly warehouses: Repository<Warehouse>,
    @InjectRepository(InventoryBalance) private readonly balances: Repository<InventoryBalance>,
    private readonly alerts: AlertsService,
    private readonly audit: AuditService
  ) {}

  /** Unit ids (most specific first) of the user registered on this phone. */
  private async unitsForPhone(phone?: string): Promise<string[]> {
    if (!phone) return [];
    const [u] = await this.ds.query(
      `SELECT admin_unit_id AS "adminUnitId", kebele_id AS "kebeleId", woreda_id AS "woredaId", region_id AS "regionId"
       FROM users WHERE phone = $1 LIMIT 1`,
      [phone.replace(/\s+/g, '')]
    );
    return [u?.adminUnitId, u?.kebeleId, u?.woredaId, u?.regionId].filter(Boolean);
  }

  /** Signed-in caller's units come first; otherwise look the caller up by phone. */
  private async pcAllocation(phone?: string, callerUnits?: string[]) {
    let a: QuotaAllocation | null = null;
    const unitIds = callerUnits?.length ? callerUnits : await this.unitsForPhone(phone);
    if (unitIds.length) {
      a = await this.allocations
        .createQueryBuilder('a')
        .where('a.unitId IN (:...unitIds)', { unitIds })
        .orderBy("CASE WHEN a.level = 'PC' THEN 0 ELSE 1 END", 'ASC')
        .addOrderBy('a.sort', 'ASC')
        .getOne();
    }
    // A signed-in caller must only ever see their own cooperative — never another one as a stand-in.
    if (!a && !callerUnits?.length) {
      a = await this.allocations.findOne({ where: { level: 'PC' }, order: { sort: 'ASC' } });
    }
    if (!a) return null;
    const total = a.npsbMt + a.ureaMt + a.otherMt;
    return {
      nameEn: a.recipientName,
      nameAm: a.recipientNameAm || a.recipientName,
      window: a.deliveryWindow || 'TBD',
      status: a.status,
      totalMT: total,
      receivedMT: a.receivedMt,
      quintals: { npsb: Math.round(a.npsbMt * 10), urea: Math.round(a.ureaMt * 10) },
      deliveredPct: total ? round((a.receivedMt / total) * 100, 1) : 0
    };
  }

  async reply(steps: string[], phone: string | undefined, lang: string, callerUnits?: string[]): Promise<string> {
    const l = lang === 'am' ? 'am' : lang === 'om' ? 'om' : 'en';
    const am = l === 'am';
    const om = l === 'om';
    const back = am ? '\n0. ተመለስ' : om ? '\n0. Duubatti' : '\n0. Back';
    const last = steps[steps.length - 1];
    if (!steps.length || last === '0' || last === '*804#' || last === '') return `CON ${MENU[l]}`;
    const first = steps[0];
    if (first === '1') {
      const a = await this.pcAllocation(phone, callerUnits);
      if (a) {
        const pending = Math.round(Math.max(a.totalMT - a.receivedMT, 0) * 10);
        if (am) {
          return `CON ${a.nameAm} ኮታ:\n- NPSB: ${fmt(a.quintals.npsb)} ኩንታል\n- ዩሪያ: ${fmt(a.quintals.urea)} ኩንታል\nየደረሰ: ${Math.round(a.deliveredPct)}%\nቀሪ: ${fmt(pending)} ኩንታል\nጊዜ: ${a.window}${back}`;
        }
        if (om) {
          return `CON Kootaa ${a.nameEn}:\n- NPSB: ${fmt(a.quintals.npsb)} Qtl\n- Yuuriyaa: ${fmt(a.quintals.urea)} Qtl\nKan gahe: ${Math.round(a.deliveredPct)}%\nKan hafe: ${fmt(pending)} Qtl\nYeroo: ${a.window}${back}`;
        }
        return `CON ${a.nameEn} Quota (${a.status}):\n- NPSB: ${fmt(a.quintals.npsb)} Qtl\n- Urea: ${fmt(a.quintals.urea)} Qtl\nDelivered: ${Math.round(a.deliveredPct)}%\nPending: ${fmt(pending)} Qtl\nWindow: ${a.window}${back}`;
      }
      return `CON ${am ? 'ምንም የተመደበ ኮታ አልተገኘም።' : om ? 'Kootaan ramadame hin argamne.' : 'No allocation found for your cooperative.'}${back}`;
    }
    if (first === '2') {
      const v = await this.vessels.findOne({ where: {}, order: { etaDjibouti: 'ASC' } });
      return v ? `CON Active Vessel:\n${v.name} (${v.cargo})\nStatus: ${v.berthingStatus}\nETA Djibouti: ${v.etaDjibouti}${back}` : 'END No active vessels';
    }
    if (first === '3') {
      const w = (await this.warehouses.findOne({ where: { name: ILike('Nazret%') } })) || (await this.warehouses.findOne({ where: {}, order: { sort: 'ASC' } }));
      const a = await this.pcAllocation(phone, callerUnits);
      const recQ = a ? Math.round(a.receivedMT * 10) : 0;
      let hub = '';
      if (w) {
        const r = await this.balances.createQueryBuilder('b').select('COALESCE(SUM(b.onHandQuantity), 0)', 'onHand')
          .where('b.warehouseId = :id', { id: w.id }).getRawOne<{ onHand: string }>();
        const util = w.capacityMt > 0 ? (Number(r?.onHand) || 0) / w.capacityMt : 0;
        hub = `\nHub ${w.name}: ${Math.round(util * 100)}% full`;
      }
      return `CON Store Inventory (${a ? a.nameEn : 'PC'}):\n- Received: ${fmt(recQ)} Qtl${hub}${back}`;
    }
    if (first === '4') {
      if (steps.length === 1) return am ? 'CON የመዘግየቱን ምክንያት ያስገቡ:' : 'CON Describe the delay (location & cause):';
      const desc = steps.slice(1).join(' ');
      const alert = await this.ds.transaction(async m => {
        const a = await this.alerts.raise({
          severity: 'MEDIUM_YELLOW', title: 'Delivery delay reported via USSD *804#', category: 'Logistics Delays', trigger: desc,
          affectedArea: `Reporter ${phone || 'unknown'}`, actionRequired: 'Woreda / union to verify and respond', sourceType: 'USSD', sourceId: phone || null
        }, m);
        await this.audit.record({ name: `USSD ${phone || ''}`.trim(), role: 'USSD' }, 'USSD_DELAY_REPORTED', a.id, { description: desc }, { source: 'USSD' }, m);
        return a;
      });
      return `END Delay report received. Ref: ${alert.id}. Thank you.`;
    }
    return `CON ${am ? `የተሳሳተ ምርጫ [${last}]።\n0. ዋና ማውጫ` : `Invalid option [${last}].\n0. Main Menu`}`;
  }

  gateway(text: string | undefined, phone: string | undefined, lang: string) {
    const steps = String(text || '').split('*').filter(s => s !== '');
    return this.reply(steps, phone, lang);
  }

  async simulator(input: string, sessionId: string | undefined, phone: string | undefined, lang: string, callerUnits?: string[]) {
    const sid = `sim:${sessionId || 'simulator'}`;
    const s = await this.sessions.findOneBy({ sessionId: sid });
    let prev: string[] = [];
    if (s && s.state !== 'MAIN') {
      try { prev = JSON.parse(s.state); } catch { prev = []; }
    }
    const value = String(input).trim();
    let steps: string[];
    if (value === '0' || value === '*804#' || value === '') steps = [];
    else if (prev.length === 1 && prev[0] === '4') steps = ['4', value];
    else steps = [value];
    const reply = await this.reply(steps, phone, lang, callerUnits);
    if (reply.startsWith('END')) await this.sessions.delete({ sessionId: sid });
    else await this.sessions.save({ sessionId: sid, phone: phone || null, state: steps.length ? JSON.stringify(steps) : 'MAIN' });
    return { screen: reply.replace(/^(CON|END) /, ''), sessionEnded: reply.startsWith('END') };
  }
}

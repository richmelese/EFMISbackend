import { DEFAULT_SHARE, shareFromAmounts, shareFromDemand, splitTotal } from './product-split';
import { DemandTotal } from '../aggregation/entities/demand-total.entity';
import { seasonFromName } from '../seasons/season-calendar';
import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import PDFDocument from 'pdfkit';
import { PurchaseOrder, QuotaAdjustmentRequest, QuotaAllocation, QuotaLetter, QuotaRun } from './entities/quota.entities';
import { Region } from '../admin-units/entities/region.entity';
import { DemandDocument } from '../national/entities/demand-document.entities';
import { Signature } from '../signatures/entities/signature.entity';
import { RULES } from '../../common/constants/rules';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { fmtMT, nowStamp, sha256, shortId, stamp } from '../../common/utils/helpers';
import { assertInScope, assertUnitVisible, unitVisible } from '../../common/utils/scope';
import { AuditService } from '../audit/audit.service';
import { SignaturesService } from '../signatures/signatures.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { AggregationService } from '../aggregation/aggregation.service';
import { NationalFiguresService } from '../national/national-figures.service';
import { OutboxService } from '../outbox/outbox.service';
import { SignatureDto } from '../../common/dto/signature.dto';
import { AcknowledgePoDto, CreateLettersDto, CreateProcurementRequestDto, ProcurementStatusDto } from './dto/quota.dto';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

@Injectable()
export class QuotaLettersService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(QuotaLetter) private readonly letters: Repository<QuotaLetter>,
    @InjectRepository(PurchaseOrder) private readonly orders: Repository<PurchaseOrder>,
    @InjectRepository(Region) private readonly regions: Repository<Region>,
    @InjectRepository(DemandDocument) private readonly documents: Repository<DemandDocument>,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly aggregation: AggregationService,
    private readonly figures: NationalFiguresService,
    private readonly outbox: OutboxService
  ) {}

  async letterToFrontend(l: QuotaLetter) {
    const sig = l.signatureId ? await this.signatures.findById(l.signatureId) : null;
    return this.letterShape(l, sig);
  }

  private letterShape(l: QuotaLetter, sig: Signature | null) {
    const contentHash = sig ? `sha256:${sig.payloadHash}` : `sha256:${sha256(l.content ?? {})}`;
    const safeControlNo = l.controlNo.replace(/[^A-Za-z0-9]/g, '-');
    return {
      id: l.id,
      controlNo: l.controlNo,
      regionId: l.regionId,
      season: l.season,
      status: l.status,
      content: l.content,
      contentHash,
      signature: sig ? {
        signer: sig.signerName,
        role: sig.role,
        signedAt: sig.signedAt,
        hash: `sha256:${sig.signatureHash}`,
        method: sig.method
      } : null,
      watermark: l.signatureId ? 'Official Government Allocation' : 'Draft - Pending Signature',
      verificationCode: `VERIFY-MOA-QUOTA-${safeControlNo}`,
      createdAt: stamp(l.createdAt),
      readAt: stamp(l.readAt),
      acknowledgedAt: stamp(l.acknowledgedAt),
      acknowledgedBy: l.acknowledgedBy,
      printUrl: `/api/quota/letters/${l.id}/print`,
      pdfUrl: `/api/quota/letters/${l.id}/pdf`
    };
  }

  async createLetters(user: AuthUser, dto: CreateLettersDto, ctx: RequestContext) {
    let regions: Region[];
    if (dto.regionIds?.length) {
      const found = await this.regions.findBy({ id: In(dto.regionIds) });
      regions = dto.regionIds.map(id => found.find(r => r.id === id)).filter((r): r is Region => !!r);
    } else {
      regions = await this.regions.find({ order: { sort: 'ASC' } });
    }
    if (!regions.length) throw Errors.badRequest('No regions selected');
    const season = await this.settings.currentSeason();

    const ids = await this.ds.transaction(async m => {
      const out: string[] = [];

      // Determine baseline run if available
      let quotaRun: QuotaRun | null = null;
      if (dto.runId) {
        quotaRun = await m.getRepository(QuotaRun).findOneBy({ id: dto.runId });
      } else {
        quotaRun = await m.getRepository(QuotaRun).findOne({ where: { status: 'PUBLISHED' }, order: { createdAt: 'DESC' } });
      }

      for (const r of regions) {
        const regionLine = await m.getRepository(QuotaAllocation).findOne({
          where: { regionId: r.id, level: 'REGION', season }
        });
        const lines = await m.getRepository(QuotaAllocation).find({
          where: { regionId: r.id, parentId: regionLine?.id || `QA-${r.code}-REGION`, season },
          order: { id: 'ASC', createdAt: 'ASC' }
        });
        const count = await m.getRepository(QuotaLetter).count();
        const controlNo = `MOA/QUOTA/${new Date().getFullYear()}/${String(count + 1).padStart(4, '0')}`;

        // Get regional allocation numbers from run or fallback to region entity
        let q = r.quotaAllocationMt;
        let npsb = Math.round(q * RULES.productSplit.NPSB);
        let urea = Math.round(q * RULES.productSplit.UREA);
        let other = Math.max(0, q - npsb - urea);
        let w1 = Math.round(q * 0.40);
        let w2 = Math.round(q * 0.35);
        let w3 = Math.max(0, q - w1 - w2);

        const baseShare = shareFromAmounts(npsb, urea, other) ?? DEFAULT_SHARE;
        const runRows = (quotaRun?.results?.regions || quotaRun?.results?.rows) as any[];
        if (runRows) {
          const match = runRows.find((row: any) => row.regionId === r.id || row.code === r.code);
          if (match) {
            q = Number(match.provisionalQuotaMT ?? match.currentQuotaMT ?? q);
            npsb = Number(match.npsbMT ?? Math.round(q * RULES.productSplit.NPSB));
            urea = Number(match.ureaMT ?? Math.round(q * RULES.productSplit.UREA));
            other = Number(match.otherMT ?? Math.max(0, q - npsb - urea));
            if (match.deliveryWindows) {
              w1 = Number(match.deliveryWindows.window1MT ?? w1);
              w2 = Number(match.deliveryWindows.window2MT ?? w2);
              w3 = Number(match.deliveryWindows.window3MT ?? w3);
            }
          }
        }

        // The letter must show the quota as it stands now: the run snapshot plus any approved adjustments
        // (e.g. a regional appeal), which are already included in the region's current quota.
        const runShare = shareFromAmounts(npsb, urea, other) ?? baseShare;
        const effective = Number(r.quotaAllocationMt);
        if (Number.isFinite(effective) && effective > 0 && Math.abs(effective - q) > 1e-9) {
          q = effective;
          ({ NPSB: npsb, UREA: urea, OTHER: other } = splitTotal(q, runShare));
          w1 = Math.round(q * 0.40);
          w2 = Math.round(q * 0.35);
          w3 = Math.max(0, q - w1 - w2);
        }

        // Split by what the region actually requested (saved runs may still hold the old fixed 58/38/4 split)
        const demandRows = await m.getRepository(DemandTotal).find({
          where: { seasonId: seasonFromName(season)?.id || season, unitId: r.id, stage: 'REGION_APPROVED' }
        });
        const demandShare = shareFromDemand(demandRows);
        if (demandShare) ({ NPSB: npsb, UREA: urea, OTHER: other } = splitTotal(q, demandShare));

        const content = {
          letterhead: 'Federal Democratic Republic of Ethiopia - Ministry of Agriculture',
          mandate: 'Statutory Allocation under Proclamation No. 1078/2018',
          controlNo,
          to: `${r.name} Bureau of Agriculture`,
          regionId: r.id,
          regionName: r.name,
          season,
          subject: `Official Fertilizer Quota Allocation Directive for ${season} Planting Season`,
          introduction: `Following national demand consolidation, FTWG technical consensus, and ministerial approval, the Ministry of Agriculture hereby officially establishes and communicates the mandated fertilizer quota allocation for ${r.name} for the ${season} season.`,
          totalQuota: { totalMT: q, NPSB: npsb, UREA: urea, OTHER: other },
          deliveryWindows: {
            window1BasalMT: w1,
            window2MainMT: w2,
            window3LateMT: w3
          },
          allocationBreakdown: lines.map(l => ({
            recipient: l.recipientName,
            npsbMT: l.npsbMt,
            ureaMT: l.ureaMt,
            otherMT: l.otherMt,
            deliveryWindow: l.deliveryWindow
          })),
          deliverySchedule: 'Mandated 3-month delivery windows: Window 1 (40% basal), Window 2 (35% main top-dressing), Window 3 (25% buffer stock)',
          termsAndConditions: [
            'Payment through approved bank credit / TeleBirr financial channels',
            'Monthly distribution reporting to MoA via EFMIS digital records',
            'ESA quality standards (ES 684:2024) apply; ECAE inspection mandatory at depot reception',
            'Mandatory digital acknowledgement of this directive in EFMIS within 48 hours'
          ],
          reminders: [
            'Acknowledge receipt of this letter in EFMIS within 48 hours',
            'Complete downward allocation to Zones, Woredas and PCs before the Window 1 delivery opening'
          ],
          signatory: 'State Minister, Ministry of Agriculture',
          cc: [
            'Federal Technical Working Group (FTWG)',
            'Ethiopian Agricultural Businesses Corporation (EABC)',
            'Agricultural Transformation Institute (ATI)',
            'Zone and Woreda Agriculture Offices'
          ],
          footer: 'Official Government Directive - Proclamation No. 1078/2018. Inquiries: National Input Planning Directorate, MoA.'
        };

        const id = shortId('QL');
        let signatureId: string | null = null;
        let status = 'DRAFT';

        // Sign if credentials provided
        if (dto.pin || dto.password) {
          const signature = await this.signatures.sign(user, dto, 'QUOTA_LETTER', id, content, m);
          signatureId = signature.id;
          status = 'SENT';

          // Enqueue outbox dispatch to regional bureau heads
          await this.outbox.enqueue({
            channel: 'EMAIL',
            payload: {
              target: 'REGIONAL_BUREAU_HEADS',
              type: 'QUOTA_LETTER_DISPATCHED',
              letterId: id,
              controlNo,
              regionId: r.id,
              season,
              allocatedMt: q,
              byFertilizer: { NPSB: npsb, UREA: urea, OTHER: other },
              deliverySchedule: content.deliveryWindows,
              action: 'ACKNOWLEDGE_REGIONAL_QUOTA'
            },
            dedupeKey: `QUOTA-LETTER-${id}`
          }, m);
        }

        await m.getRepository(QuotaLetter).insert({
          id,
          controlNo,
          regionId: r.id,
          season,
          content: content as any,
          status,
          signatureId,
          createdBy: user.name
        });

        if (signatureId) {
          await this.notifications.notify({
            role: 'REGION',
            unitId: r.id,
            title: 'Electronic Quota Letter Dispatched',
            message: `${controlNo}: Quota allocation for ${r.name} (${q} MT). Please acknowledge receipt.`,
            link: `/quota/letters/${id}`,
            channels: ['IN_APP', 'EMAIL']
          }, m);
        }

        await this.audit.record(user, 'QUOTA_LETTER_ISSUED', id, { controlNo, regionId: r.id, signatureId, allocatedMt: q }, ctx, m);
        out.push(id);
      }
      return out;
    });

    const created: any[] = [];
    for (const id of ids) created.push(await this.letterToFrontend((await this.letters.findOneBy({ id }))!));
    return created;
  }

  async signLetter(user: AuthUser, id: string, dto: SignatureDto, ctx: RequestContext) {
    const l = await this.letters.findOneBy({ id });
    if (!l) throw Errors.notFound('Quota letter');
    if (l.signatureId) throw Errors.conflict('Quota letter is already digitally signed');

    const region = await this.regions.findOneBy({ id: l.regionId });
    const regionName = region?.name || l.regionId;

    await this.ds.transaction(async m => {
      const signature = await this.signatures.sign(user, dto, 'QUOTA_LETTER', l.id, l.content, m);
      await m.getRepository(QuotaLetter).update(
        { id: l.id },
        { signatureId: signature.id, status: 'SENT' }
      );

      // Enqueue Outbox Dispatch to REGIONAL_BUREAU_HEADS
      await this.outbox.enqueue({
        channel: 'EMAIL',
        payload: {
          target: 'REGIONAL_BUREAU_HEADS',
          type: 'QUOTA_LETTER_DISPATCHED',
          letterId: l.id,
          controlNo: l.controlNo,
          regionId: l.regionId,
          season: l.season,
          allocatedMt: l.content?.totalQuota?.totalMT,
          byFertilizer: l.content?.totalQuota,
          deliverySchedule: l.content?.deliveryWindows,
          action: 'ACKNOWLEDGE_REGIONAL_QUOTA'
        },
        dedupeKey: `QUOTA-LETTER-${l.id}`
      }, m);

      await this.notifications.notify({
        role: 'REGION',
        unitId: l.regionId,
        title: 'Electronic Quota Letter Dispatched',
        message: `${l.controlNo}: Quota allocation for ${regionName}. Please acknowledge receipt under Proclamation No. 1078/2018.`,
        link: `/quota/letters/${l.id}`,
        channels: ['IN_APP', 'EMAIL']
      }, m);

      await this.audit.record(user, 'QUOTA_LETTER_SIGNED', l.id, { controlNo: l.controlNo, signatureId: signature.id }, ctx, m);
    });

    return this.letterToFrontend((await this.letters.findOneBy({ id: l.id }))!);
  }

  async listLetters(user: AuthUser) {
    const rows = (await this.letters.find({ order: { createdAt: 'DESC' } })).filter(l => unitVisible(user, { regionId: l.regionId }));
    const sigIds = rows.map(r => r.signatureId).filter(Boolean) as string[];
    const sigs = sigIds.length ? await this.ds.getRepository(Signature).findBy({ id: In(sigIds) }) : [];
    return rows.map(l => this.letterShape(l, sigs.find(s => s.id === l.signatureId) || null));
  }

  private async letterFor(user: AuthUser, id: string, act = false) {
    const l = await this.letters.findOneBy({ id });
    if (!l) throw Errors.notFound('Quota letter');
    if (act) assertInScope(user, { regionId: l.regionId }, 'quota letter');
    else assertUnitVisible(user, { regionId: l.regionId }, 'quota letter');
    return l;
  }

  async getLetter(user: AuthUser, id: string) {
    const l = await this.letterFor(user, id);
    if (user.role === 'REGION' && !l.readAt) {
      const nextStatus = l.status === 'ACKNOWLEDGED' ? l.status : 'READ';
      await this.letters.update({ id: l.id }, { readAt: new Date(), status: nextStatus });
      l.readAt = new Date();
      l.status = nextStatus;
    }
    return this.letterToFrontend(l);
  }

  async printLetter(user: AuthUser, id: string): Promise<string> {
    const l = await this.letterToFrontend(await this.letterFor(user, id));
    const c = l.content || {};
    const tq = c.totalQuota || {};
    const dw = c.deliveryWindows || {};
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(l.controlNo)}</title>
<style>body{font-family:Georgia,serif;max-width:780px;margin:40px auto;color:#111;position:relative}h1{font-size:18px;text-align:center}
.wm{position:fixed;top:40%;left:15%;font-size:72px;color:rgba(0,120,60,.08);transform:rotate(-30deg)}table{width:100%;border-collapse:collapse;margin:16px 0}td,th{border:1px solid #999;padding:6px;font-size:13px}
.meta{display:flex;justify-content:space-between;font-size:13px}.sig{margin-top:40px;font-size:13px;border-top:1px dashed #ccc;padding-top:12px}</style></head><body>
<div class="wm">${esc(l.watermark)}</div><h1>${esc(c.letterhead)}</h1>
<div class="meta"><span>Ref: ${esc(l.controlNo)}</span><span>Date: ${esc(l.createdAt)}</span></div>
<p>To: ${esc(c.to)}</p><p><b>Subject: ${esc(c.subject)}</b></p><p>${esc(c.introduction)}</p>
<h3>1. Quota Breakdown</h3>
<table><tr><th>Fertilizer</th><th>Quantity (MT)</th></tr>${['NPSB', 'UREA', 'OTHER'].filter(k => k !== 'OTHER' || Number(tq[k] ?? 0) > 0).map(k => `<tr><td>${k}</td><td>${esc(Number(tq[k] ?? 0).toLocaleString('en-US'))}</td></tr>`).join('')}
<tr><th>Total</th><th>${esc(Number(tq.totalMT ?? 0).toLocaleString('en-US'))}</th></tr></table>
<h3>2. Mandated 3-Month Delivery Schedule</h3>
<ul>
  <li>Window 1 (Urgent / Meher Basal - 40%): ${esc(Number(dw.window1BasalMT ?? 0).toLocaleString('en-US'))} MT</li>
  <li>Window 2 (Main Season Distribution - 35%): ${esc(Number(dw.window2MainMT ?? 0).toLocaleString('en-US'))} MT</li>
  <li>Window 3 (Late Top-Dressing & Buffer - 25%): ${esc(Number(dw.window3LateMT ?? 0).toLocaleString('en-US'))} MT</li>
</ul>
<h3>Terms and conditions</h3><ul>${(c.termsAndConditions || []).map((t: string) => `<li>${esc(t)}</li>`).join('')}</ul>
<h3>Reminders</h3><ul>${(c.reminders || []).map((t: string) => `<li>${esc(t)}</li>`).join('')}</ul>
<div class="sig">Electronically signed by ${esc(l.signature?.signer ?? 'Pending Signature')} (${esc(c.signatory)}) on ${esc(l.signature?.signedAt ?? 'Pending')}<br>Signature: ${esc(l.signature?.hash ?? 'Unsigned')}<br>Verification: ${esc(l.verificationCode)}<br>CC: ${esc((c.cc || []).join(', '))}</div>
<p style="font-size:11px;margin-top:30px">${esc(c.footer)}</p></body></html>`;
  }

  async exportPdf(user: AuthUser, id: string): Promise<{ buffer: Buffer; filename: string }> {
    const l = await this.letterFor(user, id);
    const sig = l.signatureId ? await this.signatures.findById(l.signatureId) : null;
    const region = await this.regions.findOneBy({ id: l.regionId });
    const regionName = region?.name || l.regionId;
    const c = l.content || {};
    const tq = c.totalQuota || {};
    const dw = c.deliveryWindows || {};

    const pdf = new PDFDocument({
      size: 'A4',
      margin: 40,
      bufferPages: true,
      info: {
        Title: `Quota Allocation Letter - ${l.controlNo}`,
        Author: 'FDRE Ministry of Agriculture'
      }
    });

    const chunks: Buffer[] = [];
    pdf.on('data', chunk => chunks.push(chunk));
    const done = new Promise<Buffer>((resolve, reject) => {
      pdf.on('end', () => resolve(Buffer.concat(chunks)));
      pdf.on('error', reject);
    });

    const left = pdf.page.margins.left;
    const width = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;

    // Header
    pdf.font('Helvetica-Bold').fontSize(13).text('FEDERAL DEMOCRATIC REPUBLIC OF ETHIOPIA', left, 40, { align: 'center', width });
    pdf.fontSize(11).text('MINISTRY OF AGRICULTURE', { align: 'center', width });
    pdf.font('Helvetica').fontSize(9).fillColor('#555').text('Agricultural Input Marketing & Quota Administration Directorate', { align: 'center', width });
    pdf.moveDown(0.4);
    pdf.moveTo(left, pdf.y).lineTo(left + width, pdf.y).strokeColor('#166534').lineWidth(1.5).stroke();
    pdf.moveDown(0.6);

    // Document Title
    pdf.fillColor('#000').font('Helvetica-Bold').fontSize(12).text('OFFICIAL FERTILIZER QUOTA ALLOCATION DIRECTIVE', left, pdf.y, { align: 'center', width });
    pdf.font('Helvetica').fontSize(8.5).fillColor('#444').text(`Ref: ${l.controlNo}   |   Season: ${l.season}   |   Status: ${l.status}`, { align: 'center', width });
    pdf.font('Helvetica-Oblique').fontSize(8).fillColor('#166534').text('Issued pursuant to Proclamation No. 1078/2018 and National Agricultural Input Directives', { align: 'center', width });
    pdf.moveDown(0.8);

    // Recipient Box
    pdf.rect(left, pdf.y, width, 36).fillAndStroke('#f8fafc', '#cbd5e1');
    const boxY = pdf.y + 6;
    pdf.font('Helvetica-Bold').fontSize(9).fillColor('#0f172a').text(`TO: ${regionName.toUpperCase()} REGIONAL BUREAU OF AGRICULTURE`, left + 10, boxY);
    pdf.font('Helvetica').fontSize(8.5).fillColor('#334155').text(`SUBJECT: Mandated Fertilizer Quota Allocation & Delivery Schedule (${l.season})`, left + 10, boxY + 14);
    pdf.y = boxY + 36;
    pdf.moveDown(0.6);

    // Executive Introduction
    pdf.font('Helvetica').fontSize(8.5).fillColor('#111827').text(
      c.introduction || `Following national demand consolidation, FTWG technical consensus, and ministerial approval, the Ministry of Agriculture hereby communicates the official fertilizer quota allocation for ${regionName} for the ${l.season} season.`,
      left, pdf.y, { width, lineGap: 2 }
    );
    pdf.moveDown(0.6);

    // Section 1: Quota Allocation Table
    pdf.font('Helvetica-Bold').fontSize(10).fillColor('#166534').text('1. MANDATED REGIONAL QUOTA ALLOCATION (METRIC TONS)', left);
    pdf.font('Helvetica-Bold').fontSize(8).fillColor('#000');
    const tableY = pdf.y + 4;
    pdf.text('Fertilizer Specification', left, tableY, { width: 220 });
    pdf.text('Quantity (MT)', left + 225, tableY, { width: 110, align: 'right' });
    pdf.text('Share of Quota', left + 345, tableY, { width: 80, align: 'right' });
    pdf.text('Procurement Modality', left + 435, tableY, { width: width - 435 });

    pdf.moveTo(left, tableY + 12).lineTo(left + width, tableY + 12).strokeColor('#94a3b8').lineWidth(0.5).stroke();
    pdf.y = tableY + 15;
    pdf.font('Helvetica').fontSize(8).fillColor('#0f172a');

    const totalMT = Number(tq.totalMT || 0);
    const fertRows = [
      { name: 'NPS / NPSB Complex', mt: Number(tq.NPSB || 0), modality: 'ICB International Tender' },
      { name: 'Granular Urea (46% N)', mt: Number(tq.UREA || 0), modality: 'ICB & Framework Agreement' },
      { name: 'Specialized Blends & Other', mt: Number(tq.OTHER || 0), modality: 'Selective / Domestic' }
    ].filter((f) => f.mt > 0 || f.name.startsWith('NPS') || f.name.startsWith('Granular'));

    for (const r of fertRows) {
      const rowY = pdf.y;
      const share = totalMT > 0 ? ((r.mt / totalMT) * 100).toFixed(1) + '%' : '0.0%';
      pdf.text(r.name, left, rowY, { width: 220 });
      pdf.text(r.mt.toLocaleString('en-US'), left + 225, rowY, { width: 110, align: 'right' });
      pdf.text(share, left + 345, rowY, { width: 80, align: 'right' });
      pdf.text(r.modality, left + 435, rowY, { width: width - 435 });
      pdf.y = rowY + 12;
    }
    // Total row
    pdf.moveTo(left, pdf.y).lineTo(left + width, pdf.y).strokeColor('#cbd5e1').lineWidth(0.5).stroke();
    pdf.y += 2;
    const totY = pdf.y;
    pdf.font('Helvetica-Bold').fontSize(8.5);
    pdf.text('TOTAL REGIONAL ALLOCATION', left, totY, { width: 220 });
    pdf.text(totalMT.toLocaleString('en-US') + ' MT', left + 225, totY, { width: 110, align: 'right' });
    pdf.text('100.0%', left + 345, totY, { width: 80, align: 'right' });
    pdf.text('State Mandate', left + 435, totY, { width: width - 435 });
    pdf.y = totY + 14;
    pdf.moveDown(0.6);

    // Section 2: Mandated 3-Month Delivery Schedule
    pdf.font('Helvetica-Bold').fontSize(10).fillColor('#166534').text('2. MANDATED 3-MONTH AGRONOMIC DELIVERY WINDOWS (REQ-1.4-005)', left);
    pdf.moveDown(0.3);

    const colWidth = Math.floor(width / 3) - 6;
    const w1MT = Number(dw.window1BasalMT || Math.round(totalMT * 0.40));
    const w2MT = Number(dw.window2MainMT || Math.round(totalMT * 0.35));
    const w3MT = Number(dw.window3LateMT || Math.max(0, totalMT - w1MT - w2MT));
    const winY = pdf.y;

    const windows = [
      { title: 'Window 1: Urgent Basal', pct: '40%', mt: w1MT, desc: 'Meher planting & early application' },
      { title: 'Window 2: Main Season', pct: '35%', mt: w2MT, desc: 'Main vegetative top-dressing' },
      { title: 'Window 3: Buffer & Late', pct: '25%', mt: w3MT, desc: 'Late dressing & regional reserve' }
    ];

    windows.forEach((w, i) => {
      const wx = left + i * (colWidth + 9);
      pdf.rect(wx, winY, colWidth, 42).fillAndStroke('#f1f5f9', '#cbd5e1');
      pdf.font('Helvetica-Bold').fontSize(8).fillColor('#0f172a').text(`${w.title} (${w.pct})`, wx + 6, winY + 6, { width: colWidth - 12 });
      pdf.font('Helvetica-Bold').fontSize(10).fillColor('#166534').text(`${w.mt.toLocaleString('en-US')} MT`, wx + 6, winY + 17, { width: colWidth - 12 });
      pdf.font('Helvetica').fontSize(6.5).fillColor('#64748b').text(w.desc, wx + 6, winY + 30, { width: colWidth - 12 });
    });

    pdf.y = winY + 48;
    pdf.moveDown(0.6);

    // Section 3: Statutory Directives & Mandatory Terms
    pdf.font('Helvetica-Bold').fontSize(10).fillColor('#166534').text('3. STATUTORY DIRECTIVES & MANDATORY TERMS', left);
    pdf.font('Helvetica').fontSize(7.5).fillColor('#334155');
    pdf.moveDown(0.3);
    const terms: string[] = c.termsAndConditions || [
      'Strict downstream allocation to Zones, Woredas, and Primary Cooperatives must be recorded digitally in EFMIS.',
      'Payment settlement via approved commercial bank credit instruments / TeleBirr digital channels.',
      'Quality standards: Mandatory ESA Standard ES 684:2024 compliance and ECAE inspection at depot reception.',
      'Mandatory receipt acknowledgement in EFMIS within 48 hours of dispatch.'
    ];
    terms.forEach((t, i) => {
      pdf.text(`${i + 1}. ${t}`, left + 8, pdf.y, { width: width - 16, lineGap: 1.5 });
    });
    pdf.moveDown(0.6);

    // Section 4: Ministerial Digital Signature Block
    pdf.font('Helvetica-Bold').fontSize(10).fillColor('#166534').text('4. MINISTERIAL DIGITAL SIGNATURE & STATUTORY SEAL', left);
    pdf.moveDown(0.3);

    const sigBoxY = pdf.y;
    pdf.rect(left, sigBoxY, width, 48).fillAndStroke(sig ? '#f0fdf4' : '#fffbeb', sig ? '#86efac' : '#fde68a');

    pdf.font('Helvetica-Bold').fontSize(8.5).fillColor('#0f172a');
    if (sig) {
      pdf.text(`Digitally Signed by: ${sig.signerName} (${c.signatory || 'State Minister, Ministry of Agriculture'})`, left + 10, sigBoxY + 7);
      pdf.font('Helvetica').fontSize(7.5).fillColor('#166534').text(`Timestamp: ${sig.signedAt}   |   Signing Method: ${sig.method} E-Signature Verification`, left + 10, sigBoxY + 18);
      pdf.font('Courier').fontSize(6.5).fillColor('#374151');
      pdf.text(`Signature Hash: sha256:${sig.signatureHash}`, left + 10, sigBoxY + 28);
      pdf.font('Helvetica-Oblique').fontSize(6.5).fillColor('#15803d');
      pdf.text('Enforceable legal instrument pursuant to Federal Electronic Signature Proclamation No. 1078/2018.', left + 10, sigBoxY + 37);
    } else {
      pdf.text('STATUS: PENDING MINISTERIAL DIGITAL SIGNATURE', left + 10, sigBoxY + 10);
      pdf.font('Helvetica').fontSize(7.5).fillColor('#b45309').text('This document is a provisional draft and has not yet been sealed with a binding ministerial digital signature.', left + 10, sigBoxY + 22);
    }

    // Watermark & Footers on all pages
    const watermarkText = sig ? 'OFFICIAL GOVERNMENT ALLOCATION' : 'DRAFT - FOR REVIEW ONLY';
    const watermarkColor = sig ? '#166534' : '#b91c1c';
    const safeControlNo = l.controlNo.replace(/[^A-Za-z0-9]/g, '-');
    const payloadHash = sig ? sig.payloadHash : sha256(l.content ?? {});

    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);

      // Watermark
      pdf.save();
      pdf.fontSize(32).fillColor(watermarkColor).opacity(0.06);
      pdf.rotate(-25, { origin: [pdf.page.width / 2, pdf.page.height / 2] });
      pdf.text(watermarkText, 50, pdf.page.height / 2 - 25, { align: 'center', width: pdf.page.width - 100 });
      pdf.restore();

      // Footer
      pdf.page.margins.bottom = 0;
      pdf.font('Helvetica').fontSize(7).fillColor('#64748b').text(
        `Verification Code: VERIFY-MOA-QUOTA-${safeControlNo}   |   Content SHA-256: ${payloadHash.slice(0, 24)}...   |   Page ${i + 1} of ${range.count}`,
        left, pdf.page.height - 24, { width, align: 'center', lineBreak: false }
      );
    }

    pdf.end();
    const buffer = await done;
    return {
      buffer,
      filename: `quota-letter-${safeControlNo}.pdf`
    };
  }

  async acknowledgeLetter(user: AuthUser, id: string, ctx: RequestContext) {
    const l = await this.letterFor(user, id, true);
    if (l.status === 'ACKNOWLEDGED') throw Errors.conflict('Letter already acknowledged');
    const now = new Date();
    await this.ds.transaction(async m => {
      await m.getRepository(QuotaLetter).update(
        { id: l.id },
        { status: 'ACKNOWLEDGED', acknowledgedAt: now, acknowledgedBy: user.name, readAt: l.readAt ?? now }
      );
      await this.audit.record(user, 'QUOTA_LETTER_ACKNOWLEDGED', l.id, { controlNo: l.controlNo, acknowledgedBy: user.name }, ctx, m);
      await this.notifications.notify({
        role: 'MOA',
        title: 'Quota Letter Acknowledged',
        message: `${l.controlNo} formally acknowledged by ${user.name} (${l.regionId})`
      }, m);
    });
    return this.letterToFrontend((await this.letters.findOneBy({ id: l.id }))!);
  }

  poToFrontend(p: PurchaseOrder) {
    return {
      id: p.id, controlNo: p.controlNo, season: p.season, status: p.status, priority: p.priority, payload: p.payload, history: p.history || [],
      createdBy: p.createdBy, createdAt: stamp(p.createdAt), updatedAt: stamp(p.updatedAt)
    };
  }

  private latestDocument() {
    return this.documents.findOne({ where: {}, order: { createdAt: 'DESC', version: 'DESC' } });
  }

  async createProcurementRequest(user: AuthUser, dto: CreateProcurementRequestDto, ctx: RequestContext) {
    const priority = dto.priority || 'STANDARD', modality = dto.modality || 'OPEN_BID', override = dto.override ?? false;
    const doc = await this.latestDocument();
    if ((!doc || doc.status !== 'FINAL') && !override) {
      throw Errors.conflict('The national demand document must be FINAL (fully signed) before a procurement request is generated. Use override with a reason for exceptional circumstances.');
    }
    if (override && !dto.overrideReason) throw Errors.badRequest('overrideReason is required for a manual override');
    const net = await this.figures.netImport();
    const summary = await this.aggregation.nationalSummary();
    const season = await this.settings.currentSeason();
    const regions = await this.regions.find({ order: { sort: 'ASC' } });

    const regionalTotal = regions.reduce((s, r) => s + (Number(r.quotaAllocationMt) || 0), 0);
    const baseRequirement = (net.netImportRequirementMT && net.netImportRequirementMT > 0)
      ? net.netImportRequirementMT
      : (regionalTotal || 2350000);

    // Approved appeals/adjustments give regions more (or less) quota, and that must be procured too
    const approved = await this.ds.getRepository(QuotaAdjustmentRequest).find({
      where: { status: In(['APPROVED', 'PARTIALLY_APPROVED', 'APPEAL_APPROVED']) }
    });
    const adjustmentMT = approved.reduce((sum, a) => {
      const amt = Number(a.decisionMt || 0);
      return sum + (a.direction === 'DECREASE' ? -amt : amt);
    }, 0);
    const totalRequirement = Math.max(0, Math.round((baseRequirement + adjustmentMT) * 100) / 100);

    // Product split follows what the regions actually requested (weighted by their quotas)
    const demandRows = await this.ds.getRepository(DemandTotal).find({
      where: { seasonId: seasonFromName(season)?.id || season, stage: 'REGION_APPROVED' }
    });
    let wN = 0, wU = 0, wO = 0, wT = 0;
    for (const r of regions) {
      const q = Number(r.quotaAllocationMt) || 0;
      const sh = q > 0 ? shareFromDemand(demandRows.filter(t => t.unitId === r.id)) : null;
      if (!sh) continue;
      wN += q * sh.NPSB; wU += q * sh.UREA; wO += q * sh.OTHER; wT += q;
    }
    const nationalShare = wT > 0 ? { NPSB: wN / wT, UREA: wU / wT, OTHER: wO / wT } : { NPSB: 0.6, UREA: 0.4, OTHER: 0 };
    const { UREA: ureaMT, NPSB: npsbMT, OTHER: otherMT } = splitTotal(totalRequirement, nationalShare);

    const baseSchedule = (net.suggestedProcurementSchedule && net.suggestedProcurementSchedule.length > 0 && (net.suggestedProcurementSchedule[0]?.mt ?? 0) > 0)
      ? net.suggestedProcurementSchedule
      : [
          { window: 'Window 1 (Urgent / Meher Basal & Top-Dressing)', sharePct: 40, mt: 0 },
          { window: 'Window 2 (Main Season Distribution)', sharePct: 35, mt: 0 },
          { window: 'Window 3 (Late Top-Dressing & Buffer Stock)', sharePct: 25, mt: 0 }
        ];
    // Keep each window's share, applied to the corrected total
    const schedule = baseSchedule.map((w: any, i: number, all: any[]) => {
      const mt = i < all.length - 1
        ? Math.round(totalRequirement * (Number(w.sharePct) / 100))
        : Math.max(0, totalRequirement - all.slice(0, -1).reduce((sum: number, x: any) => sum + Math.round(totalRequirement * (Number(x.sharePct) / 100)), 0));
      return { ...w, mt };
    });

    const fertilizerPayload = {
      NPSB: { grossMT: npsbMT, netImportMT: npsbMT, usableCarryOverMT: 0 },
      UREA: { grossMT: ureaMT, netImportMT: ureaMT, usableCarryOverMT: 0 },
      OTHER: { grossMT: otherMT, netImportMT: otherMT, usableCarryOverMT: 0 }
    };

    const result = await this.ds.transaction(async m => {
      const count = await m.getRepository(PurchaseOrder).count();
      const controlNo = `MOA/EABC/PO/${new Date().getFullYear()}/${String(count + 1).padStart(4, '0')}`;
      const payload = {
        documentControlNo: controlNo, season, issuedBy: 'Ministry of Agriculture', to: 'Ethiopian Agricultural Businesses Corporation (EABC)',
        demandDocument: doc ? { id: doc.id, documentNo: doc.docNo, status: doc.status } : null,
        grossNationalDemand: { totalMT: net.grossNationalDemandMT || totalRequirement, byFertilizer: summary.byFertilizer || { NPSB: npsbMT, UREA: ureaMT, OTHER: otherMT } },
        netImportRequirement: { totalMT: totalRequirement, byFertilizer: fertilizerPayload },
        netImportRequirementMT: totalRequirement,
        baseNetImportMT: baseRequirement,
        approvedAdjustmentMT: adjustmentMT,
        byFertilizer: fertilizerPayload,
        regionalQuotaSummary: regions.map(r => ({ regionId: r.id, region: r.name, quotaMT: r.quotaAllocationMt })),
        procurementSchedule: schedule,
        procurementModality: modality, deliveryPriority: priority,
        qualitySpecifications: 'ESA Standard ES 684:2024; ECAE pre-shipment & destination inspection mandatory',
        termsAndConditions: ['Payment via LC through CBE', 'Delivery DAP Djibouti / Mojo dry port', 'Quality claims per ESA standards'],
        contact: 'MoA National Input Planning Directorate - procurement@moa.gov.et',
        manualOverride: override ? { reason: dto.overrideReason, by: user.name } : null
      };
      const id = shortId('PO');
      const signature = await this.signatures.sign(user, dto, 'PROCUREMENT_REQUEST', id, payload, m);
      const at = nowStamp();
      await m.getRepository(PurchaseOrder).insert({
        id, controlNo, season, payload: payload as any, status: 'SENT', priority,
        history: [{ status: 'GENERATED', at, by: user.name }, { status: 'SENT', at, by: 'EFMIS → EABC API' }], signatureId: signature.id, createdBy: user.name
      });

      // Enqueue outbox dispatch to EABC_PROCUREMENT
      await this.outbox.enqueue({
        channel: 'EMAIL',
        payload: {
          target: 'EABC_PROCUREMENT',
          type: 'PURCHASE_ORDER_TRANSMITTED',
          poId: id,
          controlNo,
          season,
          netImportRequirementMT: totalRequirement,
          byFertilizer: fertilizerPayload,
          procurementSchedule: schedule,
          procurementModality: modality,
          priority,
          action: 'INITIATE_IMPORT_TENDERS'
        },
        dedupeKey: `PURCHASE-ORDER-${id}`
      }, m);

      await this.audit.record(user, 'PROCUREMENT_REQUEST_TRANSMITTED', id, { controlNo, netImportMT: totalRequirement, signatureId: signature.id }, ctx, m);
      await this.notifications.notify({
        role: 'EABC', title: 'New procurement request from MoA', message: `${controlNo}: net import ${fmtMT(totalRequirement)} (${priority})`,
        link: `/procurement/requests/${id}`, channels: ['IN_APP', 'EMAIL']
      }, m);
      return { id, signature };
    });
    return { ...this.poToFrontend((await this.orders.findOneBy({ id: result.id }))!), signature: result.signature, message: 'Automatic Purchase Order generated & transmitted to EABC!' };
  }

  async listProcurementRequests() {
    return (await this.orders.find({ order: { createdAt: 'DESC' } })).map(p => this.poToFrontend(p));
  }

  async getProcurementRequest(id: string) {
    const p = await this.orders.findOneBy({ id });
    if (!p) throw Errors.notFound('Procurement request');
    return this.poToFrontend(p);
  }

  async acknowledgeProcurementRequest(user: AuthUser, id: string, dto: AcknowledgePoDto, ctx: RequestContext) {
    const p = await this.orders.findOneBy({ id });
    if (!p) throw Errors.notFound('Procurement request');
    if (p.status === 'ACKNOWLEDGED') throw Errors.conflict('Purchase order already acknowledged');

    const note = dto.note || (dto.tenderReference ? `Tender reference logged: ${dto.tenderReference}` : 'Acknowledged by EABC');
    await this.ds.transaction(async m => {
      const history = [...(p.history || []), { status: 'ACKNOWLEDGED', at: nowStamp(), by: user.name, note, tenderReference: dto.tenderReference || null }];
      await m.getRepository(PurchaseOrder).update({ id: p.id }, { status: 'ACKNOWLEDGED', history });
      await this.audit.record(user, 'PROCUREMENT_REQUEST_ACKNOWLEDGED', p.id, { controlNo: p.controlNo, tenderReference: dto.tenderReference, note }, ctx, m);
      await this.notifications.notify({
        role: 'MOA',
        title: 'EABC: Purchase Order Acknowledged',
        message: `${p.controlNo} acknowledged by EABC (${dto.tenderReference || 'Tender initiated'})`
      }, m);
    });
    return this.poToFrontend((await this.orders.findOneBy({ id: p.id }))!);
  }

  async updateProcurementStatus(user: AuthUser, id: string, dto: ProcurementStatusDto, ctx: RequestContext) {
    const p = await this.orders.findOneBy({ id });
    if (!p) throw Errors.notFound('Procurement request');
    if (dto.status === 'CLARIFICATION_REQUESTED' && !dto.note && !dto.notes) throw Errors.badRequest('Describe the clarification needed');
    const note = dto.note || dto.notes || (dto.status === 'TENDER_INITIATED' ? 'International competitive bidding tender launched' : dto.status === 'VESSEL_ALLOCATED' ? `Vessel allocated: ${dto.vesselName || 'MV Abbay II'} (ETA Mojo: ${dto.etaMojo || '2026-09-15'})` : null);
    await this.ds.transaction(async m => {
      const history = [...(p.history || []), { status: dto.status, at: nowStamp(), by: user.name, note }];
      const payload = p.payload || {};
      if (dto.tenderReference) payload.tenderReference = dto.tenderReference;
      if (dto.vesselName) payload.vesselName = dto.vesselName;
      if (dto.etaMojo) payload.etaMojo = dto.etaMojo;
      await m.getRepository(PurchaseOrder).update({ id: p.id }, { status: dto.status, history, payload });
      await this.audit.record(user, `PROCUREMENT_REQUEST_${dto.status}`, p.id, { note, tenderReference: dto.tenderReference, vesselName: dto.vesselName, etaMojo: dto.etaMojo }, ctx, m);
      await this.notifications.notify({
        role: 'MOA', title: `EABC: procurement request ${dto.status.toLowerCase().replace('_', ' ')}`, message: `${p.controlNo}${note ? ': ' + note : ''}`
      }, m);
    });
    return this.poToFrontend((await this.orders.findOneBy({ id: p.id }))!);
  }
}

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { createHash } from "crypto";
import { DataSource, In, LessThan, Repository } from "typeorm";
import type { DocumentChecksConfig } from "../../config/configuration";
import { AuthUser, RequestContext } from "../../common/types/auth-user";
import { Errors } from "../../common/utils/errors";
import { shortId, stamp } from "../../common/utils/helpers";
import { AuditService } from "../audit/audit.service";
import { StorageService } from "../storage/storage.service";
import { objectKey, retentionUntil } from "../storage/storage.types";
import { FarmerDocument } from "./entities/farmer-document.entity";
import { Farmer } from "./entities/farmer.entity";
import { FarmersService, UploadedDoc } from "./farmers.service";
import { FarmerDocumentDto } from "./dto/farmer-view.dto";
import {
  RemoveDocumentDto,
  UploadDocumentDto,
  WithdrawConsentDto,
} from "./dto/farmer.dto";
import {
  CONSENT_TEXT_VERSION,
  DOCUMENT_TYPES,
  DocumentType,
  FileKind,
  measureImage,
  PDF_TYPES,
  QUALITY_MESSAGES,
  qualityProblems,
  SINGLE_TYPES,
  sniff,
} from "./document-checks";

const EXT: Record<FileKind, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "application/pdf": ".pdf",
};

/** SHA-256 of the file's bytes (integrity of the stored file; REQ-1.1-002 "hash comparison"). */
export const fileHash = (buf: Buffer): string =>
  createHash("sha256").update(buf).digest("hex");

/**
 * Farmer documents (REQ-1.1-002, REQ-1.1-005): upload with consent and checks (type, resolution, quality),
 * replacement of a single document by a newer one, removal of one document, audited download, withdrawal of consent,
 * and deletion of withdrawn
 * documents once their write-once retention has ended.
 */
@Injectable()
export class FarmerDocumentsService {
  private readonly logger = new Logger("FarmerDocuments");

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(FarmerDocument)
    private readonly docs: Repository<FarmerDocument>,
    private readonly farmers: FarmersService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  view(d: FarmerDocument): FarmerDocumentDto {
    return {
      id: d.id,
      docType: d.docType,
      farmId: d.farmId,
      fileName: d.fileName,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      sha256: d.sha256,
      status: d.status,
      replacedBy: d.replacedBy,
      consentAt: stamp(d.consentAt),
      consentTextVersion: d.consentTextVersion,
      uploadedAt: stamp(d.createdAt),
      url: `/api/farmers/${d.farmerId}/documents/${d.id}/file`,
    };
  }

  /** What is wrong with the file for this document type: 415 for a file type that is never accepted, 422 otherwise. */
  private async check(
    file: UploadedDoc,
    docType: DocumentType,
  ): Promise<FileKind> {
    const kind = sniff(file.buffer);
    if (!kind)
      throw Errors.unsupportedMedia("Only JPEG, PNG or PDF files are accepted");
    if (kind === "application/pdf") {
      if (!PDF_TYPES.includes(docType)) {
        const message =
          "A PDF is accepted only for a land certificate; take a photo (JPEG or PNG) of this document";
        throw Errors.unprocessable(message, [
          { field: "file", code: "PDF_NOT_ALLOWED", message },
        ]);
      }
      return kind;
    }
    let measured;
    try {
      measured = await measureImage(file.buffer);
    } catch {
      const message =
        "The image cannot be read; it may be damaged. Take the photo again.";
      throw Errors.unprocessable(message, [
        { field: "file", code: "UNREADABLE", message },
      ]);
    }
    const problems = qualityProblems(
      measured,
      this.config.get<DocumentChecksConfig>("documents")!,
    );
    if (problems.length) {
      throw Errors.unprocessable(
        QUALITY_MESSAGES[problems[0]],
        problems.map((code) => ({
          field: "file",
          code,
          message: QUALITY_MESSAGES[code],
        })),
      );
    }
    return kind;
  }

  /** The farm a land certificate belongs to: the one named, or the farmer's only farm. */
  private async farmOf(
    farmerId: string,
    farmId: string | undefined,
  ): Promise<string> {
    const farms = (await this.farmers.farmsOf([farmerId])).get(farmerId)!;
    if (farmId) {
      if (!farms.some((f) => f.id === farmId))
        throw Errors.unprocessable("Unknown farm of this farmer", [
          { field: "farmId", message: "Choose one of the farmer’s farms" },
        ]);
      return farmId;
    }
    if (farms.length === 1) return farms[0].id;
    throw Errors.unprocessable(
      "Choose the farm this land certificate belongs to",
      [
        {
          field: "farmId",
          message: "Choose the farm this land certificate belongs to",
        },
      ],
    );
  }

  async upload(
    user: AuthUser,
    farmerId: string,
    file: UploadedDoc | undefined,
    dto: UploadDocumentDto,
    ctx: RequestContext,
  ): Promise<FarmerDocumentDto> {
    const f = await this.farmers.scopedRow(user, farmerId);
    if (!file)
      throw Errors.badRequest('Attach the document as multipart field "file"');
    const docType = String(
      dto.docType || "OTHER",
    ).toUpperCase() as DocumentType;
    if (!DOCUMENT_TYPES.includes(docType))
      throw Errors.badRequest(
        `docType must be one of ${DOCUMENT_TYPES.join(", ")}`,
      );
    if (String(dto.consent) !== "true") {
      const message =
        "The farmer’s consent is required to store and use this document";
      throw Errors.unprocessable(message, [{ field: "consent", message }]);
    }
    const kind = await this.check(file, docType);
    const farmId =
      docType === "LAND_CERTIFICATE"
        ? await this.farmOf(f.id, dto.farmId)
        : null;

    const hash = fileHash(file.buffer);
    const docId = shortId("DOC");
    const now = new Date();
    const retainUntil = retentionUntil("FARMER_DOCUMENTS", now);
    // object first, then the row; if the row cannot be saved the object is removed again (rollback)
    const stored = await this.storage.put(
      "FARMER_DOCUMENTS",
      objectKey(f.id, docId + EXT[kind]),
      file.buffer,
      { mimeType: kind, sha256: hash },
    );
    let replaced: FarmerDocument | null = null;
    try {
      await this.ds.transaction(async (m) => {
        const repo = m.getRepository(FarmerDocument);
        if (SINGLE_TYPES.includes(docType)) {
          replaced = await repo.findOne({
            where: {
              farmerId: f.id,
              docType,
              status: "ACTIVE",
              ...(farmId ? { farmId } : {}),
            },
            lock: { mode: "pessimistic_write" },
          });
        }
        await repo.insert({
          id: docId,
          farmerId: f.id,
          farmId,
          docType,
          fileName: file.originalname.slice(0, 240),
          mimeType: kind,
          sizeBytes: file.size,
          sha256: hash,
          storageKey: stored.key,
          versionId: stored.versionId,
          retainUntil,
          consentGiven: true,
          consentAt: now,
          consentBy: user.id,
          consentTextVersion: (
            dto.consentTextVersion || CONSENT_TEXT_VERSION
          ).slice(0, 40),
          status: "ACTIVE",
          uploadedBy: user.id,
        });
        if (replaced)
          await repo.update(
            { id: replaced.id },
            { status: "REPLACED", replacedBy: docId, statusChangedAt: now },
          );
        await m.getRepository(Farmer).update(
          { id: f.id },
          {
            consentGiven: true,
            consentWithdrawnAt: null,
            ...(docType === "PHOTO"
              ? { photoUrl: `/api/farmers/${f.id}/documents/${docId}/file` }
              : {}),
          },
        );
        await this.storage.scheduleRetention(m, stored, retainUntil);
        await this.audit.record(
          user,
          "FARMER_DOCUMENT_UPLOADED",
          f.id,
          {
            documentId: docId,
            docType,
            farmId,
            sha256: hash,
            sizeBytes: file.size,
            replaced: replaced?.id ?? null,
            consentTextVersion: dto.consentTextVersion || CONSENT_TEXT_VERSION,
          },
          { ...ctx, unitId: f.adminUnitId },
          m,
        );
      });
    } catch (e) {
      await this.storage.remove(stored);
      throw e;
    }
    this.storage.applyPendingRetentionSoon();
    return this.view(await this.docs.findOneByOrFail({ id: docId }));
  }

  /** Active documents and the ones they replaced (history); withdrawn and deleted documents are not listed. */
  async list(user: AuthUser, farmerId: string): Promise<FarmerDocumentDto[]> {
    const f = await this.farmers.scopedRow(user, farmerId);
    const rows = await this.docs.find({
      where: { farmerId: f.id, status: In(["ACTIVE", "REPLACED"]) },
      order: { createdAt: "DESC", id: "DESC" },
    });
    return rows.map((d) => this.view(d));
  }

  /** Resolve a stored document for download; every access is audited (REQ-1.1-002 Privacy). */
  async file(
    user: AuthUser,
    farmerId: string,
    docId: string,
    ctx: RequestContext,
  ) {
    const f = await this.farmers.scopedRow(user, farmerId);
    const d = await this.docs.findOne({
      where: { id: docId, farmerId: f.id, status: In(["ACTIVE", "REPLACED"]) },
    });
    if (!d) throw Errors.notFound("Document");
    const obj = await this.storage.get("FARMER_DOCUMENTS", d.storageKey);
    await this.audit.record(
      user,
      "SENSITIVE_DOCUMENT_ACCESSED",
      f.id,
      { documentId: d.id, docType: d.docType },
      { ...ctx, unitId: f.adminUnitId },
    );
    return {
      stream: obj.stream,
      sizeBytes: obj.sizeBytes,
      mimeType: d.mimeType,
      fileName: d.fileName,
    };
  }

  /**
   * The farmer withdraws consent (REQ-1.1-002 "Farmer consent required for image storage and use"): every active
   * document is withdrawn at once — no longer listed or downloadable — and deleted when its retention ends. A later
   * upload with new consent starts again.
   */
  async withdrawConsent(
    user: AuthUser,
    farmerId: string,
    dto: WithdrawConsentDto,
    ctx: RequestContext,
  ) {
    const f = await this.farmers.scopedRow(user, farmerId);
    const now = new Date();
    const withdrawn = await this.ds.transaction(async (m) => {
      const repo = m.getRepository(FarmerDocument);
      const active = await repo.find({
        where: { farmerId: f.id, status: "ACTIVE" },
        select: ["id"],
        lock: { mode: "pessimistic_write" },
      });
      if (active.length)
        await repo.update(
          { id: In(active.map((d) => d.id)) },
          { status: "WITHDRAWN", statusChangedAt: now },
        );
      await m
        .getRepository(Farmer)
        .update(
          { id: f.id },
          { consentGiven: false, consentWithdrawnAt: now, photoUrl: null },
        );
      await this.audit.record(
        user,
        "FARMER_CONSENT_WITHDRAWN",
        f.id,
        {
          reason: dto.reason,
          documents: active.map((d) => d.id),
          old: { consentGiven: f.consentGiven },
          new: { consentGiven: false },
        },
        { ...ctx, unitId: f.adminUnitId },
        m,
      );
      return active.map((d) => d.id);
    });
    return { farmerId: f.id, withdrawn, withdrawnAt: stamp(now) };
  }

  /**
   * Remove one document (the DA took the wrong photo, or the farmer asked): it is withdrawn like a consent withdrawal
   * (no longer listed or downloadable, deleted when its retention ends) and the farmer's other documents stay.
   */
  async remove(
    user: AuthUser,
    farmerId: string,
    docId: string,
    dto: RemoveDocumentDto,
    ctx: RequestContext,
  ) {
    const f = await this.farmers.scopedRow(user, farmerId);
    const now = new Date();
    return this.ds.transaction(async (m) => {
      const repo = m.getRepository(FarmerDocument);
      const d = await repo.findOne({
        where: {
          id: docId,
          farmerId: f.id,
          status: In(["ACTIVE", "REPLACED"]),
        },
        lock: { mode: "pessimistic_write" },
      });
      if (!d) throw Errors.notFound("Document");
      await repo.update(
        { id: d.id },
        { status: "WITHDRAWN", statusChangedAt: now },
      );
      if (d.docType === "PHOTO" && d.status === "ACTIVE")
        await m.getRepository(Farmer).update({ id: f.id }, { photoUrl: null });
      await this.audit.record(
        user,
        "FARMER_DOCUMENT_REMOVED",
        f.id,
        { documentId: d.id, docType: d.docType, reason: dto.reason },
        { ...ctx, unitId: f.adminUnitId },
        m,
      );
      return { farmerId: f.id, documentId: d.id, removedAt: stamp(now) };
    });
  }

  /** Daily: delete the files of withdrawn documents whose retention has ended (scheduler switch respected). */
  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    name: "efmis-farmer-documents-purge",
  })
  async purgeTick() {
    if (!this.config.get<boolean>("schedulerEnabled")) return;
    try {
      const r = await this.purgeWithdrawn();
      if (r.deleted || r.failed)
        this.logger.log(
          `Withdrawn documents: ${r.deleted} deleted, ${r.failed} to retry`,
        );
    } catch (e) {
      this.logger.error(
        `Purge of withdrawn documents failed: ${(e as Error).message}`,
      );
    }
  }

  async purgeWithdrawn(
    now = new Date(),
  ): Promise<{ deleted: number; failed: number }> {
    const due = await this.docs.find({
      where: { status: "WITHDRAWN", retainUntil: LessThan(now) },
      take: 500,
      order: { retainUntil: "ASC" },
    });
    let deleted = 0;
    let failed = 0;
    for (const d of due) {
      try {
        await this.storage.deleteAllVersions("FARMER_DOCUMENTS", d.storageKey);
        await this.docs.update(
          { id: d.id },
          { status: "DELETED", statusChangedAt: new Date() },
        );
        await this.audit.record(
          null,
          "FARMER_DOCUMENT_DELETED",
          d.farmerId,
          {
            documentId: d.id,
            docType: d.docType,
            reason: "consent withdrawn; retention ended",
          },
          { source: "SYSTEM" },
        );
        deleted++;
      } catch (e) {
        failed++;
        this.logger.warn(
          `Document ${d.id} could not be deleted yet: ${(e as Error).message}`,
        );
      }
    }
    return { deleted, failed };
  }
}

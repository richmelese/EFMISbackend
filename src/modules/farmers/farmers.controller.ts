import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import type { Request, Response } from "express";
import {
  CurrentUser,
  ReqCtx,
  RequirePermissions,
} from "../../common/decorators";
import { AuthUser, RequestContext } from "../../common/types/auth-user";
import { paginate } from "../../common/utils/helpers";
import {
  DeleteFarmerDto,
  FarmerLookupDto,
  FarmInputDto,
  ListFarmersQueryDto,
  RecordFarmerRepaymentDto,
  RegisterFarmerDto,
  RemoveDocumentDto,
  RemoveFarmDto,
  SyncFarmersDto,
  UpdateFarmDto,
  UpdateFarmerDto,
  UploadDocumentDto,
  WithdrawConsentDto,
  ChangeDecisionDto,
} from "./dto/farmer.dto";
import {
  ChangeProposalDto,
  ConsentWithdrawnDto,
  FarmerCreatedDto,
  FarmerDocumentDto,
  FarmerLookupResultDto,
  FarmerViewDto,
  VerificationEntryDto,
} from "./dto/farmer-view.dto";
import { FarmerRegistrySyncService } from "./registry-sync.service";
import { FarmerVerificationService } from "./verification.service";
import { FarmerDocumentsService } from "./documents.service";
import { FarmersService, UploadedDoc } from "./farmers.service";
import { DemandService } from "../demand/demand.service";
import { DemandSubmissionResponseDto } from "../demand/dto/demand-submission-response.dto";

@ApiTags("Farmers (REQ-1.1)")
@ApiBearerAuth()
@Controller("farmers")
export class FarmersController {
  constructor(
    private readonly farmers: FarmersService,
    private readonly documents: FarmerDocumentsService,
    private readonly verification: FarmerVerificationService,
    private readonly registrySync: FarmerRegistrySyncService,
    private readonly demand: DemandService,
  ) {}

  @Get()
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary:
      "List farmers in your administrative scope (filters, sorting, optional paging via page/pageSize)",
  })
  @ApiOkResponse({
    type: FarmerViewDto,
    isArray: true,
    description: "Total count in the X-Total-Count header when paged",
  })
  async list(
    @Query() q: ListFarmersQueryDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return paginate(req, res, await this.farmers.list(user, q));
  }

  @Get("recommendation")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary:
      "Agronomic recommendation preview: quintals per fertilizer for a farm size, crop, and location using soil and seasonal meteorological data",
  })
  @ApiQuery({ name: "farmSizeHa", required: false, type: Number })
  @ApiQuery({ name: "kebeleId", required: false, type: String })
  @ApiQuery({ name: "crop", required: false, type: String })
  @ApiQuery({ name: "lat", required: false, type: Number })
  @ApiQuery({ name: "lon", required: false, type: Number })
  @ApiQuery({ name: "seasonId", required: false, type: String, description: "Season id or name; defaults to the current season" })
  @ApiQuery({ name: "previousCrops", required: false, type: String, description: "Crops grown last season, comma separated" })
  @ApiQuery({ name: "irrigated", required: false, type: Boolean, description: "The farm has irrigation: rainfall and drought do not adjust the rates" })
  recommendation(
    @Query("farmSizeHa") farmSizeHa?: string,
    @Query("kebeleId") kebeleId?: string,
    @Query("crop") crop?: string,
    @Query("lat") lat?: string,
    @Query("lon") lon?: string,
    @Query("seasonId") seasonId?: string,
    @Query("previousCrops") previousCrops?: string,
    @Query("irrigated") irrigated?: string
  ) {
    const previous = (previousCrops ?? "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 20);
    return this.farmers.recommendation(farmSizeHa, kebeleId, crop, lat, lon, seasonId, previous, irrigated === "true");
  }

  @Post("lookup")
  @HttpCode(200)
  @RequirePermissions("farmers:create", "fayda:verify")
  @ApiOperation({
    summary:
      "Look a farmer up before registering: Fayda demographics, NRLAIS certificate, ATI registry record and existing EFMIS farmers (REQ-1.1-003, REQ-1.1-004, REQ-1.5-003); every registry call is logged",
  })
  @ApiOkResponse({ type: FarmerLookupResultDto })
  lookup(
    @Body() dto: FarmerLookupDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.lookup(user, dto, ctx);
  }

  @Post("sync")
  @HttpCode(200)
  @RequirePermissions("farmers:create", "farmers:update")
  @ApiOperation({
    summary:
      "Offline batch sync (REQ-1.1-006): checksums, idempotent clientUuid, last-write-wins",
  })
  sync(
    @Body() dto: SyncFarmersDto,
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    if (dto.demandSubmissions?.length || dto.demandLines?.length) {
      return this.registrySync.syncOfflineBundle(user, dto, ctx);
    }
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    return this.farmers.sync(user, dto, raw, ctx);
  }

  @Get(":id")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary:
      "Farmer record with farms, demand lines and quality flags; the view is audited",
  })
  @ApiOkResponse({ type: FarmerViewDto })
  findOne(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.findOne(user, id, ctx);
  }

  @Get(":id/history")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary: "Approval history, audit trail and previous seasons of a farmer",
  })
  history(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.farmers.history(user, id);
  }

  @Get(":id/credit-payments")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary: "Farmer credit profile, arrears balance, and fertilizer payment/voucher history",
  })
  creditPayments(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.farmers.creditPayments(user, id);
  }

  @Post(":id/credit-repayments")
  @HttpCode(200)
  @RequirePermissions("farmers:update")
  @ApiOperation({
    summary: "Record a credit arrears repayment for a farmer (audited)",
  })
  recordRepayment(
    @Param("id") id: string,
    @Body() dto: RecordFarmerRepaymentDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.recordRepayment(user, id, dto, ctx);
  }

  @Get(":id/demand-history")
  @RequirePermissions("farmers:read")
  @ApiOperation({ summary: "Multi-season demand history for a farmer" })
  @ApiOkResponse({ type: DemandSubmissionResponseDto, isArray: true })
  async demandHistory(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.demand.getHistoryByFarmer(user, id);
  }

  @Get(":id/verifications")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary:
      "Every Fayda / NRLAIS / ATI check of a farmer, newest first (the verification log)",
  })
  @ApiOkResponse({ type: VerificationEntryDto, isArray: true })
  async verifications(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    const f = await this.farmers.scopedRow(user, id);
    return this.verification.historyOf(f.id);
  }

  @Get(":id/changes")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary: "Changes Fayda or ATI reported for a farmer (pending and decided)",
  })
  @ApiOkResponse({ type: ChangeProposalDto, isArray: true })
  changes(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.registrySync.changesOf(user, id);
  }

  @Post(":id/changes/:changeId/decision")
  @HttpCode(200)
  @RequirePermissions("farmers:reconcile")
  @ApiOperation({
    summary:
      "Accept (apply to the record, audited) or reject a change Fayda or ATI reported",
  })
  @ApiOkResponse({ type: ChangeProposalDto })
  decide(
    @Param("id") id: string,
    @Param("changeId", ParseIntPipe) changeId: number,
    @Body() dto: ChangeDecisionDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.registrySync.decide(user, id, changeId, dto, ctx);
  }

  @Post()
  @RequirePermissions("farmers:create")
  @ApiOperation({
    summary:
      "Register a farmer with their first farm & demand (REQ-1.1-001: validation, Fayda/NRLAIS verification, anomaly flagging)",
  })
  @ApiCreatedResponse({ type: FarmerCreatedDto })
  async create(
    @Body() dto: RegisterFarmerDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    const { farmer, warnings } = await this.farmers.register(user, dto, ctx);
    return { ...farmer, warnings };
  }

  @Patch(":id")
  @RequirePermissions("farmers:update")
  @ApiOperation({
    summary:
      "Edit a pending / returned record (optimistic concurrency via version)",
  })
  @ApiOkResponse({ type: FarmerViewDto })
  update(
    @Param("id") id: string,
    @Body() dto: UpdateFarmerDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.update(user, id, dto, ctx);
  }

  @Post(":id/recalculate-demand")
  @HttpCode(200)
  @RequirePermissions("farmers:update")
  @ApiOperation({
    summary:
      "Recalculate the recommended amounts of this farmer's demand lines from the current farm size, crop, GPS, soil and season weather (audited)",
  })
  @ApiOkResponse({ type: FarmerViewDto })
  recalculateDemand(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.recalculateDemand(user, id, ctx);
  }

  @Post(":id/farms")
  @RequirePermissions("farmers:update")
  @ApiOperation({
    summary:
      "Add a farm (land certificate checked for duplicates and in NRLAIS; total area within the region maximum)",
  })
  @ApiCreatedResponse({ type: FarmerViewDto })
  addFarm(
    @Param("id") id: string,
    @Body() dto: FarmInputDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.addFarm(user, id, dto, ctx);
  }

  @Patch(":id/farms/:farmId")
  @RequirePermissions("farmers:update")
  @ApiOperation({
    summary:
      "Edit a farm (optimistic concurrency via the farm version); recommended quantities follow the area",
  })
  @ApiOkResponse({ type: FarmerViewDto })
  updateFarm(
    @Param("id") id: string,
    @Param("farmId") farmId: string,
    @Body() dto: UpdateFarmDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.updateFarm(user, id, farmId, dto, ctx);
  }

  @Delete(":id/farms/:farmId")
  @RequirePermissions("farmers:update")
  @ApiOperation({
    summary: "Remove a farm (reason required; a farmer keeps at least one)",
  })
  @ApiOkResponse({ type: FarmerViewDto })
  removeFarm(
    @Param("id") id: string,
    @Param("farmId") farmId: string,
    @Body() dto: RemoveFarmDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.removeFarm(user, id, farmId, dto, ctx);
  }

  @Delete(":id")
  @RequirePermissions("farmers:delete")
  @ApiOperation({
    summary: "Soft-delete a record pending kebele review (reason required)",
  })
  remove(
    @Param("id") id: string,
    @Body() dto: DeleteFarmerDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.farmers.remove(user, id, dto, ctx);
  }

  @Post(":id/documents")
  @RequirePermissions("farmers:documents")
  @UseInterceptors(FileInterceptor("file"))
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      required: ["file", "consent"],
      properties: {
        file: { type: "string", format: "binary" },
        docType: { type: "string", example: "PHOTO" },
        consent: { type: "string", example: "true" },
        consentTextVersion: { type: "string", example: "FARMER-DOCS-2026-10" },
        farmId: { type: "string", example: "PLOT-2026-04821" },
      },
    },
  })
  @ApiOperation({
    summary:
      "Upload a photo, ID or land certificate (REQ-1.1-002/-005): consent required; JPEG / PNG ≥ 800×600, not too dark, bright or blurry (PDF only for a land certificate); the same file for another farmer is refused; replaces the earlier one of its type",
  })
  @ApiCreatedResponse({ type: FarmerDocumentDto })
  uploadDocument(
    @Param("id") id: string,
    @UploadedFile() file: UploadedDoc | undefined,
    @Body() dto: UploadDocumentDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.documents.upload(user, id, file, dto, ctx);
  }

  @Get(":id/documents")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary:
      "Documents of a farmer: active ones and those they replaced (withdrawn documents are not listed)",
  })
  @ApiOkResponse({ type: FarmerDocumentDto, isArray: true })
  listDocuments(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.documents.list(user, id);
  }

  @Post(":id/documents/:docId/remove")
  @HttpCode(200)
  @RequirePermissions("farmers:documents")
  @ApiOperation({
    summary:
      "Remove one document (reason required): hidden at once, deleted when its retention ends",
  })
  removeDocument(
    @Param("id") id: string,
    @Param("docId") docId: string,
    @Body() dto: RemoveDocumentDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.documents.remove(user, id, docId, dto, ctx);
  }

  @Post(":id/consent/withdraw")
  @HttpCode(200)
  @RequirePermissions("farmers:documents")
  @ApiOperation({
    summary:
      "The farmer withdraws consent: every document is withdrawn (hidden) and deleted when its retention ends",
  })
  @ApiOkResponse({ type: ConsentWithdrawnDto })
  withdrawConsent(
    @Param("id") id: string,
    @Body() dto: WithdrawConsentDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    return this.documents.withdrawConsent(user, id, dto, ctx);
  }

  @Get(":id/documents/:docId/file")
  @RequirePermissions("farmers:read")
  @ApiOperation({
    summary:
      "Download a document (access is audited as SENSITIVE_DOCUMENT_ACCESSED)",
  })
  async documentFile(
    @Param("id") id: string,
    @Param("docId") docId: string,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
  ) {
    const d = await this.documents.file(user, id, docId, ctx);
    return new StreamableFile(d.stream, {
      type: d.mimeType,
      length: d.sizeBytes,
    });
  }
}

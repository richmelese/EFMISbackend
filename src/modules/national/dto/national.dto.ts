import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import { SignatureDto } from "../../../common/dto/signature.dto";

const VOTE_ALIASES: Record<string, string> = {
  favor: "FAVOR",
  oppose: "OPPOSE",
  opposed: "OPPOSE",
  abstain: "ABSTAIN",
};

/** PATCH /national/carry-over/:type (REQ-1.3-004) */
export class UpdateCarryOverDto {
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) stockMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) usableMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) expiredMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() qcStatus?: string;
  @ApiPropertyOptional({
    description: "Required when usable stock changes by more than 10%",
  })
  @IsOptional()
  @IsString()
  justification?: string;
}

export class ExportQueryDto {
  @ApiPropertyOptional({ enum: ["csv", "json"] })
  @IsOptional()
  @IsString()
  format?: string;
  @ApiPropertyOptional({ example: "MEHER-2026" })
  @IsOptional()
  @IsString()
  seasonId?: string;
}

export class MinutesQueryDto {
  @ApiPropertyOptional({ enum: ["text", "json"] })
  @IsOptional()
  @IsString()
  format?: string;
}

/** POST /national/ftwg/sessions/:id/action-items */
export class CreateActionItemDto {
  @ApiProperty() @IsString() @MinLength(3) description: string;
  @ApiPropertyOptional() @IsOptional() @IsString() assignee?: string;
  @ApiPropertyOptional({ example: "2026-09-30" })
  @IsOptional()
  @IsString()
  dueDate?: string;
}

/** POST /national/ftwg/sessions */
export class CreateFtwgSessionDto {
  @ApiProperty({ example: "Meher 2026 national demand endorsement" })
  @IsString()
  @MinLength(3)
  title: string;
  @ApiPropertyOptional() @IsOptional() @IsString() agenda?: string;
  @ApiPropertyOptional({ example: "FTWG-SESSION-MEHER-2026" }) @IsOptional() @IsString() id?: string;
  @ApiPropertyOptional({ type: [CreateActionItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateActionItemDto)
  actionItems?: CreateActionItemDto[];
}

/** POST /national/ftwg/sessions/:id/vote — accepts favor/oppose/opposed/abstain in any case */
export class FtwgVoteDto {
  @ApiProperty({ enum: ["FAVOR", "OPPOSE", "ABSTAIN"], example: "favor" })
  @Transform(({ value }) =>
    typeof value === "string"
      ? VOTE_ALIASES[value.toLowerCase()] || value.toUpperCase()
      : value,
  )
  @IsIn(["FAVOR", "OPPOSE", "ABSTAIN"])
  vote: "FAVOR" | "OPPOSE" | "ABSTAIN";

  @ApiPropertyOptional() @IsOptional() @IsString() comment?: string;
}

/** POST /national/ftwg/sessions/:id/close */
export class CloseFtwgSessionDto {
  @ApiPropertyOptional({
    description: "Defaults to CONSENSUS_REACHED / NO_CONSENSUS from the tally",
  })
  @IsOptional()
  @IsString()
  decision?: string;
}

/** PATCH /national/ftwg/action-items/:itemId */
export class UpdateActionItemDto {
  @ApiProperty({ enum: ["OPEN", "IN_PROGRESS", "DONE", "COMPLETED"] })
  @IsIn(["OPEN", "IN_PROGRESS", "DONE", "COMPLETED"])
  status: "OPEN" | "IN_PROGRESS" | "DONE" | "COMPLETED";
}

/** POST /national/ftwg/sessions/:id/comments */
export class AddSessionCommentDto {
  @ApiProperty({ example: "Soil acidity data for Gojjam should be re-verified against NSIS maps" })
  @IsString()
  @MinLength(1)
  text: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  parentId?: number;
}

/** PATCH /national/ftwg/sessions/:id/comments/:commentId */
export class UpdateSessionCommentDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  text: string;
}

/** POST /national/documents */
export class CreateDemandDocumentDto {
  @ApiPropertyOptional({ description: "FTWG session ID that endorsed this demand" })
  @IsOptional()
  @IsString()
  ftwgSessionId?: string;
}

/** POST /national/documents/:id/sign */
export class SignDocumentDto extends SignatureDto {}

/** POST /national/documents/:id/reject */
export class RejectDocumentDto {
  @ApiProperty({ example: "Regional breakdown for Somali needs revision" })
  @IsString()
  @MinLength(3)
  comments: string;
}

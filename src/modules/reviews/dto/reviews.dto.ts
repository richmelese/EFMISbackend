import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { COMMENT_SCOPES } from '../../comments/comments.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CommentQueryDto {
  @ApiProperty({ enum: COMMENT_SCOPES }) @IsIn(COMMENT_SCOPES as unknown as string[]) scopeType: string;
  @ApiProperty() @IsString() scopeId: string;
}

export class CreateCommentDto {
  @ApiProperty({ enum: COMMENT_SCOPES }) @IsIn(COMMENT_SCOPES as unknown as string[]) scopeType: string;
  @ApiProperty({ example: 'ZONE-OR-ESHEWA' }) @IsString() scopeId: string;
  @ApiProperty({ example: 'Please check @Adama Woreda figures' }) @Transform(trim) @IsString() @MinLength(1) @MaxLength(4000) text: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() parentId?: number;
}

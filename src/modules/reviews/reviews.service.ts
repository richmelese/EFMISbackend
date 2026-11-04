import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { assertUnitVisible } from '../../common/utils/scope';
import { HierarchyService } from '../admin-units/hierarchy.service';
import { AuditService } from '../audit/audit.service';
import { CommentsService } from '../comments/comments.service';
import { CreateCommentDto } from './dto/reviews.dto';

const UNIT_THREADS = ['REGION', 'ZONE', 'WOREDA', 'KEBELE'] as const;

@Injectable()
export class ReviewsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly hierarchy: HierarchyService,
    private readonly audit: AuditService,
    private readonly comments: CommentsService
  ) {}

  private async assertThreadVisible(user: AuthUser, scopeType: string, scopeId: string) {
    const level = UNIT_THREADS.find(t => t === scopeType);
    if (!level) return;
    const ref = await this.hierarchy.unitRef(level, scopeId);
    if (!ref) throw Errors.notFound(`${scopeType} ${scopeId}`);
    assertUnitVisible(user, ref, 'unit');
  }

  async listComments(scopeType: string, scopeId: string, user: AuthUser) {
    await this.assertThreadVisible(user, scopeType, scopeId);
    return this.comments.list(scopeType, scopeId);
  }

  async addComment(dto: CreateCommentDto, user: AuthUser, ctx: RequestContext) {
    await this.assertThreadVisible(user, dto.scopeType, dto.scopeId);
    const comment = await this.ds.transaction(async m => {
      const c = await this.comments.add(user, dto.scopeType, dto.scopeId, dto.text, dto.parentId ?? null, m);
      await this.audit.record(user, 'REVIEW_COMMENT_ADDED', `${dto.scopeType}:${dto.scopeId}`, { commentId: c.id }, ctx, m);
      return c;
    });
    return { ...comment, message: 'Audit note added to collaborative ledger!' };
  }
}

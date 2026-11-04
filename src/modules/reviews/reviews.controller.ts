import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AddedCommentDto, CommentDto } from '../comments/dto/comment.dto';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { CommentQueryDto, CreateCommentDto } from './dto/reviews.dto';
import { ReviewsService } from './reviews.service';

/** Comment threads on units and records; the woreda / zone review is under /reviews/packages (DemandPackagesController). */
@ApiTags('Review comments (REQ-1.2-003)')
@ApiBearerAuth()
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('comments')
  @RequirePermissions('aggregation:read', 'alerts:read')
  @ApiOperation({ summary: 'Comment thread for a scope (scopeType, scopeId)' })
  @ApiOkResponse({ type: CommentDto, isArray: true })
  listComments(@Query() q: CommentQueryDto, @CurrentUser() user: AuthUser) {
    return this.reviews.listComments(q.scopeType, q.scopeId, user);
  }

  @Post('comments')
  @RequirePermissions('review:comment', 'ftwg:participate', 'alerts:manage')
  @ApiOperation({ summary: 'Add a comment (@mentions notify users)' })
  @ApiCreatedResponse({ type: AddedCommentDto })
  addComment(@Body() dto: CreateCommentDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.reviews.addComment(dto, user, ctx);
  }
}

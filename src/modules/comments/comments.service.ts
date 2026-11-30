import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, ILike, In, Repository } from 'typeorm';
import { Comment } from './entities/comment.entity';
import { User } from '../users/entities/user.entity';
import { AuthUser } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { stamp } from '../../common/utils/helpers';
import { NotificationsService } from '../notifications/notifications.service';

export const COMMENT_SCOPES = ['WOREDA', 'ZONE', 'REGION', 'KEBELE', 'FTWG', 'ALERT', 'QUOTA_REQUEST', 'DOCUMENT'] as const;

@Injectable()
export class CommentsService {
  constructor(
    @InjectRepository(Comment) private readonly repo: Repository<Comment>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly notifications: NotificationsService
  ) {}

  toFrontend(c: Comment) {
    const created = stamp(c.createdAt)!;
    return { id: c.id, userId: c.userId, author: c.authorName, text: c.text, time: created.slice(11, 16), createdAt: created, parentId: c.parentId, mentions: c.mentions || [] };
  }

  async list(scopeType: string, scopeId: string) {
    const rows = await this.repo.find({ where: { scopeType, scopeId }, order: { id: 'ASC' } });
    return rows.map(r => this.toFrontend(r));
  }

  async listByScopes(scopeType: string, scopeIds: string[]): Promise<Map<string, ReturnType<CommentsService['toFrontend']>[]>> {
    const map = new Map<string, ReturnType<CommentsService['toFrontend']>[]>();
    if (!scopeIds.length) return map;
    const rows = await this.repo.find({ where: { scopeType, scopeId: In(scopeIds) }, order: { id: 'ASC' } });
    for (const r of rows) {
      const bucket = map.get(r.scopeId);
      if (bucket) bucket.push(this.toFrontend(r));
      else map.set(r.scopeId, [this.toFrontend(r)]);
    }
    return map;
  }

  async add(user: AuthUser | { id: string | null; name: string }, scopeType: string, scopeId: string, text: string, parentId?: number | null, manager?: EntityManager) {
    const names = [...text.matchAll(/@([A-Za-z][\w.]*(?: [A-Z][\w.]*)?)/g)].map(m => m[1]);
    const mentioned: User[] = [];
    for (const n of names) {
      const u = await this.users.findOne({ where: { fullName: ILike(`${n}%`), active: true } });
      if (u && !mentioned.find(m => m.id === u.id)) mentioned.push(u);
    }
    const repo = manager ? manager.getRepository(Comment) : this.repo;
    const saved = await repo.save(repo.create({
      scopeType, scopeId, parentId: parentId ?? null, authorName: user.name, userId: user.id, text, mentions: mentioned.map(m => m.fullName)
    }));
    for (const m of mentioned) {
      await this.notifications.notify({ userId: m.id, title: `${user.name} mentioned you`, message: text.slice(0, 200), link: `/${scopeType.toLowerCase()}/${scopeId}` }, manager);
    }
    return this.toFrontend(saved);
  }

  async update(user: AuthUser, scopeType: string, scopeId: string, commentId: number, text: string) {
    const c = await this.repo.findOneBy({ id: commentId, scopeType, scopeId });
    if (!c) throw Errors.notFound('Comment');
    if (c.userId !== user.id) throw Errors.forbidden('You can only edit your own comments');
    c.text = text;
    const saved = await this.repo.save(c);
    return this.toFrontend(saved);
  }

  async remove(user: AuthUser, scopeType: string, scopeId: string, commentId: number) {
    const c = await this.repo.findOneBy({ id: commentId, scopeType, scopeId });
    if (!c) throw Errors.notFound('Comment');
    if (c.userId !== user.id) throw Errors.forbidden('You can only delete your own comments');
    await this.repo.delete({ scopeType, scopeId, parentId: c.id });
    await this.repo.delete({ id: c.id });
    return { deleted: true };
  }

  async removeByScope(scopeType: string, scopeId: string, manager?: EntityManager) {
    const repo = manager ? manager.getRepository(Comment) : this.repo;
    await repo.delete({ scopeType, scopeId });
  }
}

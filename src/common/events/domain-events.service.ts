import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';

export type EventType<E extends object> = new (...args: any[]) => E;

export type DomainEventHandler<E extends object> = (event: E, manager?: EntityManager) => Promise<void> | void;

@Injectable()
export class DomainEvents {
  private readonly logger = new Logger('DomainEvents');
  private readonly handlers = new Map<EventType<object>, DomainEventHandler<any>[]>();

  subscribe<E extends object>(type: EventType<E>, handler: DomainEventHandler<E>): () => void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
    return () => {
      const current = this.handlers.get(type) ?? [];
      this.handlers.set(type, current.filter(h => h !== handler));
    };
  }

  async publish<E extends object>(event: E, manager?: EntityManager): Promise<void> {
    const list = this.handlers.get(event.constructor as EventType<object>) ?? [];
    for (const handler of list) {
      try {
        await handler(event, manager);
      } catch (e) {
        this.logger.error(`Handler for ${event.constructor.name} failed: ${(e as Error).message}`);
        throw e;
      }
    }
  }

  handlerCount(type: EventType<object>): number {
    return this.handlers.get(type)?.length ?? 0;
  }
}

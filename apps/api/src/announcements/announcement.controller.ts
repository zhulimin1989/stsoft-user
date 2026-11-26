import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiTags } from '@nestjs/swagger';
import { ApiResponse } from '@ruidong/shared';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AnnouncementService } from './announcement.service';
import { AnnouncementEvents } from './announcement-events.service';

const FILTERS = new Set(['all', 'unread', 'important']);

@ApiTags('Announcements')
@Controller('announcements')
export class AnnouncementController {
  constructor(
    private readonly announcements: AnnouncementService,
    private readonly events: AnnouncementEvents,
  ) {}

  @Get('events')
  eventsStream(@CurrentUser('id') userId: string, @Res() reply: FastifyReply) {
    if (!userId) throw new BadRequestException('未登录');
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    const send = () => {
      if (!reply.raw.destroyed) reply.raw.write('data: refresh\n\n');
    };
    const stop = this.events.watch(userId, send);
    send();
    const heartbeat = setInterval(() => {
      reply.raw.write(': heartbeat\n\n');
    }, 15_000);
    // 定期重连走完整认证，避免已失效会话无限持有连接。
    const lifetime = setTimeout(() => reply.raw.end(), 60_000);
    reply.raw.once('close', () => {
      stop();
      clearInterval(heartbeat);
      clearTimeout(lifetime);
    });
  }

  @Get()
  async list(
    @CurrentUser('id') userId: string,
    @Query('filter') filter?: string,
    @Query('q') q?: string,
  ): Promise<ApiResponse<unknown>> {
    if (!userId) throw new BadRequestException('未登录');
    if (filter && !FILTERS.has(filter))
      throw new BadRequestException('filter 不合法');
    return {
      code: 0,
      message: 'ok',
      data: await this.announcements.listForUser(userId, { filter, q }),
    };
  }

  @Post('read-all')
  async markAllRead(
    @CurrentUser('id') userId: string,
    @Body() body?: { items?: Array<{ id: string; revision: string }> },
  ): Promise<ApiResponse<unknown>> {
    if (!userId) throw new BadRequestException('未登录');
    if (
      body?.items !== undefined &&
      (!Array.isArray(body.items) ||
        body.items.length > 1000 ||
        body.items.some(
          (r) =>
            !r || typeof r.id !== 'string' || typeof r.revision !== 'string',
        ))
    )
      throw new BadRequestException('items 不合法');
    return {
      code: 0,
      message: 'ok',
      data: await this.announcements.markAllRead(userId, body?.items),
    };
  }

  @Get(':id')
  async detail(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
  ): Promise<ApiResponse<unknown>> {
    if (!userId) throw new BadRequestException('未登录');
    return {
      code: 0,
      message: 'ok',
      data: await this.announcements.getForUser(userId, id),
    };
  }

  @Post(':id/read')
  async markRead(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() body?: { revision?: string },
  ): Promise<ApiResponse<unknown>> {
    if (!userId) throw new BadRequestException('未登录');
    return {
      code: 0,
      message: 'ok',
      data: await this.announcements.markRead(userId, id, body?.revision),
    };
  }

  @Post(':id/open')
  async open(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() body?: { revision?: string },
  ) {
    if (!userId) throw new BadRequestException('未登录');
    return {
      code: 0,
      message: 'ok',
      data: await this.announcements.markRead(userId, id, body?.revision, true),
    };
  }
}

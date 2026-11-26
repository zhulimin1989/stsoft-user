import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnterpriseAdminUploadService } from './enterprise-admin-upload.service';

@Injectable()
export class EnterpriseAdminCleanupWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private readonly logger = new Logger(EnterpriseAdminCleanupWorker.name);
  constructor(private readonly uploads: EnterpriseAdminUploadService, private readonly config: ConfigService) {}
  onModuleInit() {
    if (String(this.config.get('ENTERPRISE_ADMIN_CLEANUP_ENABLED')).toLowerCase() !== 'true') return;
    const tick = () => {
      if (this.active) return;
      this.active = this.uploads.cleanupBatch().then(() => {}).catch(() => this.logger.warn('enterprise_admin_cleanup_unavailable'))
        .finally(() => { this.active = undefined; });
    };
    this.timer = setInterval(tick, this.uploads.interval('ENTERPRISE_ADMIN_CLEANUP_INTERVAL_MS', 60000));
    this.timer.unref(); tick();
  }
  async onModuleDestroy() { if (this.timer) clearInterval(this.timer); await this.active; }
}

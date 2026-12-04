import { useEffect, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { LoaderCircle } from 'lucide-react';
import { resolveApiBase } from '@/lib/api-base';
import {
  platformBrandName,
  platformLogoUrl,
  platformThemeColor,
} from '@/features/auth/auth-config';

/**
 * SSO Broker 登录后的恢复页。
 * Broker 首次发现没有用户 Cookie 时会把原始 OIDC 请求放在这里；
 * 登录页完成 Cookie 建立后，再回到 API，由 API 继续签发一次性 code。
 */
export function SsoAuthorizePage() {
  const { t } = useTranslation();
  const brandName = platformBrandName();
  const brandColor = platformThemeColor();

  useEffect(() => {
    const query = window.location.search;
    window.location.replace(`${resolveApiBase()}/sso/authorize${query}`);
  }, []);

  return (
    <div
      className="flex min-h-screen flex-col bg-[#FAF7F2] text-[#0E2A47]"
      style={{ '--brand-color': brandColor } as CSSProperties}
    >
      <header className="flex h-20 items-center px-6 sm:px-8">
        <img src={platformLogoUrl()} alt={brandName} className="h-10 w-auto max-w-[240px]" />
      </header>
      <main className="flex flex-1 items-center justify-center px-6 pb-20">
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col items-center gap-4 text-center"
        >
          <LoaderCircle
            aria-hidden="true"
            className="h-7 w-7 animate-spin motion-reduce:animate-none"
            style={{ color: 'var(--brand-color)' }}
          />
          <p className="m-0 text-sm font-medium text-[#0E2A47]/65">
            {t('auth.continuingLogin')}
          </p>
        </div>
      </main>
    </div>
  );
}

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';

vi.mock('@/features/auth/auth-config', () => ({
  platformBrandName: () => 'Admin Brand',
  platformLogoUrl: () => 'https://assets.example.test/admin-logo.svg',
  platformThemeColor: () => '#D97706',
}));

import { SsoAuthorizePage } from '../pages/sso-authorize';

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

describe('SsoAuthorizePage', () => {
  it('renders the active locale and Admin-provided branding for the whole resume page', () => {
    const html = renderToStaticMarkup(<SsoAuthorizePage />);

    expect(html).toContain('Continuing secure sign-in...');
    expect(html).toContain('https://assets.example.test/admin-logo.svg');
    expect(html).toContain('alt="Admin Brand"');
    expect(html).toContain('--brand-color:#D97706');
    expect(html).toContain('role="status"');
  });
});

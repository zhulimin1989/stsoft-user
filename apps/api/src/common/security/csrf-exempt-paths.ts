import { shouldCapturePaymentNotifyRawBody } from '../../payment/payment-notify-paths';

export function isCsrfExemptPath(url: string | undefined): boolean {
  const path = (url ?? '').split('?')[0] || '';
  return shouldCapturePaymentNotifyRawBody(path)
    || path.startsWith('/api/internal/')
    || path === '/api/sso/token';
}

export function securityChannel(phone: string, email: string, smsEnabled: boolean): 'phone' | 'email' | null {
  if (phone && smsEnabled) return 'phone';
  if (email) return 'email';
  return null;
}

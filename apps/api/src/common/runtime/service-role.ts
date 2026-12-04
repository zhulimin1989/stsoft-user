export function isBillingRuntime(): boolean {
  const role = process.env.STSOFT_SERVICE;
  return !role || role === 'billing';
}

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangePasswordDialog } from '../change-password-dialog';
import { ChangePhoneDialog } from '../change-phone-dialog';
import { DeleteAccountDialog } from '../delete-account-dialog';
import * as auth from '@/lib/auth';

const hooks = vi.hoisted(() => ({ refresh: vi.fn(), logout: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/auth/auth-config', () => ({
  getAuthConfig: () => ({ smsEnabled: false }), isDomesticDeployment: () => true,
  platformBrandName: () => 'Raytone', platformHomeUrl: () => '/', platformLogoUrl: () => '/logo.svg',
  platformThemeColor: () => '#0E2A47',
}));
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => hooks }));
vi.mock('@/lib/auth', () => ({
  sendSecuritySms: vi.fn(), sendSecurityEmailCode: vi.fn(), resetLoginPasswordBySms: vi.fn(),
  changePhone: vi.fn(), deleteAccount: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

function passwordForm() {
  fireEvent.change(screen.getByLabelText('auth.smsCode'), { target: { value: '123456' } });
  fireEvent.change(screen.getByLabelText('profile.fields.newPassword'), { target: { value: 'Password123!' } });
  fireEvent.change(screen.getByLabelText('profile.fields.confirmPassword'), { target: { value: 'Password123!' } });
  fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }));
}

describe('email account security', () => {
  it('sends owned email verification and submits the email password-change channel', async () => {
    render(<ChangePasswordDialog open onOpenChange={vi.fn()} phone="" email="owned@example.com" smsEnabled={false} onSuccess={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'auth.sendSmsCode' }));
    await waitFor(() => expect(auth.sendSecurityEmailCode).toHaveBeenCalledWith('reset-password'));
    passwordForm();
    await waitFor(() => expect(auth.resetLoginPasswordBySms).toHaveBeenCalledWith('123456', 'Password123!', 'email'));
    expect(auth.sendSecuritySms).not.toHaveBeenCalled();
  });

  it('uses email recovery when a phone is bound but SMS has not been enabled', async () => {
    render(<ChangePasswordDialog open onOpenChange={vi.fn()} phone="13800138000" email="owned@example.com" smsEnabled={false} onSuccess={vi.fn()} />);
    passwordForm();
    await waitFor(() => expect(auth.resetLoginPasswordBySms).toHaveBeenCalledWith('123456', 'Password123!', 'email'));
  });

  it('does not offer a send or submit action without a supported verification channel', () => {
    render(<ChangePasswordDialog open onOpenChange={vi.fn()} phone="13800138000" email="" smsEnabled={false} onSuccess={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'auth.sendSmsCode' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'common.confirm' })).toBeDisabled();
    expect(auth.sendSecuritySms).not.toHaveBeenCalled();
  });

  it('allows first phone binding with an owned-email code and a new-phone code', async () => {
    render(<ChangePhoneDialog open onOpenChange={vi.fn()} phone="" email="owned@example.com" smsEnabled onSuccess={vi.fn()} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'auth.sendSmsCode' })[0]);
    await waitFor(() => expect(auth.sendSecurityEmailCode).toHaveBeenCalledWith('bind-phone-current'));
    fireEvent.change(screen.getByLabelText('profile.security.newPhone'), { target: { value: '13800138000' } });
    fireEvent.click(screen.getByRole('button', { name: 'auth.sendSmsCode' }));
    await waitFor(() => expect(auth.sendSecuritySms).toHaveBeenCalledWith('change-phone-new', '13800138000'));
    fireEvent.change(screen.getByLabelText('auth.smsCode'), { target: { value: '123456' } });
    fireEvent.change(screen.getByLabelText('profile.security.newPhoneCodeLabel'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }));
    await waitFor(() => expect(auth.changePhone).toHaveBeenCalledWith('123456', '13800138000', '654321'));
    expect(hooks.refresh).toHaveBeenCalled();
  });

  it('requires email proof and explicit confirmation before deleting an email-only account', async () => {
    render(<MemoryRouter><DeleteAccountDialog open onOpenChange={vi.fn()} phone="" email="owned@example.com" smsEnabled={false} /></MemoryRouter>);
    const confirm = screen.getByRole('button', { name: 'profile.security.confirmDelete' });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'auth.sendSmsCode' }));
    await waitFor(() => expect(auth.sendSecurityEmailCode).toHaveBeenCalledWith('delete-account'));
    fireEvent.change(screen.getByLabelText('auth.smsCode'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(confirm);
    await waitFor(() => expect(auth.deleteAccount).toHaveBeenCalledWith('123456', 'email'));
    expect(hooks.logout).toHaveBeenCalled();
  });
});

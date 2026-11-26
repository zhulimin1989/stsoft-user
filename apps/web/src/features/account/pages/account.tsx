import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Pencil, Check, X } from "lucide-react";

import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useTenantContext } from "@/features/tenant/tenant-context";
import { useRealnameStatus } from "@/features/verification/use-realname-status";
import {
  findVerifiedVerification,
  getEnterpriseStatus,
  verificationTypeForTenantType,
  type EnterpriseVerificationStatus,
} from "@/lib/verification";
import { getAuthConfig, isDomesticDeployment } from "@/features/auth/auth-config";
import { maskPhone, maskEmail, maskEnterpriseName, maskUscc } from "@/lib/utils";
import { AccountInvoiceProfilesPanel } from "@/features/billing/components/account-invoice-profiles-panel";
import { ChangePasswordDialog } from "../components/change-password-dialog";
import { ChangePhoneDialog } from "../components/change-phone-dialog";
import { ChangeEmailDialog } from "../components/change-email-dialog";
import { securityChannel } from "../components/security-contact";
import { DeleteAccountDialog } from "../components/delete-account-dialog";

export default function AccountPage() {
  const { t } = useTranslation();
  const { user, updateProfile } = useAuth();
  const { refreshTenants } = useTenantContext();
  const emailDisplay = user?.email ? maskEmail(user.email) : t("profile.emptyValue");
  const phoneDisplay = user?.phone ? maskPhone(user.phone) : t("profile.emptyValue");

  // 昵称编辑状态
  const [editingNickname, setEditingNickname] = useState(false);
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [profileNotice, setProfileNotice] = useState("");
  const [profileError, setProfileError] = useState("");

  const nickname = user?.nickname?.trim() || "";
  const nicknameDisplay = nickname || t("profile.emptyValue");

  const startEditNickname = () => {
    setNicknameDraft(nickname);
    setProfileNotice("");
    setProfileError("");
    setEditingNickname(true);
  };

  const cancelEditNickname = () => {
    setEditingNickname(false);
    setNicknameDraft("");
  };

  const saveNickname = async () => {
    const trimmed = nicknameDraft.trim();
    setProfileError("");
    setProfileNotice("");
    if (trimmed.length < 2) {
      setProfileError(t("profile.validation.nicknameTooShort"));
      return;
    }
    if (trimmed.length > 20) {
      setProfileError(t("profile.validation.nicknameTooLong"));
      return;
    }
    setSaving(true);
    try {
      await updateProfile({ nickname: trimmed });
      // 昵称变更会同步重命名 personal workspace，刷新侧栏工作区名
      void refreshTenants();
      setEditingNickname(false);
      setProfileNotice(t("profile.toast.profileSaved"));
    } catch (e: unknown) {
      setProfileError(
        e instanceof Error ? e.message : t("profile.toast.profileSaveFailed"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <ConsolePage title={t("profile.title")}>
      <SectionPanel className="w-full max-w-none px-5 py-4 sm:px-6">
        <h2 className="text-sm font-semibold text-[#2A2F3A]">{t("profile.information")}</h2>

        {profileNotice ? (
          <p className="mt-3 rounded-lg border border-[#22A06B]/20 bg-[#22A06B]/10 p-2.5 text-sm text-[#1A7F53]">
            {profileNotice}
          </p>
        ) : null}
        {profileError ? (
          <p className="mt-3 rounded-lg border border-red-300 bg-red-50 p-2.5 text-sm text-red-700">
            {profileError}
          </p>
        ) : null}

        <dl className="mt-5 grid gap-x-12 gap-y-4 text-sm lg:grid-cols-2 xl:gap-x-24">
          <InfoItem label={t("profile.fields.userId")} value={user?.id ?? t("profile.emptyValue")} />
          <InfoItem label={t("profile.fields.email")} value={emailDisplay} />
          <InfoItem label={t("profile.fields.phone")} value={phoneDisplay} />

          {/* 昵称（显示名称）—— 可编辑 */}
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <dt className="shrink-0 text-sm font-semibold text-[#8B94A3]">
              {t("profile.fields.nickname")}:
            </dt>
            {editingNickname ? (
              <dd className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="text"
                  value={nicknameDraft}
                  onChange={(e) => setNicknameDraft(e.target.value)}
                  minLength={2}
                  maxLength={20}
                  className="h-8 w-full max-w-[220px] rounded-md border border-[#0E2A47]/20 px-2.5 text-sm text-[#2A2F3A] placeholder:text-[#8B94A3] focus:border-[#0E2A47] focus:outline-none"
                  placeholder={t("profile.fields.nickname")}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveNickname();
                    if (e.key === "Escape") cancelEditNickname();
                  }}
                />
                <button
                  type="button"
                  onClick={saveNickname}
                  disabled={saving}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#22A06B] hover:bg-[#22A06B]/10 disabled:opacity-50"
                  aria-label={t("profile.actions.saveProfile")}
                >
                  <Check size={16} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={cancelEditNickname}
                  disabled={saving}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#8B94A3] hover:bg-gray-100 disabled:opacity-50"
                  aria-label={t("common.cancel")}
                >
                  <X size={16} strokeWidth={2} />
                </button>
              </dd>
            ) : (
              <dd className="min-w-0 break-all font-mono text-sm font-semibold text-[#2A2F3A]">
                <span>{nicknameDisplay}</span>
                <button
                  type="button"
                  onClick={startEditNickname}
                  className="ml-2 inline-flex h-6 w-6 items-center justify-center rounded text-[#8B94A3] hover:bg-gray-100 hover:text-[#2A2F3A]"
                  aria-label={t("common.edit")}
                >
                  <Pencil size={13} strokeWidth={1.8} />
                </button>
              </dd>
            )}
          </div>
        </dl>
      </SectionPanel>
      <AccountInvoiceProfilesPanel />
      <VerificationPanel />
      <SecurityPanel />
    </ConsolePage>
  );
}

/**
 * 安全设置面板：登录密码 / 手机号 / 注销账号，使用手机或邮箱验证码。仅国内版（logto）展示
 * （国际版 auth0 走 Auth0 托管页，不在此管理）。
 */
function SecurityPanel() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isDomestic = isDomesticDeployment();
  const [dialog, setDialog] = useState<
    "password" | "phone" | "emailBind" | "emailChange" | "emailUnbind" | "delete" | null
  >(null);
  const [notice, setNotice] = useState("");

  if (!isDomestic) return null;

  const phone = user?.phone ?? "";
  const email = user?.email ?? "";
  const smsEnabled = getAuthConfig().smsEnabled;
  const channelAvailable = securityChannel(phone, email, smsEnabled) !== null;
  const onSuccess = (msg: string) => setNotice(msg);

  return (
    <SectionPanel className="mt-4 w-full max-w-none px-5 py-4 sm:px-6">
      <h2 className="text-sm font-semibold text-[#2A2F3A]">{t("profile.security.title")}</h2>

      {notice ? (
        <p className="mt-4 rounded-lg border border-[#22A06B]/20 bg-[#22A06B]/10 p-2.5 text-sm text-[#1A7F53]">
          {notice}
        </p>
      ) : null}

      {!smsEnabled && <p className="mt-3 text-xs text-[#8B94A3]">{t("profile.security.smsPending")}</p>}

      <div className="mt-5 divide-y divide-[#0E2A47]/8">
        <SecurityRow
          title={t("profile.security.loginPassword")}
          desc={t("profile.security.loginPasswordDesc")}
          action={
            <Button variant="outline" size="sm" onClick={() => setDialog("password")} disabled={!channelAvailable}>
              {t("profile.security.modify")}
            </Button>
          }
        />
        <SecurityRow
          title={t("profile.security.phoneRow")}
          desc={phone ? maskPhone(phone) : t("profile.security.phoneRowDesc")}
          action={
            <Button variant="outline" size="sm" onClick={() => setDialog("phone")} disabled={!smsEnabled || (!phone && !email)}>
              {t("profile.security.modify")}
            </Button>
          }
        />
        <SecurityRow
          title={t("profile.security.emailRow")}
          desc={email ? maskEmail(email) : t("profile.security.emailRowDesc")}
          action={
            email ? (
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setDialog("emailChange")}>
                  {t("profile.security.modify")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-[#C85A54]/30 text-[#A33D38] hover:bg-[#C85A54]/10"
                  onClick={() => setDialog("emailUnbind")}
                  disabled={!phone}
                >
                  {t("profile.security.unbind")}
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setDialog("emailBind")}>
                {t("profile.security.bindEmail")}
              </Button>
            )
          }
        />
        <SecurityRow
          title={t("profile.security.deleteAccount")}
          desc={t("profile.security.deleteAccountDesc")}
          action={
            <Button variant="destructive" size="sm" onClick={() => setDialog("delete")} disabled={!channelAvailable}>
              {t("profile.security.deleteBtn")}
            </Button>
          }
        />
      </div>

      <ChangePasswordDialog
        open={dialog === "password"}
        onOpenChange={(o) => setDialog(o ? "password" : null)}
        phone={phone}
        email={email}
        smsEnabled={smsEnabled}
        onSuccess={onSuccess}
      />
      <ChangePhoneDialog
        open={dialog === "phone"}
        onOpenChange={(o) => setDialog(o ? "phone" : null)}
        phone={phone}
        email={email}
        smsEnabled={smsEnabled}
        onSuccess={onSuccess}
      />
      <ChangeEmailDialog
        open={dialog === "emailBind"}
        onOpenChange={(o) => setDialog(o ? "emailBind" : null)}
        email={email}
        mode="bind"
        onSuccess={onSuccess}
      />
      <ChangeEmailDialog
        open={dialog === "emailChange"}
        onOpenChange={(o) => setDialog(o ? "emailChange" : null)}
        email={email}
        mode="change"
        onSuccess={onSuccess}
      />
      <ChangeEmailDialog
        open={dialog === "emailUnbind"}
        onOpenChange={(o) => setDialog(o ? "emailUnbind" : null)}
        email={email}
        mode="unbind"
        onSuccess={onSuccess}
      />
      <DeleteAccountDialog
        open={dialog === "delete"}
        onOpenChange={(o) => setDialog(o ? "delete" : null)}
        phone={phone}
        email={email}
        smsEnabled={smsEnabled}
      />
    </SectionPanel>
  );
}

function SecurityRow({
  title,
  desc,
  action,
}: {
  title: string;
  desc: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-[#2A2F3A]">{title}</p>
        <p className="mt-1 break-all text-sm text-[#8B94A3]">{desc}</p>
      </div>
      {action}
    </div>
  );
}

/**
 * 认证信息面板：展示当前主体的认证状态。个人明细来自 GET /verification/status；
 * 企业普通成员只展示继承的工作区认证，不读取企业管理员的认证明细。
 * 仅国内版（logto）展示，与 RealnameBanner / RealnameGate 共用 useRealnameStatus 口径。
 */
function VerificationPanel() {
  const { t } = useTranslation();
  const { currentTenant } = useTenantContext();
  const {
    required,
    loading,
    items,
    inheritedFromEnterprise,
    managedByEnterpriseOwner,
    enterpriseSubjectName,
  } = useRealnameStatus();

  const currentVerificationType = verificationTypeForTenantType(currentTenant?.type);
  const verified = findVerifiedVerification(items, currentVerificationType);
  const isEnterprise = currentVerificationType === "ENTERPRISE";
  const verificationSatisfied =
    inheritedFromEnterprise ||
    (!managedByEnterpriseOwner && Boolean(verified));

  // 企业身份展示按开通态区分「认证中」与「已开通」：ENTERPRISE VERIFIED
  // 只代表资料已过实名，仍需人工审核 + provisioning ACTIVE 后企业账号才可用。
  const [enterpriseStatus, setEnterpriseStatus] = useState<EnterpriseVerificationStatus | null>(null);
  const shouldLoadEnterpriseStatus =
    required &&
    isEnterprise &&
    !managedByEnterpriseOwner &&
    Boolean(verified);
  useEffect(() => {
    if (!shouldLoadEnterpriseStatus) {
      setEnterpriseStatus(null);
      return;
    }
    let alive = true;
    getEnterpriseStatus()
      .then((res) => {
        if (alive) setEnterpriseStatus(res);
      })
      .catch(() => {
        if (alive) setEnterpriseStatus(null);
      });
    return () => {
      alive = false;
    };
  }, [shouldLoadEnterpriseStatus]);

  if (!required) return null;

  const enterpriseTypeLabel = isEnterprise
    ? enterpriseStatus?.verificationBadgeStatus === "VERIFIED"
      ? t("profile.verification.enterprise")
      : t("profile.verification.enterprisePending")
    : t("profile.verification.personal");
  const badgeVerified =
    verificationSatisfied &&
    (inheritedFromEnterprise ||
      !isEnterprise ||
      enterpriseStatus?.verificationBadgeStatus === "VERIFIED");
  const badgeVerifying = managedByEnterpriseOwner || Boolean(verified);

  return (
    <SectionPanel className="mt-4 w-full max-w-none px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-3 text-sm font-semibold text-[#2A2F3A]">
          {t("profile.verification.title")}
          {!loading && (
            <span
              className={
                badgeVerified
                  ? "rounded-full bg-[#22A06B]/10 px-2.5 py-0.5 text-xs font-medium text-[#1A7F53]"
                  : "rounded-full bg-[#E8B464]/15 px-2.5 py-0.5 text-xs font-medium text-[#7A5520]"
              }
            >
              {badgeVerified
                ? t("profile.verification.verified")
                : badgeVerifying
                  ? t("profile.verification.verifying")
                  : t("profile.verification.unverified")}
            </span>
          )}
        </h2>
        {!loading && !verificationSatisfied && !managedByEnterpriseOwner && (
          <Link
            to="/verification?redirect=%2Faccount"
            className="rounded-md bg-[#0E2A47] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#19295B]"
          >
            {t("profile.verification.goVerify")}
          </Link>
        )}
      </div>

      {loading ? (
        <p className="mt-4 text-sm text-[#8B94A3]">{t("profile.verification.loading")}</p>
      ) : managedByEnterpriseOwner ? (
        <>
          <dl className="mt-5 grid gap-x-12 gap-y-4 text-sm lg:grid-cols-2 xl:gap-x-24">
            <InfoItem
              label={t("profile.verification.type")}
              value={
                inheritedFromEnterprise
                  ? t("profile.verification.enterprise")
                  : t("profile.verification.enterprisePending")
              }
            />
            <InfoItem
              label={t("profile.verification.enterpriseName")}
              value={
                enterpriseSubjectName
                || currentTenant?.accountSubjectName?.trim()
                || currentTenant?.name
                || t("profile.emptyValue")
              }
            />
          </dl>
          <p
            className={
              inheritedFromEnterprise
                ? "mt-4 text-sm text-[#1A7F53]"
                : "mt-4 text-sm text-[#7A5520]"
            }
          >
            {t(
              inheritedFromEnterprise
                ? "profile.verification.inheritedHint"
                : "profile.verification.managedPendingHint",
            )}
          </p>
        </>
      ) : verified ? (
        <dl className="mt-5 grid gap-x-12 gap-y-4 text-sm lg:grid-cols-2 xl:gap-x-24">
          <InfoItem
            label={t("profile.verification.type")}
            value={enterpriseTypeLabel}
          />
          {verified.type === "ENTERPRISE" ? (
            <>
              <InfoItem
                label={t("profile.verification.enterpriseName")}
                value={maskEnterpriseName(verified.enterpriseName) || t("profile.emptyValue")}
              />
              <InfoItem
                label={t("profile.verification.uscc")}
                value={maskUscc(verified.uscc) || t("profile.emptyValue")}
              />
            </>
          ) : (
            <>
              <InfoItem
                label={t("profile.verification.realName")}
                value={verified.realNameMasked || t("profile.emptyValue")}
              />
              <InfoItem
                label={t("profile.verification.idCard")}
                value={verified.idCardMasked || t("profile.emptyValue")}
              />
            </>
          )}
          <InfoItem
            label={t("profile.verification.verifiedAt")}
            value={
              verified.verifiedAt
                ? new Date(verified.verifiedAt).toLocaleString()
                : t("profile.emptyValue")
            }
          />
        </dl>
      ) : (
        <p className="mt-4 text-sm text-[#8B94A3]">{t("profile.verification.unverifiedHint")}</p>
      )}
    </SectionPanel>
  );
}

function InfoItem({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
      <dt className="shrink-0 text-sm font-semibold text-[#8B94A3]">{label}:</dt>
      <dd className="min-w-0 break-all font-mono text-sm font-semibold text-[#2A2F3A]">{value}</dd>
    </div>
  );
}

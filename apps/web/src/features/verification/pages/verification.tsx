import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { REALNAME_CONSENT_VERSION } from "@ruidong/shared";
import { Copy, CopyCheck } from "lucide-react";
import { getSafeAuthRedirect } from "@/features/auth/auth-redirect";
import { getAuthConfig } from "@/features/auth/auth-config";
import {
  submitVerification,
  uploadEnterpriseLicense,
  submitEnterprisePayment,
  getEnterpriseStatus,
  retryEnterpriseProvisioning,
  findVerifiedVerification,
  verificationTypeForTenantType,
  type EnterpriseVerificationStatus,
  type PersonalIdType,
  type VerificationItem,
} from "@/lib/verification";
import { ApiError } from "@/lib/api-client";
import {
  invalidateRealnameStatus,
  useRealnameStatus,
} from "@/features/verification/use-realname-status";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { AuthField } from "@/features/auth/pages/auth-layout";
import { copyToClipboard } from "@/lib/clipboard";
import { maskEnterpriseName, maskUscc } from "@/lib/utils";
import { useOptionalTenantContext } from "@/features/tenant/tenant-context";

/**
 * 实名认证页（个人 / 企业）。渲染在 PlatformLayout 容器内（顶栏 + 侧栏 + 页脚），
 * 而非独占整页。登录与浏览不前置实名；未实名时由 RealnameBanner / RealnameGate /
 * 账号页 / 购买硬拦引导至本页。
 * 真实模式（realnameMode='aliyun'）提交经阿里云二要素核验；过渡模式（'fake'）提交即过。
 *
 * 个人认证与企业认证保持两个稳定 tab：个人 tab 只展示个人实名录入/详情，企业 tab
 * 展示企业资料提交或企业审核/开通状态，避免两个主体的信息堆在同一个视图里。
 */
export function VerificationPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const tenantContext = useOptionalTenantContext();
  const idType: PersonalIdType = "MAINLAND";
  const [realName, setRealName] = useState("");
  const [idCard, setIdCard] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const {
    loading: statusLoading,
    required: verificationRequired,
    inheritedFromEnterprise,
    managedByEnterpriseOwner,
    enterpriseSubjectName,
    items: verificationItems,
    refresh: refreshRealnameStatus,
  } = useRealnameStatus();

  const currentVerificationType = verificationTypeForTenantType(
    tenantContext?.currentTenant?.type,
  );
  const personalVerifiedItem = findVerifiedVerification(verificationItems, "PERSONAL");
  const verifiedItem = findVerifiedVerification(verificationItems, currentVerificationType);
  const enterpriseVerifiedItem = findVerifiedVerification(verificationItems, "ENTERPRISE");
  const verified =
    !verificationRequired ||
    inheritedFromEnterprise ||
    (!managedByEnterpriseOwner && Boolean(verifiedItem));

  const redirect = getSafeAuthRedirect(searchParams.get("redirect")) || "/credits";
  const { realnameMode } = getAuthConfig();
  const needConsent = realnameMode === "aliyun";

  // 认证模式切换：个人与企业两个稳定 tab，互不混排。
  const [mode, setMode] = useState<"personal" | "enterprise">("personal");
  useEffect(() => {
    if (currentVerificationType === "ENTERPRISE") setMode("enterprise");
  }, [currentVerificationType]);
  // 企业已认证但被驳回 enterprise_info/provision_conflict 时，可重新提交企业认证（重走二要素）。
  const [enterpriseReVerify, setEnterpriseReVerify] = useState(false);
  const [enterpriseStatus, setEnterpriseStatus] = useState<EnterpriseVerificationStatus | null>(null);

  async function handleSubmit() {
    setError("");
    if (!realName.trim() || !idCard.trim()) {
      setError(t("verification.identityRequired"));
      return;
    }
    if (needConsent && !consent) {
      setError(t("verification.consentRequired"));
      return;
    }
    setLoading(true);
    try {
      const result = await submitVerification({
        type: "PERSONAL",
        idType,
        realName: realName.trim(),
        idCard: idCard.trim(),
        ...(needConsent ? { consentVersion: REALNAME_CONSENT_VERSION } : {}),
      });
      if (result.verified) {
        invalidateRealnameStatus();
        await refreshRealnameStatus();
        window.location.assign(redirect);
      } else {
        setError(t("verification.submitFailed"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("verification.submitFailed"));
    } finally {
      setLoading(false);
    }
  }

  const isEnterpriseSubject = currentVerificationType === "ENTERPRISE";
  const hasEnterpriseOnboarding =
    !managedByEnterpriseOwner && Boolean(enterpriseVerifiedItem);
  useEffect(() => {
    if (!hasEnterpriseOnboarding) {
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
  }, [hasEnterpriseOnboarding]);

  async function handleEnterpriseVerificationSubmitted() {
    invalidateRealnameStatus();
    await refreshRealnameStatus();
    try {
      const status = await getEnterpriseStatus();
      setEnterpriseStatus(status);
    } catch {
      setEnterpriseStatus(null);
    }
    setEnterpriseReVerify(false);
  }

  const badgeVerified =
    verified &&
    (inheritedFromEnterprise ||
      !isEnterpriseSubject ||
      enterpriseStatus?.verificationBadgeStatus === "VERIFIED");
  const badgeVerifying = managedByEnterpriseOwner || verified;
  const enterpriseStatusBlock = enterpriseVerifiedItem ? (
    <div className="mt-6 border-t border-[#0E2A47]/8 pt-5">
      {enterpriseReVerify ? (
        <EnterpriseForm
          redirect={redirect}
          needConsent={needConsent}
          onSubmitted={handleEnterpriseVerificationSubmitted}
          onStatusChange={setEnterpriseStatus}
        />
      ) : (
        <EnterpriseProvisioningStatus
          initialData={enterpriseStatus}
          onStatusChange={setEnterpriseStatus}
          onReVerify={() => setEnterpriseReVerify(true)}
        />
      )}
    </div>
  ) : null;

  return (
    <ConsolePage title={t("verification.title")}>
      <SectionPanel className="w-full max-w-none px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-3 text-sm font-semibold text-[#2A2F3A]">
            {t("profile.verification.title")}
            {!statusLoading && (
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
        </div>

        {statusLoading ? (
          <p className="mt-4 text-sm text-[#8B94A3]">{t("profile.verification.loading")}</p>
        ) : (
          <>
            {!verified && !managedByEnterpriseOwner ? (
              <p className="mt-4 text-sm text-[#8B94A3]">
                {t("profile.verification.unverifiedHint")}
              </p>
            ) : null}
            <VerificationModeTabs mode={mode} onModeChange={setMode} />

            {mode === "personal" ? (
              personalVerifiedItem ? (
                <PersonalVerificationSummary verification={personalVerifiedItem} />
              ) : (
                <PersonalVerificationForm
                  realName={realName}
                  idCard={idCard}
                  consent={consent}
                  loading={loading}
                  error={error}
                  needConsent={needConsent}
                  onRealNameChange={setRealName}
                  onIdCardChange={setIdCard}
                  onConsentChange={(checked) => {
                    setConsent(checked);
                    if (checked && error === t("verification.consentRequired")) setError("");
                  }}
                  onSubmit={handleSubmit}
                />
              )
            ) : managedByEnterpriseOwner ? (
              <ManagedEnterpriseVerificationSummary
                enterpriseName={
                  enterpriseSubjectName
                  || tenantContext?.currentTenant?.accountSubjectName
                  || tenantContext?.currentTenant?.name
                }
                verified={inheritedFromEnterprise}
              />
            ) : enterpriseVerifiedItem ? (
              <EnterpriseVerificationSummary
                enterpriseVerification={enterpriseVerifiedItem}
                enterpriseStatus={enterpriseStatus}
                statusBlock={enterpriseStatusBlock}
              />
            ) : (
              <div className="mt-5 border-t border-[#0E2A47]/8 pt-5">
                <EnterpriseForm
                  redirect={redirect}
                  needConsent={needConsent}
                  onSubmitted={handleEnterpriseVerificationSubmitted}
                  onStatusChange={setEnterpriseStatus}
                />
              </div>
            )}
          </>
        )}
      </SectionPanel>
    </ConsolePage>
  );
}

function VerificationModeTabs({
  mode,
  onModeChange,
}: {
  mode: "personal" | "enterprise";
  onModeChange: (mode: "personal" | "enterprise") => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-5 inline-flex rounded-lg border border-[#0E2A47]/12 p-0.5 text-sm">
      <button
        type="button"
        onClick={() => onModeChange("personal")}
        className={
          mode === "personal"
            ? "rounded-md bg-[#0E2A47] px-4 py-1.5 font-medium text-white"
            : "rounded-md px-4 py-1.5 font-medium text-[#0E2A47]/70"
        }
      >
        {t("verification.tabPersonal")}
      </button>
      <button
        type="button"
        onClick={() => onModeChange("enterprise")}
        className={
          mode === "enterprise"
            ? "rounded-md bg-[#0E2A47] px-4 py-1.5 font-medium text-white"
            : "rounded-md px-4 py-1.5 font-medium text-[#0E2A47]/70"
        }
      >
        {t("verification.tabEnterprise")}
      </button>
    </div>
  );
}

function PersonalVerificationSummary({ verification }: { verification: VerificationItem }) {
  const { t } = useTranslation();
  return (
    <dl className="mt-5 grid gap-x-12 gap-y-4 border-t border-[#0E2A47]/8 pt-5 text-sm lg:grid-cols-2 xl:gap-x-24">
      <InfoItem label={t("profile.verification.type")} value={t("profile.verification.personal")} />
      <InfoItem
        label={t("profile.verification.realName")}
        value={verification.realNameMasked || t("profile.emptyValue")}
      />
      <InfoItem
        label={t("profile.verification.idCard")}
        value={verification.idCardMasked || t("profile.emptyValue")}
      />
      <InfoItem
        label={t("profile.verification.verifiedAt")}
        value={
          verification.verifiedAt
            ? new Date(verification.verifiedAt).toLocaleString()
            : t("profile.emptyValue")
        }
      />
    </dl>
  );
}

function ManagedEnterpriseVerificationSummary({
  enterpriseName,
  verified,
}: {
  enterpriseName?: string | null;
  verified: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-6 border-t border-[#0E2A47]/8 pt-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-[#2A2F3A]">
          {t("verification.tabEnterprise")}
        </h3>
        <span
          className={
            verified
              ? "rounded-full bg-[#22A06B]/10 px-2.5 py-0.5 text-xs font-medium text-[#1A7F53]"
              : "rounded-full bg-[#E8B464]/15 px-2.5 py-0.5 text-xs font-medium text-[#7A5520]"
          }
        >
          {verified
            ? t("profile.verification.verified")
            : t("profile.verification.verifying")}
        </span>
      </div>
      <dl className="mt-4 grid gap-x-12 gap-y-4 text-sm lg:grid-cols-2 xl:gap-x-24">
        <InfoItem
          label={t("profile.verification.type")}
          value={
            verified
              ? t("profile.verification.enterprise")
              : t("profile.verification.enterprisePending")
          }
        />
        <InfoItem
          label={t("profile.verification.enterpriseName")}
          value={enterpriseName || t("profile.emptyValue")}
        />
      </dl>
      <p
        className={
          verified
            ? "mt-5 rounded-lg border border-[#22A06B]/20 bg-[#22A06B]/8 p-3 text-sm text-[#1A7F53]"
            : "mt-5 rounded-lg border border-[#E8B464]/30 bg-[#E8B464]/8 p-3 text-sm text-[#7A5520]"
        }
      >
        {t(
          verified
            ? "profile.verification.inheritedHint"
            : "profile.verification.managedPendingHint",
        )}
      </p>
    </div>
  );
}

function PersonalVerificationForm({
  realName,
  idCard,
  consent,
  loading,
  error,
  needConsent,
  onRealNameChange,
  onIdCardChange,
  onConsentChange,
  onSubmit,
}: {
  realName: string;
  idCard: string;
  consent: boolean;
  loading: boolean;
  error: string;
  needConsent: boolean;
  onRealNameChange: (value: string) => void;
  onIdCardChange: (value: string) => void;
  onConsentChange: (value: boolean) => void;
  onSubmit: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <form
      className="mt-5 border-t border-[#0E2A47]/8 pt-5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit();
      }}
    >
      <div className="grid gap-x-12 gap-y-4 lg:grid-cols-2 xl:gap-x-24">
        <AuthField
          id="vf-realname"
          label={t("verification.realName")}
          value={realName}
          onChange={(e) => onRealNameChange(e.target.value)}
          placeholder={t("verification.realNamePlaceholder")}
          autoComplete="name"
          maxLength={64}
        />
        <AuthField
          id="vf-idcard"
          label={t("verification.idCard")}
          value={idCard}
          onChange={(e) => onIdCardChange(e.target.value)}
          placeholder={t("verification.idCardPlaceholder")}
          autoComplete="off"
          inputMode="text"
          maxLength={18}
        />
      </div>

      {needConsent ? (
        <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-xs leading-5 text-[#0E2A47]/70">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => onConsentChange(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#C9CDD3] accent-[#0E2A47]"
          />
          <span>{t("verification.consent")}</span>
        </label>
      ) : null}

      <p className="mt-5 rounded-lg border border-[#E8B464]/30 bg-[#E8B464]/8 p-2.5 text-xs leading-5 text-[#7A5520]">
        {t("verification.sensitiveHint")}
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-2.5 text-sm text-[#A33D38]"
        >
          {error}
        </p>
      ) : null}

      <div className="mt-5 flex justify-end">
        <Button type="submit" disabled={loading || (needConsent && !consent)}>
          {loading ? t("verification.submitting") : t("verification.submit")}
        </Button>
      </div>
    </form>
  );
}

function EnterpriseVerificationSummary({
  enterpriseVerification,
  enterpriseStatus,
  statusBlock,
}: {
  enterpriseVerification: VerificationItem;
  enterpriseStatus: EnterpriseVerificationStatus | null;
  statusBlock?: ReactNode;
}) {
  const { t } = useTranslation();
  const enterpriseBadgeVerified = enterpriseStatus?.verificationBadgeStatus === "VERIFIED";
  const enterpriseBadgeRejected = enterpriseStatus?.reviewStatus === "REJECTED";
  const enterpriseBadgeLabel = enterpriseBadgeVerified
    ? t("profile.verification.verified")
    : enterpriseBadgeRejected
      ? t("profile.verification.enterpriseRejected")
      : t("profile.verification.enterprisePending");
  const enterpriseTypeLabel = enterpriseBadgeVerified
    ? t("profile.verification.enterprise")
    : enterpriseBadgeRejected
      ? t("profile.verification.enterpriseRejected")
      : t("profile.verification.enterprisePending");

  return (
    <div className="mt-6 border-t border-[#0E2A47]/8 pt-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-[#2A2F3A]">{t("verification.tabEnterprise")}</h3>
        <span
          className={
            enterpriseBadgeVerified
              ? "rounded-full bg-[#22A06B]/10 px-2.5 py-0.5 text-xs font-medium text-[#1A7F53]"
              : enterpriseBadgeRejected
                ? "rounded-full bg-[#C85A54]/10 px-2.5 py-0.5 text-xs font-medium text-[#A33D38]"
                : "rounded-full bg-[#E8B464]/15 px-2.5 py-0.5 text-xs font-medium text-[#7A5520]"
          }
        >
          {enterpriseBadgeLabel}
        </span>
      </div>

      <dl className="mt-4 grid gap-x-12 gap-y-4 text-sm lg:grid-cols-2 xl:gap-x-24">
        <InfoItem
          label={t("profile.verification.type")}
          value={enterpriseTypeLabel}
        />
        <InfoItem
          label={t("profile.verification.enterpriseName")}
          value={maskEnterpriseName(enterpriseVerification.enterpriseName) || t("profile.emptyValue")}
        />
        <InfoItem
          label={t("profile.verification.uscc")}
          value={maskUscc(enterpriseVerification.uscc) || t("profile.emptyValue")}
        />
        <InfoItem
          label={t("profile.verification.verifiedAt")}
          value={
            enterpriseVerification.verifiedAt
              ? new Date(enterpriseVerification.verifiedAt).toLocaleString()
              : t("profile.emptyValue")
          }
        />
      </dl>

      {statusBlock}
    </div>
  );
}

/**
 * 企业认证表单（独立分支，与个人分支互不影响）：企业名/uscc → 上传营业执照 → 授权 → 提交 →
 * 提交成功后展示开通状态轮询。企业提交 payload 为 { type:"ENTERPRISE", enterpriseName, uscc, licenseFileId }。
 */
function EnterpriseForm({
  redirect: _redirect,
  needConsent,
  onSubmitted,
  onStatusChange,
}: {
  redirect: string;
  needConsent: boolean;
  onSubmitted?: () => void | Promise<void>;
  onStatusChange?: (status: EnterpriseVerificationStatus) => void;
}) {
  const { t } = useTranslation();
  const [enterpriseName, setEnterpriseName] = useState("");
  const [uscc, setUscc] = useState("");
  const [consent, setConsent] = useState(false);
  const [licenseFileId, setLicenseFileId] = useState<string | null>(null);
  const [licenseName, setLicenseName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  function mapEnterpriseError(err: unknown): string {
    if (err instanceof ApiError) {
      switch (err.code) {
        case "enterprise_verify_inconsistent":
          return t("verification.enterpriseVerifyInconsistent");
        case "enterprise_verify_not_found":
          return t("verification.enterpriseVerifyNotFound");
        case "enterprise_verify_provider_unavailable":
        case "enterprise_verify_provider_quota_exhausted":
          return t("verification.enterpriseVerifyUnavailable");
        case "license_required":
          return t("verification.licenseRequired");
        case "license_invalid_type":
          return t("verification.licenseInvalidType");
        case "license_too_large":
          return t("verification.licenseTooLarge");
        case "license_mime_mismatch":
          return t("verification.licenseMimeMismatch");
        default:
          return err.message;
      }
    }
    return err instanceof Error ? err.message : t("verification.submitFailed");
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setError("");
    setUploading(true);
    try {
      const res = await uploadEnterpriseLicense(file);
      setLicenseFileId(res.licenseFileId);
      setLicenseName(file.name);
    } catch (err) {
      setError(mapEnterpriseError(err));
      setLicenseFileId(null);
      setLicenseName("");
    } finally {
      setUploading(false);
    }
  }

  async function handleSubmit() {
    setError("");
    if (!enterpriseName.trim() || !uscc.trim()) {
      setError(t("verification.enterpriseRequired"));
      return;
    }
    if (!licenseFileId) {
      setError(t("verification.licenseRequired"));
      return;
    }
    if (needConsent && !consent) {
      setError(t("verification.consentRequired"));
      return;
    }
    setLoading(true);
    try {
      const result = await submitVerification({
        type: "ENTERPRISE",
        enterpriseName: enterpriseName.trim(),
        uscc: uscc.trim(),
        licenseFileId,
        ...(needConsent ? { consentVersion: REALNAME_CONSENT_VERSION } : {}),
      });
      if (result.verified) {
        await onSubmitted?.();
        // 不整页跳转：企业实名通过后进入账户开通阶段，原地轮询开通状态。
        setSubmitted(true);
      } else {
        setError(t("verification.submitFailed"));
      }
    } catch (err) {
      setError(mapEnterpriseError(err));
    } finally {
      setLoading(false);
    }
  }

  if (submitted) {
    return (
      <EnterpriseProvisioningStatus
        onStatusChange={onStatusChange}
        onReVerify={() => setSubmitted(false)}
      />
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
    >
      <div className="grid gap-x-12 gap-y-4 lg:grid-cols-2 xl:gap-x-24">
        <AuthField
          id="vf-ent-name"
          label={t("verification.enterpriseName")}
          value={enterpriseName}
          onChange={(e) => setEnterpriseName(e.target.value)}
          placeholder={t("verification.enterpriseNamePlaceholder")}
          autoComplete="organization"
          maxLength={128}
        />
        <AuthField
          id="vf-uscc"
          label={t("verification.uscc")}
          value={uscc}
          onChange={(e) => setUscc(e.target.value.toUpperCase())}
          placeholder={t("verification.usccPlaceholder")}
          autoComplete="off"
          inputMode="text"
          maxLength={18}
        />
      </div>

      <div className="mt-5">
        <p className="text-sm font-semibold text-[#2A2F3A]">{t("verification.licenseLabel")}</p>
        <p className="mt-1 text-xs leading-5 text-[#8B94A3]">{t("verification.licenseHint")}</p>
        <div className="mt-2 flex items-center gap-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? t("verification.licenseUploading") : t("verification.licenseChoose")}
          </Button>
          {licenseFileId ? (
            <span className="text-xs text-[#1A7F53]">
              {t("verification.licenseUploaded")}: {licenseName}
            </span>
          ) : null}
        </div>
      </div>

      {needConsent ? (
        <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-xs leading-5 text-[#0E2A47]/70">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => {
              setConsent(e.target.checked);
              if (e.target.checked && error === t("verification.consentRequired")) setError("");
            }}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#C9CDD3] accent-[#0E2A47]"
          />
          <span>{t("verification.enterpriseConsent")}</span>
        </label>
      ) : null}

      <p className="mt-5 rounded-lg border border-[#E8B464]/30 bg-[#E8B464]/8 p-2.5 text-xs leading-5 text-[#7A5520]">
        {t("verification.enterpriseSwitchWarning")}
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-2.5 text-sm text-[#A33D38]"
        >
          {error}
        </p>
      ) : null}

      <div className="mt-5 flex justify-end">
        <Button type="submit" disabled={loading || uploading || (needConsent && !consent)}>
          {loading ? t("verification.submitting") : t("verification.enterpriseSubmit")}
        </Button>
      </div>
    </form>
  );
}

/**
 * 企业账户开通/审核状态（提交后 / 企业已认证态复用）。人工审核改造后覆盖多步：
 * AWAITING_PAYMENT（对公转账 + 填写打款金额，提交转待审核）→ PENDING_REVIEW（轮询）
 * → REJECTED（按 rejectCategory 双回路）→ APPROVED→provisioning（开通失败与驳回文案区分）。
 */
function EnterpriseProvisioningStatus({
  initialData = null,
  onStatusChange,
  onReVerify,
}: {
  initialData?: EnterpriseVerificationStatus | null;
  onStatusChange?: (status: EnterpriseVerificationStatus) => void;
  onReVerify?: () => void;
}) {
  const { t } = useTranslation();
  const [data, setData] = useState<EnterpriseVerificationStatus | null>(initialData);
  const [retrying, setRetrying] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [actionError, setActionError] = useState("");
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const status = data?.provisioningStatus ?? "PENDING";
  const reviewStatus = data?.reviewStatus ?? null;

  useEffect(() => {
    if (initialData) setData(initialData);
  }, [initialData]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const res = await getEnterpriseStatus();
        if (!alive) return;
        setData(res);
        onStatusChange?.(res);
        const done =
          (res.reviewStatus === "APPROVED" || res.reviewStatus === null) &&
          (res.provisioningStatus === "ACTIVE" || res.provisioningStatus === "FAILED_FINAL");
        // 待付款/待审核/驳回均继续轮询（等运营动作）；provisioning 终态才停。
        if (!done) timer = setTimeout(poll, 4000);
      } catch {
        if (alive) timer = setTimeout(poll, 6000);
      }
    };
    void poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  async function refresh() {
    try {
      const res = await getEnterpriseStatus();
      setData(res);
      onStatusChange?.(res);
    } catch {
      /* 下次轮询兜底 */
    }
  }

  async function handleRetry() {
    setRetrying(true);
    try {
      await retryEnterpriseProvisioning();
      await refresh();
    } catch {
      /* 保持当前展示 */
    } finally {
      setRetrying(false);
    }
  }

  // 提交打款金额 → 转待审核（AWAITING_PAYMENT / 驳回 payment_proof 重填共用）。
  async function handlePaymentSubmit() {
    setActionError("");
    const amount = Number(paymentAmount);
    if (!Number.isFinite(amount) || amount <= 0 || !/^\d+(\.\d{1,2})?$/.test(paymentAmount.trim())) {
      setActionError(t("verification.paymentAmountRequired"));
      return;
    }
    setSubmittingPayment(true);
    try {
      const res = await submitEnterprisePayment({ paymentAmount: paymentAmount.trim() });
      setData(res);
      setPaymentAmount("");
      onStatusChange?.(res);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("verification.submitFailed"));
    } finally {
      setSubmittingPayment(false);
    }
  }

  const headline = data?.displayStatus || t("verification.provisioning");

  // ——待付款 / 驳回(payment_proof) 重填：填写打款金额入口——
  const paymentRejected =
    reviewStatus === "REJECTED" && data?.rejectCategory === "payment_proof";
  const showPaymentAmount = reviewStatus === "AWAITING_PAYMENT" || paymentRejected;
  const showProvisioningError =
    reviewStatus === "APPROVED" &&
    data?.lastError &&
    status !== "ACTIVE";
  // ——需重走企业认证：企业信息有误 / 作废退回——
  const showReVerify =
    reviewStatus === "REJECTED" &&
    (data?.rejectCategory === "enterprise_info" || data?.rejectCategory === "provision_conflict");

  const corp = data?.corpTransfer ?? null;
  const showTransferInfo =
    Boolean(corp) &&
    (reviewStatus === "AWAITING_PAYMENT" ||
      reviewStatus === "PENDING_REVIEW" ||
      paymentRejected ||
      (reviewStatus === "APPROVED" && status !== "ACTIVE"));
  const paymentAmountValue = data?.paymentAmount == null ? null : String(data.paymentAmount);
  const paymentSubmittedAtValue = data?.paymentSubmittedAt
    ? new Date(data.paymentSubmittedAt).toLocaleString()
    : null;
  const copyableTransferRows = [
    corp?.accountName
      ? {
          id: "corp-account-name",
          label: t("verification.corpAccountName"),
          value: corp.accountName,
        }
      : null,
    corp?.bankName
      ? {
          id: "corp-bank-name",
          label: t("verification.corpBankName"),
          value: corp.bankName,
        }
      : null,
    corp?.accountNumber
      ? {
          id: "corp-account-number",
          label: t("verification.corpAccountNumber"),
          value: corp.accountNumber,
        }
      : null,
    data?.applicationNo
      ? {
          id: "application-no",
          label: t("verification.applicationNo"),
          value: data.applicationNo,
        }
      : null,
    paymentAmountValue
      ? {
          id: "payment-amount",
          label: t("verification.paymentSubmittedAmount"),
          value: paymentAmountValue,
        }
      : null,
  ].filter((row): row is { id: string; label: string; value: string } => Boolean(row));

  async function handleCopy(value: string, field: string) {
    const copied = await copyToClipboard(value);
    if (!copied) {
      setActionError(t("verification.copyFailed"));
      return;
    }
    setCopiedField(field);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopiedField(null), 1500);
  }

  return (
    <div>
      <p className="text-sm font-semibold text-[#2A2F3A]">{headline}</p>

      {/* 驳回原因（各类）：紧跟未通过标题，避免裸文本原因被误认为金额/状态码。 */}
      {reviewStatus === "REJECTED" && data?.rejectReason ? (
        <p className="mt-1 text-xs text-[#A33D38]">
          {t("verification.rejectReason")}: {data.rejectReason}
        </p>
      ) : null}

      {/* 对公账户信息在打款前、等待审核、付款信息驳回和开通失败阶段持续可见，方便核对与复制。 */}
      {showTransferInfo ? (
        <div className="mt-3 rounded-lg border border-[#0E2A47]/12 bg-[#0E2A47]/[0.02] p-3 text-xs leading-6 text-[#2A2F3A]">
          {reviewStatus === "AWAITING_PAYMENT" || paymentRejected ? (
            <p className="text-[#7A5520]">
              {paymentRejected
                ? t("verification.paymentRejectedGuide")
                : corp?.hint || t("verification.awaitingPaymentGuide")}
            </p>
          ) : null}
          <dl className="mt-3 space-y-3">
            {copyableTransferRows.map((row) => (
              <CopyableProofInfo
                key={row.id}
                label={row.label}
                value={row.value}
                copied={copiedField === row.id}
                copyLabel={t("verification.copy")}
                copiedLabel={t("verification.copied")}
                onCopy={() => void handleCopy(row.value, row.id)}
              />
            ))}
            {paymentSubmittedAtValue ? (
              <StaticProofInfo
                label={t("verification.paymentSubmittedAt")}
                value={paymentSubmittedAtValue}
              />
            ) : null}
          </dl>
        </div>
      ) : null}

      {/* 开通失败错误（审核已过但 provisioning 失败），与驳回区分（G1）。 */}
      {showProvisioningError ? (
        <p className="mt-1 text-xs text-[#A33D38]">
          {formatEnterpriseProvisioningError(data.lastError, t)}
        </p>
      ) : null}

      {actionError ? <p className="mt-2 text-xs text-[#A33D38]">{actionError}</p> : null}

      {/* 填写打款金额入口（待付款 / 驳回 payment_proof 重填）。 */}
      {showPaymentAmount ? (
        <div className="mt-3 flex flex-col gap-2 sm:max-w-xs">
          <label className="text-xs font-semibold text-[#2A2F3A]" htmlFor="enterprise-payment-amount">
            {t("verification.paymentAmount")}
          </label>
          <input
            id="enterprise-payment-amount"
            value={paymentAmount}
            onChange={(e) => {
              setPaymentAmount(e.target.value.replace(/[^\d.]/g, ""));
              if (actionError === t("verification.paymentAmountRequired")) setActionError("");
            }}
            inputMode="decimal"
            placeholder={t("verification.paymentAmountPlaceholder")}
            className="h-10 rounded-lg border border-[#D8DDE6] bg-white px-3 text-sm outline-none transition focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/10"
          />
          <div className="flex">
            <Button
              type="button"
              disabled={submittingPayment}
              onClick={() => void handlePaymentSubmit()}
            >
              {submittingPayment ? t("verification.submitting") : t("verification.submitPaymentAmount")}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 需重走企业认证（企业信息有误 / 作废退回）。 */}
      {showReVerify && onReVerify ? (
        <div className="mt-3">
          <Button type="button" variant="secondary" onClick={onReVerify}>
            {t("verification.reVerify")}
          </Button>
        </div>
      ) : null}

      {/* provisioning 可重试（审核已过、开通失败可重试）。 */}
      {data?.retryable ? (
        <div className="mt-3">
          <Button type="button" variant="secondary" disabled={retrying} onClick={() => void handleRetry()}>
            {retrying ? t("verification.retrying") : t("verification.retry")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function CopyableProofInfo({
  label,
  value,
  copied,
  copyLabel,
  copiedLabel,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  copyLabel: string;
  copiedLabel: string;
  onCopy: () => void;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[#8B94A3]">{label}:</dt>
      <dd className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-all font-mono text-sm font-semibold text-[#2A2F3A]">
          {value}
        </span>
        <button
          type="button"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[#0E2A47]/12 bg-white px-2 text-xs font-medium text-[#0E2A47] transition hover:border-[#0E2A47]/25 hover:bg-[#0E2A47]/5"
          onClick={onCopy}
          aria-label={`${copied ? copiedLabel : copyLabel} ${label}`}
        >
          {copied ? <CopyCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? copiedLabel : copyLabel}
        </button>
      </dd>
    </div>
  );
}

function StaticProofInfo({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[#8B94A3]">{label}:</dt>
      <dd className="mt-1 min-w-0 break-all font-mono text-sm font-semibold text-[#2A2F3A]">
        {value}
      </dd>
    </div>
  );
}

function formatEnterpriseProvisioningError(
  message: string | null | undefined,
  t: (key: string) => string,
): string {
  const raw = message ?? "";
  if (raw.includes("enterprise_uscc_conflict")) {
    return t("verification.provisionFailedUsccConflict");
  }
  return t("verification.provisionFailedGeneric");
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
      <dt className="shrink-0 text-sm font-semibold text-[#8B94A3]">{label}:</dt>
      <dd className="min-w-0 break-all font-mono text-sm font-semibold text-[#2A2F3A]">{value}</dd>
    </div>
  );
}

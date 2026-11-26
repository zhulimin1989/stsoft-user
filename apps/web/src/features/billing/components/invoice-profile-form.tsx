import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { InvoiceProfile, InvoiceProfileKind, InvoiceType } from "@ruidong/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { invoicesApi, type CreateOrUpdateProfileBody } from "@/features/billing/api/invoices-api";
import { useAuth } from "@/hooks/use-auth";

interface Props {
  initial?: InvoiceProfile | null;
  onSaved: (profile: InvoiceProfile) => void;
  onCancel: () => void;
  /** 可选：显式寻址的工作区（TokenPlan 场景传个人 tenant）；不传沿用当前工作区。 */
  tenantId?: string;
}

const KINDS: InvoiceProfileKind[] = ["ENTERPRISE", "PERSONAL"];
const DOMESTIC_TYPES: InvoiceType[] = ["VAT_NORMAL", "VAT_SPECIAL"];

function emptyForm(domestic: boolean, defaultEmail?: string | null): CreateOrUpdateProfileBody {
  return {
    kind: domestic ? "ENTERPRISE" : "PERSONAL",
    invoiceType: domestic ? "VAT_NORMAL" : "COMMERCIAL_HK",
    title: "",
    taxNo: "",
    bankName: "",
    bankAccount: "",
    registeredAddress: "",
    registeredPhone: "",
    recipientName: "",
    recipientEmail: defaultEmail ?? "",
    recipientPhone: "",
    recipientAddress: "",
    isDefault: false,
  };
}

function toForm(p: InvoiceProfile): CreateOrUpdateProfileBody {
  return {
    kind: p.kind,
    invoiceType: p.invoiceType,
    title: p.title,
    taxNo: p.taxNo ?? "",
    bankName: p.bankName ?? "",
    bankAccount: p.bankAccount ?? "",
    registeredAddress: p.registeredAddress ?? "",
    registeredPhone: p.registeredPhone ?? "",
    recipientName: p.recipientName ?? "",
    recipientEmail: p.recipientEmail ?? "",
    recipientPhone: p.recipientPhone ?? "",
    recipientAddress: p.recipientAddress ?? "",
    isDefault: p.isDefault,
  };
}

function normalize(body: CreateOrUpdateProfileBody, domestic: boolean): CreateOrUpdateProfileBody {
  const trim = (v: string | null | undefined) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s.length === 0 ? null : s;
  };
  const normalized = {
    ...body,
    title: body.title.trim(),
    taxNo: trim(body.taxNo),
    bankName: trim(body.bankName),
    bankAccount: trim(body.bankAccount),
    registeredAddress: trim(body.registeredAddress),
    registeredPhone: trim(body.registeredPhone),
    recipientName: trim(body.recipientName),
    recipientEmail: trim(body.recipientEmail),
    recipientPhone: trim(body.recipientPhone),
    recipientAddress: trim(body.recipientAddress),
  };
  if (domestic && normalized.kind === "PERSONAL") {
    return {
      ...normalized,
      invoiceType: "VAT_NORMAL",
      taxNo: null,
      bankName: null,
      bankAccount: null,
      registeredAddress: null,
      registeredPhone: null,
    };
  }
  return normalized;
}

export function InvoiceProfileForm({ initial, onSaved, onCancel, tenantId }: Props) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const domestic = isDomesticDeployment();
  const defaultEmailApplied = useRef(Boolean(initial || user?.email));
  const [form, setForm] = useState<CreateOrUpdateProfileBody>(
    initial ? toForm(initial) : emptyForm(domestic, user?.email),
  );
  const [saving, setSaving] = useState(false);

  const isEnterprise = form.kind === "ENTERPRISE";

  useEffect(() => {
    if (initial || defaultEmailApplied.current || !user?.email) return;
    defaultEmailApplied.current = true;
    setForm((current) =>
      current.recipientEmail ? current : { ...current, recipientEmail: user.email },
    );
  }, [initial, user?.email]);

  const update = <K extends keyof CreateOrUpdateProfileBody>(
    key: K,
    value: CreateOrUpdateProfileBody[K],
  ) => setForm((prev) => ({ ...prev, [key]: value }));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) {
      toast.error(t("creditDetails.invoices.errors.titleRequired"));
      return;
    }
    if (!domestic) {
      // 海外只需要 name / email / billing address
      if (!(form.recipientEmail ?? "").trim()) {
        toast.error(t("creditDetails.invoices.errors.emailRequired"));
        return;
      }
      if (!(form.recipientAddress ?? "").trim()) {
        toast.error(t("creditDetails.invoices.errors.addressRequired"));
        return;
      }
    } else {
      if (isEnterprise && !(form.taxNo ?? "").trim()) {
        toast.error(t("creditDetails.invoices.errors.taxNoRequired"));
        return;
      }
      if (!(form.recipientEmail ?? "").trim()) {
        toast.error(t("creditDetails.invoices.errors.emailRequired"));
        return;
      }
    }
    setSaving(true);
    try {
      const payload = normalize(form, domestic);
      const saved = initial
        ? await invoicesApi.updateProfile(initial.id, payload, tenantId)
        : await invoicesApi.createProfile(payload, tenantId);
      toast.success(
        t(
          initial
            ? "creditDetails.invoices.toast.profileSaved"
            : "creditDetails.invoices.toast.profileCreated",
        ),
      );
      onSaved(saved);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t("creditDetails.invoices.errors.profileSaveFailed");
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  if (!domestic) {
    // 海外（Stripe 风格）：抬头类型 / 姓名 / 邮箱 / 账单地址。
    // kind 写入 profileSnapshot，后端据此选个人/企业 Invoice 模板。
    // 企业模板 Bill To 无 email 格，但表单仍收邮箱给 PSA JSON。
    return (
      <form onSubmit={handleSubmit} className="space-y-3">
        <RadioField<InvoiceProfileKind>
          label={t("creditDetails.invoices.profile.kindLabel")}
          name="invoice-profile-kind"
          value={form.kind}
          options={KINDS.map((kind) => ({
            value: kind,
            label: t(`creditDetails.invoices.profile.kind.${kind}`),
          }))}
          onChange={(value) => update("kind", value)}
        />
        <Field label={t("creditDetails.invoices.profile.fields.overseasName")} required>
          <Input
            value={form.title}
            onChange={(e) => update("title", e.target.value)}
            maxLength={200}
          />
        </Field>
        <Field
          label={t("creditDetails.invoices.profile.fields.overseasEmail")}
          required
        >
          <Input
            type="email"
            value={form.recipientEmail ?? ""}
            onChange={(e) => update("recipientEmail", e.target.value)}
            maxLength={120}
          />
        </Field>
        <Field
          label={t("creditDetails.invoices.profile.fields.overseasBillingAddress")}
          required
        >
          <Input
            value={form.recipientAddress ?? ""}
            onChange={(e) => update("recipientAddress", e.target.value)}
            maxLength={400}
          />
        </Field>

        <label className="flex items-center gap-2 text-xs text-[#6B7280]">
          <input
            type="checkbox"
            checked={!!form.isDefault}
            onChange={(e) => update("isDefault", e.target.checked)}
          />
          {t("creditDetails.invoices.profile.setDefaultHint")}
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
            {t("creditDetails.invoices.profile.cancel")}
          </Button>
          <Button type="submit" disabled={saving}>
            {t("creditDetails.invoices.profile.save")}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <RadioField<InvoiceProfileKind>
        label={t("creditDetails.invoices.profile.kindLabel")}
        name="invoice-profile-kind"
        value={form.kind}
        options={KINDS.map((kind) => ({
          value: kind,
          label: t(`creditDetails.invoices.profile.kind.${kind}`),
        }))}
        onChange={(value) => update("kind", value)}
      />

      {isEnterprise ? (
        <RadioField<InvoiceType>
          label={t("creditDetails.invoices.profile.invoiceTypeLabel")}
          name="invoice-profile-type"
          value={form.invoiceType}
          options={DOMESTIC_TYPES.map((invoiceType) => ({
            value: invoiceType,
            label: t(`creditDetails.invoices.profile.invoiceType.${invoiceType}`),
          }))}
          onChange={(value) => update("invoiceType", value)}
        />
      ) : null}

      <Field label="发票抬头" required>
        <Input
          value={form.title}
          onChange={(e) => update("title", e.target.value)}
          placeholder=""
          maxLength={200}
        />
      </Field>

      {isEnterprise ? (
        <>
          <Field label="纳税人识别号" required>
            <Input
              value={form.taxNo ?? ""}
              onChange={(e) => update("taxNo", e.target.value)}
              maxLength={64}
            />
          </Field>
          <Field label={t("creditDetails.invoices.profile.fields.bankName")}>
            <Input
              value={form.bankName ?? ""}
              onChange={(e) => update("bankName", e.target.value)}
              maxLength={120}
            />
          </Field>
          <Field label={t("creditDetails.invoices.profile.fields.bankAccount")}>
            <Input
              value={form.bankAccount ?? ""}
              onChange={(e) => update("bankAccount", e.target.value)}
              maxLength={64}
            />
          </Field>
          <Field label={t("creditDetails.invoices.profile.fields.registeredAddress")}>
            <Input
              value={form.registeredAddress ?? ""}
              onChange={(e) => update("registeredAddress", e.target.value)}
              maxLength={400}
            />
          </Field>
          <Field label={t("creditDetails.invoices.profile.fields.registeredPhone")}>
            <Input
              value={form.registeredPhone ?? ""}
              onChange={(e) => update("registeredPhone", e.target.value)}
              maxLength={40}
            />
          </Field>
        </>
      ) : null}

      <Field label="发票接收邮箱" required>
        <Input
          type="email"
          value={form.recipientEmail ?? ""}
          onChange={(e) => update("recipientEmail", e.target.value)}
          maxLength={120}
        />
      </Field>

      <label className="flex items-center gap-2 text-xs text-[#6B7280]">
        <input
          type="checkbox"
          checked={!!form.isDefault}
          onChange={(e) => update("isDefault", e.target.checked)}
        />
        {t("creditDetails.invoices.profile.setDefaultHint")}
      </label>

      <div className="flex justify-end gap-2 pt-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          {t("creditDetails.invoices.profile.cancel")}
        </Button>
        <Button type="submit" disabled={saving}>
          {t("creditDetails.invoices.profile.save")}
        </Button>
      </div>
    </form>
  );
}

function RadioField<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="text-xs text-[#6B7280]">
        {label}
        <span aria-hidden="true" className="ml-0.5 text-red-500">*</span>
      </div>
      <div className="flex flex-wrap items-center gap-6">
        {options.map((option) => (
          <label key={option.value} className="inline-flex items-center gap-2 text-sm font-medium text-[#0E2A47]">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="h-4 w-4 accent-[#1E5BFF]"
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs text-[#6B7280]">
        {label}
        {required ? <span aria-hidden="true" className="ml-0.5 text-red-500">*</span> : null}
      </span>
      {children}
    </label>
  );
}

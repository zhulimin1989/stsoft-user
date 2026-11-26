import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ArrowLeft, CheckCircle2, Download, Info, Pencil, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import {
  invoicesApi,
  randomIdempotencyKey,
  type CreateOrUpdateProfileBody,
} from "@/features/billing/api/invoices-api";
import { InvoiceApplicationDetailDialog } from "@/features/billing/components/invoice-application-detail-dialog";
import { InvoiceProfilesDialog } from "@/features/billing/components/invoice-profiles-dialog";
import { isInvoicePdfDownloadable } from "@/features/billing/invoice-pdf";
import { useAuth } from "@/hooks/use-auth";
import { formatCurrencyCents } from "@/lib/format";
import type {
  InvoiceApplication,
  InvoiceApplicationStatus,
  InvoiceLineDescription,
  InvoiceProfile,
  InvoiceablePeriod,
} from "@ruidong/shared";

type ApplyStep = 1 | 2 | 3;
type PageView = "home" | "apply" | "success";

const PAGE_TITLE = "发票开具";
const API_INVOICE_DESCRIPTION: InvoiceLineDescription = "RAYTONE_API";

const STATUS_VARIANT: Record<
  InvoiceApplicationStatus,
  "default" | "success" | "warning" | "destructive" | "info" | "outline"
> = {
  PENDING_REVIEW: "warning",
  APPROVED_ISSUING: "info",
  ISSUED: "success",
  REJECTED: "destructive",
  CANCELLED: "outline",
  FAILED: "destructive",
  VOIDED: "outline",
  RED_OFFSET: "outline",
};

const STATUS_LABEL: Record<InvoiceApplicationStatus, string> = {
  PENDING_REVIEW: "待审核",
  APPROVED_ISSUING: "已通过待开票",
  ISSUED: "已开票",
  REJECTED: "已驳回",
  CANCELLED: "已撤回",
  FAILED: "开票失败",
  VOIDED: "已作废",
  RED_OFFSET: "已红冲",
};

function currentYearValue() {
  return new Date().getFullYear();
}

function formatDateTime(value: string | null) {
  if (!value) return "-";
  return new Date(value).toLocaleString();
}

function formatPeriodLabel(period: string) {
  const [year, month] = period.split("-");
  return `${year}年${Number(month)}月`;
}

function applicationProfileLabel(profile: InvoiceApplication["profileSnapshot"]) {
  if (profile.invoiceType === "VAT_SPECIAL") return "增值税专用发票";
  if (profile.invoiceType === "VAT_NORMAL") return "增值税普通发票";
  return "商业发票";
}

function applicationMatchesDescription(
  application: InvoiceApplication,
  description: InvoiceLineDescription,
) {
  return application.items.some((item) => item.description === description);
}

function emptyProfileForm(defaultEmail?: string | null): CreateOrUpdateProfileBody {
  return {
    kind: "ENTERPRISE",
    invoiceType: "VAT_NORMAL",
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
    isDefault: true,
  };
}

function profileToForm(profile: InvoiceProfile | null, defaultEmail?: string | null): CreateOrUpdateProfileBody {
  if (!profile) return emptyProfileForm(defaultEmail);
  return {
    kind: profile.kind,
    invoiceType: profile.invoiceType,
    title: profile.title,
    taxNo: profile.taxNo ?? "",
    bankName: profile.bankName ?? "",
    bankAccount: profile.bankAccount ?? "",
    registeredAddress: profile.registeredAddress ?? "",
    registeredPhone: profile.registeredPhone ?? "",
    recipientName: profile.recipientName ?? "",
    recipientEmail: profile.recipientEmail ?? defaultEmail ?? "",
    recipientPhone: profile.recipientPhone ?? "",
    recipientAddress: profile.recipientAddress ?? "",
    isDefault: profile.isDefault,
  };
}

function normalizeProfileForm(form: CreateOrUpdateProfileBody): CreateOrUpdateProfileBody {
  const trimNullable = (value: string | null | undefined) => {
    const text = String(value ?? "").trim();
    return text ? text : null;
  };
  const normalized = {
    ...form,
    title: form.title.trim(),
    taxNo: trimNullable(form.taxNo),
    bankName: trimNullable(form.bankName),
    bankAccount: trimNullable(form.bankAccount),
    registeredAddress: trimNullable(form.registeredAddress),
    registeredPhone: trimNullable(form.registeredPhone),
    recipientName: trimNullable(form.recipientName),
    recipientEmail: trimNullable(form.recipientEmail),
    recipientPhone: trimNullable(form.recipientPhone),
    recipientAddress: trimNullable(form.recipientAddress),
    isDefault: form.isDefault,
  };
  if (normalized.kind === "PERSONAL") {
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

function invoiceProfileSummary(form: CreateOrUpdateProfileBody) {
  if (form.invoiceType === "VAT_SPECIAL") return "增值税专用发票";
  if (form.invoiceType === "VAT_NORMAL") return "增值税普通发票";
  return "商业发票";
}

export default function DomesticInvoicesPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useState<PageView>("home");
  const [step, setStep] = useState<ApplyStep>(1);
  const [profiles, setProfiles] = useState<InvoiceProfile[]>([]);
  const [periods, setPeriods] = useState<InvoiceablePeriod[]>([]);
  const [applications, setApplications] = useState<InvoiceApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailAppId, setDetailAppId] = useState<string | null>(null);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [profilesInitialMode, setProfilesInitialMode] = useState<"list" | "create">("list");
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [selectedPeriod, setSelectedPeriod] = useState("");
  const [profileForm, setProfileForm] = useState<CreateOrUpdateProfileBody>(() => emptyProfileForm(user?.email));
  const [submitting, setSubmitting] = useState(false);

  const invoiceablePeriods = useMemo(
    () => periods.filter((period) => period.status === "invoiceable" && period.invoiceableCents > 0),
    [periods],
  );
  const selectedInvoiceablePeriod = invoiceablePeriods.find((period) => period.period === selectedPeriod) ?? null;

  useEffect(() => {
    let active = true;
    setLoading(true);

    Promise.all([
      invoicesApi.listProfiles(),
      invoicesApi.listInvoiceablePeriods({
        year: currentYearValue(),
        description: API_INVOICE_DESCRIPTION,
      }),
      invoicesApi.listAllApplications({ description: API_INVOICE_DESCRIPTION }),
    ])
      .then(([profileRows, periodRows, applicationRows]) => {
        if (!active) return;
        setProfiles(profileRows);
        setPeriods(periodRows);
        setApplications(
          applicationRows.filter((application) =>
            applicationMatchesDescription(application, API_INVOICE_DESCRIPTION),
          ),
        );
      })
      .catch((err) => {
        if (!active) return;
        setApplications([]);
        toast.error(err instanceof Error ? err.message : "发票数据加载失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (searchParams.get("profile") !== "create") return;
    setProfilesInitialMode("create");
    setProfilesOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("profile");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  async function refreshInvoiceData() {
    const [profileRows, periodRows, applicationRows] = await Promise.all([
      invoicesApi.listProfiles(),
      invoicesApi.listInvoiceablePeriods({
        year: currentYearValue(),
        description: API_INVOICE_DESCRIPTION,
      }),
      invoicesApi.listAllApplications({ description: API_INVOICE_DESCRIPTION }),
    ]);
    setProfiles(profileRows);
    setPeriods(periodRows);
    setApplications(
      applicationRows.filter((application) =>
        applicationMatchesDescription(application, API_INVOICE_DESCRIPTION),
      ),
    );
  }

  function openProfileDialog(mode: "list" | "create" = "list") {
    setProfilesInitialMode(mode);
    setProfilesOpen(true);
  }

  function beginApplyFlow() {
    setStep(1);
    setView("apply");
    setLoading(true);

    void Promise.all([
      invoicesApi.listProfiles(),
      invoicesApi.listInvoiceablePeriods({
        year: currentYearValue(),
        description: API_INVOICE_DESCRIPTION,
      }),
    ])
      .then(([profileRows, periodRows]) => {
        const freshInvoiceablePeriods = periodRows.filter(
          (period) => period.status === "invoiceable" && period.invoiceableCents > 0,
        );
        const defaultProfile = profileRows.find((profile) => profile.isDefault) ?? profileRows[0] ?? null;

        setProfiles(profileRows);
        setPeriods(periodRows);
        setSelectedPeriod(freshInvoiceablePeriods[0]?.period ?? "");
        setSelectedProfileId(defaultProfile?.id ?? "");
        setProfileForm(profileToForm(defaultProfile, user?.email));
      })
      .catch((err) => {
        setPeriods([]);
        setSelectedPeriod("");
        toast.error(err instanceof Error ? err.message : "可开票账单加载失败");
      })
      .finally(() => setLoading(false));
  }

  function cancelApplyFlow() {
    setView("home");
    setStep(1);
    setSubmitting(false);
  }

  function selectInvoiceProfile(profileId: string) {
    const profile = profiles.find((item) => item.id === profileId);
    if (!profile) return;
    setSelectedProfileId(profile.id);
    setProfileForm(profileToForm(profile, user?.email));
  }

  function validateInvoiceProfile() {
    if (!profileForm.title.trim()) {
      toast.error("请填写发票抬头");
      return false;
    }
    if (profileForm.kind === "ENTERPRISE" && !String(profileForm.taxNo ?? "").trim()) {
      toast.error("请填写纳税人识别号");
      return false;
    }
    if (!String(profileForm.recipientEmail ?? "").trim()) {
      toast.error("请填写发票接收邮箱");
      return false;
    }
    return true;
  }

  async function submitPeriodInvoice() {
    if (!selectedInvoiceablePeriod) {
      toast.error("请选择可开票订单/账单");
      return;
    }
    if (!validateInvoiceProfile()) return;

    setSubmitting(true);
    try {
      const payload = normalizeProfileForm(profileForm);
      const savedProfile = selectedProfileId
        ? await invoicesApi.updateProfile(selectedProfileId, payload)
        : await invoicesApi.createProfile(payload);

      await invoicesApi.submitPeriodApplication({
        profileId: savedProfile.id,
        period: selectedInvoiceablePeriod.period,
        idempotencyKey: randomIdempotencyKey(),
        description: API_INVOICE_DESCRIPTION,
      });
      toast.success("开票申请已提交");
      setView("success");
      await refreshInvoiceData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function downloadApplication(application: InvoiceApplication) {
    try {
      await invoicesApi.downloadPdf(application.id, undefined, `${application.applicationNo}.pdf`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发票文件获取失败");
    }
  }

  return (
    <ConsolePage
      title={view === "apply" || view === "success" ? "开具发票" : PAGE_TITLE}
      actions={
        view === "home" ? (
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => openProfileDialog()}>
              <Pencil className="h-3.5 w-3.5" />
              管理发票信息
            </Button>
            <Button type="button" onClick={beginApplyFlow}>
              <Plus className="h-3.5 w-3.5" />
              开具发票
            </Button>
          </div>
        ) : (
          <Button type="button" variant="outline" onClick={cancelApplyFlow}>
            <ArrowLeft className="h-3.5 w-3.5" />
            返回
          </Button>
        )
      }
    >
      {view === "home" ? (
        <SectionPanel title="开票记录">
          <ApplicationsTable
            applications={applications}
            loading={loading}
            onDetail={(application) => setDetailAppId(application.id)}
            onDownload={downloadApplication}
          />
        </SectionPanel>
      ) : null}

      {view === "apply" ? (
        <ApplyFlow
          step={step}
          loading={loading}
          periods={invoiceablePeriods}
          selectedPeriod={selectedPeriod}
          selectedInvoiceablePeriod={selectedInvoiceablePeriod}
          profiles={profiles}
          selectedProfileId={selectedProfileId}
          form={profileForm}
          submitting={submitting}
          onSelectPeriod={setSelectedPeriod}
          onSelectProfile={selectInvoiceProfile}
          onManageProfiles={() => openProfileDialog("list")}
          onCreateProfile={() => openProfileDialog("create")}
          onNextFromPeriods={() => {
            if (!selectedInvoiceablePeriod) {
              toast.error("请选择可开票订单/账单");
              return;
            }
            setStep(2);
          }}
          onNextFromProfile={() => {
            if (validateInvoiceProfile()) setStep(3);
          }}
          onPrev={() => setStep((current) => (current === 3 ? 2 : 1))}
          onSubmit={submitPeriodInvoice}
          onCancel={cancelApplyFlow}
        />
      ) : null}

      {view === "success" ? <SuccessView onBack={cancelApplyFlow} /> : null}

      <InvoiceApplicationDetailDialog
        open={!!detailAppId}
        applicationId={detailAppId}
        onOpenChange={(open) => {
          if (!open) setDetailAppId(null);
        }}
      />

      <InvoiceProfilesDialog
        open={profilesOpen}
        initialMode={profilesInitialMode}
        onOpenChange={setProfilesOpen}
        onChanged={() => {
          void refreshInvoiceData().catch((err) => {
            toast.error(err instanceof Error ? err.message : "发票数据加载失败");
          });
        }}
        onSaved={(profile) => {
          setSelectedProfileId(profile.id);
          setProfileForm(profileToForm(profile, user?.email));
        }}
      />
    </ConsolePage>
  );
}

function ApplyFlow({
  step,
  loading,
  periods,
  selectedPeriod,
  selectedInvoiceablePeriod,
  profiles,
  selectedProfileId,
  form,
  submitting,
  onSelectPeriod,
  onSelectProfile,
  onManageProfiles,
  onCreateProfile,
  onNextFromPeriods,
  onNextFromProfile,
  onPrev,
  onSubmit,
  onCancel,
}: {
  step: ApplyStep;
  loading: boolean;
  periods: InvoiceablePeriod[];
  selectedPeriod: string;
  selectedInvoiceablePeriod: InvoiceablePeriod | null;
  profiles: InvoiceProfile[];
  selectedProfileId: string;
  form: CreateOrUpdateProfileBody;
  submitting: boolean;
  onSelectPeriod: (period: string) => void;
  onSelectProfile: (profileId: string) => void;
  onManageProfiles: () => void;
  onCreateProfile: () => void;
  onNextFromPeriods: () => void;
  onNextFromProfile: () => void;
  onPrev: () => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-lg border border-[#C9D7FF] bg-[#F1F4FF] px-4 py-3 text-sm leading-6 text-[#0E2A47]">
        <Info className="mt-1 h-4 w-4 shrink-0 text-[#1E5BFF]" />
        <span>
          发票目前仅支持按 <strong className="text-[#FF6A00]">实际消耗金额</strong> 开具，充值未消费的金额不可申请发票。提交申请后预计在{" "}
          <strong className="text-[#FF6A00]">3个工作日</strong> 内发送至您的邮箱。
        </span>
      </div>

      <Stepper step={step} />

      {step === 1 ? (
        <SectionPanel title="选择可开票订单/账单">
          <InvoiceablePeriodTable
            loading={loading}
            periods={periods}
            selectedPeriod={selectedPeriod}
            onSelectPeriod={onSelectPeriod}
          />
          <FlowFooter
            primaryLabel="下一步"
            primaryDisabled={!selectedPeriod}
            onPrimary={onNextFromPeriods}
            onCancel={onCancel}
            summary={`已选${selectedPeriod ? 1 : 0}个订单 / 账单，累计开票金额 ${formatCurrencyCents(selectedInvoiceablePeriod?.invoiceableCents ?? 0, selectedInvoiceablePeriod?.currency)}`}
          />
        </SectionPanel>
      ) : null}

      {step === 2 ? (
        <SectionPanel title="确认发票信息">
          <InvoiceProfileSelector
            profiles={profiles}
            selectedProfileId={selectedProfileId}
            form={form}
            onSelect={onSelectProfile}
            onManage={onManageProfiles}
            onCreate={onCreateProfile}
          />
          <FlowFooter
            primaryLabel="下一步"
            primaryDisabled={!selectedProfileId}
            onPrimary={onNextFromProfile}
            onCancel={onPrev}
            cancelLabel="上一步"
          />
        </SectionPanel>
      ) : null}

      {step === 3 ? (
        <SectionPanel title="提交申请">
          <ReviewSummary
            items={[
              {
                label: "账期",
                value: selectedInvoiceablePeriod ? formatPeriodLabel(selectedInvoiceablePeriod.period) : "-",
              },
              {
                label: "开票金额",
                value: formatCurrencyCents(selectedInvoiceablePeriod?.invoiceableCents ?? 0, selectedInvoiceablePeriod?.currency),
              },
              { label: "抬头类型", value: form.kind === "ENTERPRISE" ? "企业" : "个人" },
              ...(form.kind === "ENTERPRISE" ? [{ label: "发票类型", value: invoiceProfileSummary(form) }] : []),
              { label: "发票抬头", value: form.title || "-" },
              ...(form.kind === "ENTERPRISE" ? [{ label: "纳税人识别号", value: form.taxNo || "-" }] : []),
              { label: "发票接收邮箱", value: form.recipientEmail || "-" },
            ]}
          />
          <FlowFooter
            primaryLabel={submitting ? "提交中..." : "提交申请"}
            primaryDisabled={submitting}
            onPrimary={onSubmit}
            onCancel={onPrev}
            cancelLabel="上一步"
          />
        </SectionPanel>
      ) : null}
    </div>
  );
}

function invoiceProfileTypeLabel(profile: Pick<InvoiceProfile, "kind" | "invoiceType">) {
  if (profile.kind === "PERSONAL") return "个人";
  return profile.invoiceType === "VAT_SPECIAL" ? "企业 · 增值税专用发票" : "企业 · 增值税普通发票";
}

type ReadonlyInvoiceFieldProps = {
  label: string;
  value: string;
};

function ReadonlyInvoiceField({ label, value }: ReadonlyInvoiceFieldProps) {
  const hasValue = value.length > 0;

  return (
    <div className="grid min-h-12 grid-cols-[112px_minmax(0,1fr)] items-center gap-4 border-b border-dashed border-[#E7E1D7] py-3 last:border-b-0 sm:grid-cols-[160px_minmax(0,1fr)]">
      <dt className="text-sm font-medium text-[#6B7280]">{label}</dt>
      <dd
        className={`min-h-5 break-words text-sm ${
          hasValue ? "font-semibold text-[#0E2A47]" : "font-medium text-[#8B94A3]/60"
        }`}
      >
        {hasValue ? value : "未填写"}
      </dd>
    </div>
  );
}

function InvoiceProfileDetails({ form }: { form: CreateOrUpdateProfileBody }) {
  const valueOrEmpty = (value: string | null | undefined) => String(value ?? "").trim();
  const isEnterprise = form.kind === "ENTERPRISE";
  const fields: ReadonlyInvoiceFieldProps[] = [
    { label: "抬头类型", value: isEnterprise ? "企业" : "个人" },
    ...(isEnterprise ? [{ label: "发票类型", value: invoiceProfileSummary(form) }] : []),
    { label: "发票抬头", value: valueOrEmpty(form.title) },
    ...(isEnterprise
      ? [
          { label: "纳税人识别号", value: valueOrEmpty(form.taxNo) },
          { label: "开户行", value: valueOrEmpty(form.bankName) },
          { label: "银行账号", value: valueOrEmpty(form.bankAccount) },
          { label: "注册地址", value: valueOrEmpty(form.registeredAddress) },
          { label: "注册电话", value: valueOrEmpty(form.registeredPhone) },
        ]
      : []),
    { label: "发票接收邮箱", value: valueOrEmpty(form.recipientEmail) },
  ];

  return (
    <dl>
      {fields.map((field) => <ReadonlyInvoiceField key={field.label} {...field} />)}
    </dl>
  );
}

function InvoiceProfileSelector({
  profiles,
  selectedProfileId,
  form,
  onSelect,
  onManage,
  onCreate,
}: {
  profiles: InvoiceProfile[];
  selectedProfileId: string;
  form: CreateOrUpdateProfileBody;
  onSelect: (profileId: string) => void;
  onManage: () => void;
  onCreate: () => void;
}) {
  const orderedProfiles = [...profiles].sort((left, right) => Number(right.isDefault) - Number(left.isDefault));
  const selectedProfile = profiles.find((profile) => profile.id === selectedProfileId) ?? null;

  if (profiles.length === 0) {
    return (
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-[#C9D7FF] bg-[#F8FAFF] px-4 py-3">
        <div>
          <div className="text-sm font-semibold text-[#0E2A47]">暂无已保存的发票信息</div>
          <div className="mt-1 text-xs text-[#8B94A3]">请先新增并保存发票信息，再继续开票。</div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onCreate}>
          <Plus data-icon="inline-start" />
          新增发票信息
        </Button>
      </div>
    );
  }

  return (
    <div className="mb-5 space-y-5">
      <div className="space-y-3 rounded-lg border border-[#C9D7FF] bg-[#F8FAFF] px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="domestic-invoice-profile" className="text-xs font-semibold text-[#6B7280]">
            选择发票信息
          </label>
          <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={onManage}>
            管理发票信息
          </Button>
        </div>

        <Select
          id="domestic-invoice-profile"
          value={selectedProfileId}
          onChange={(event) => onSelect(event.target.value)}
          className="h-10 w-full bg-white"
        >
          {orderedProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.title}（{invoiceProfileTypeLabel(profile)}{profile.isDefault ? " · 默认" : ""}）
            </option>
          ))}
        </Select>

        {selectedProfile ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B7280]">
            <Badge variant="info">{invoiceProfileTypeLabel(selectedProfile)}</Badge>
            {selectedProfile.isDefault ? <Badge variant="success">默认</Badge> : null}
            {selectedProfile.taxNo ? <span>纳税人识别号：{selectedProfile.taxNo}</span> : null}
            {selectedProfile.recipientEmail ? <span>接收邮箱：{selectedProfile.recipientEmail}</span> : null}
          </div>
        ) : null}
      </div>

      {selectedProfile ? (
        <div className="space-y-4" aria-live="polite">
          <div className="flex items-start gap-2 rounded-lg bg-[#F1F4FF] px-3 py-2.5 text-xs leading-5 text-[#526071]" role="note">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#1E5BFF]" />
            <span>以下信息仅供本次开票确认，暂不支持在此页面修改。如需调整，请点击上方“管理发票信息”。</span>
          </div>
          <InvoiceProfileDetails form={form} />
        </div>
      ) : null}
    </div>
  );
}

function Stepper({ step }: { step: ApplyStep }) {
  const items: Array<{ index: ApplyStep; label: string }> = [
    { index: 1, label: "选择账单" },
    { index: 2, label: "确认发票信息" },
    { index: 3, label: "提交申请" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-[#E7E1D7] py-4 text-sm">
      {items.map((item, index) => {
        const active = step === item.index;
        const done = step > item.index;
        return (
          <div key={item.index} className="flex items-center gap-3">
            <div className={`flex items-center gap-2 ${active || done ? "text-[#1E5BFF]" : "text-[#8B94A3]"}`}>
              <span
                className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-semibold ${
                  active || done ? "border-[#1E5BFF] bg-[#EAF1FF]" : "border-[#E0E3E8] bg-[#F1F3F5]"
                }`}
              >
                {item.index}
              </span>
              <span className="font-medium">{item.label}</span>
            </div>
            {index < items.length - 1 ? <span className="text-[#8B94A3]">›</span> : null}
          </div>
        );
      })}
    </div>
  );
}

function InvoiceablePeriodTable({
  loading,
  periods,
  selectedPeriod,
  onSelectPeriod,
}: {
  loading: boolean;
  periods: InvoiceablePeriod[];
  selectedPeriod: string;
  onSelectPeriod: (period: string) => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-[#E7E1D7]">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10" />
            <TableHead>订单/账单</TableHead>
            <TableHead>产品类型</TableHead>
            <TableHead className="text-right">实际消耗金额</TableHead>
            <TableHead className="text-right">可开票金额</TableHead>
            <TableHead>消费记录</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableRow>
              <TableCell colSpan={6} className="h-32 text-center text-sm text-muted-foreground">
                Loading...
              </TableCell>
            </TableRow>
          ) : periods.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="h-48 text-center text-sm text-muted-foreground">
                暂无可开票订单/账单
              </TableCell>
            </TableRow>
          ) : (
            periods.map((period) => (
              <TableRow key={period.period} onClick={() => onSelectPeriod(period.period)}>
                <TableCell>
                  <input
                    type="radio"
                    className="h-4 w-4"
                    checked={selectedPeriod === period.period}
                    onChange={() => onSelectPeriod(period.period)}
                    aria-label={`选择 ${formatPeriodLabel(period.period)}`}
                  />
                </TableCell>
                <TableCell className="font-medium text-[#0E2A47]">{formatPeriodLabel(period.period)}</TableCell>
                <TableCell>{period.productName ?? "API 按量用量"}</TableCell>
                <TableCell className="text-right">{formatCurrencyCents(period.consumedPrincipalCents, period.currency)}</TableCell>
                <TableCell className="text-right font-medium">{formatCurrencyCents(period.invoiceableCents, period.currency)}</TableCell>
                <TableCell>{period.recordCount} 条</TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function FlowFooter({
  primaryLabel,
  primaryDisabled,
  cancelLabel = "取消",
  summary,
  onPrimary,
  onCancel,
}: {
  primaryLabel: string;
  primaryDisabled?: boolean;
  cancelLabel?: string;
  summary?: string;
  onPrimary: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[#E7E1D7] pt-4">
      <Button type="button" onClick={onPrimary} disabled={primaryDisabled}>
        {primaryLabel}
      </Button>
      <Button type="button" variant="outline" onClick={onCancel}>
        {cancelLabel}
      </Button>
      {summary ? <span className="text-sm text-[#8B94A3]">{summary}</span> : null}
    </div>
  );
}

function ReviewSummary({ items }: { items: Array<{ label: string; value: string }> }) {
  return (
    <dl className="grid gap-x-8 gap-y-3 rounded-lg border border-[#E7E1D7] bg-white/70 px-4 py-4 md:grid-cols-2">
      {items.map((item) => (
        <div key={item.label} className="grid grid-cols-[112px_1fr] items-start gap-3 text-sm">
          <dt className="font-semibold text-[#8B94A3]">{item.label}</dt>
          <dd className="min-w-0 wrap-break-word font-medium text-[#0E2A47]">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SuccessView({ onBack }: { onBack: () => void }) {
  return (
    <SectionPanel className="py-16 text-center">
      <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-600" />
      <h2 className="mt-4 text-lg font-semibold text-[#0E2A47]">开票申请已提交</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[#6B7280]">
        系统已保存本次发票信息，并提交开票申请。预计 3 个工作日内审核并发送至邮箱。
      </p>
      <Button type="button" className="mt-5" onClick={onBack}>
        返回开票记录
      </Button>
    </SectionPanel>
  );
}

function ApplicationsTable({
  applications,
  loading,
  onDetail,
  onDownload,
}: {
  applications: InvoiceApplication[];
  loading: boolean;
  onDetail: (application: InvoiceApplication) => void;
  onDownload: (application: InvoiceApplication) => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-[#E7E1D7]">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>申请单号</TableHead>
            <TableHead>申请时间</TableHead>
            <TableHead>抬头</TableHead>
            <TableHead>发票类型</TableHead>
            <TableHead className="text-right">金额</TableHead>
            <TableHead>状态</TableHead>
            <TableHead className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableRow>
              <TableCell colSpan={7} className="h-32 text-center text-sm text-muted-foreground">
                Loading...
              </TableCell>
            </TableRow>
          ) : applications.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="h-32 text-center text-sm text-muted-foreground">
                暂无开票记录
              </TableCell>
            </TableRow>
          ) : (
            applications.map((application) => (
              <TableRow key={application.id}>
                <TableCell className="font-mono text-xs text-[#0E2A47]">{application.applicationNo}</TableCell>
                <TableCell>{formatDateTime(application.createdAt)}</TableCell>
                <TableCell>{application.profileSnapshot.title ?? "-"}</TableCell>
                <TableCell>{applicationProfileLabel(application.profileSnapshot)}</TableCell>
                <TableCell className="text-right font-medium">
                  {formatCurrencyCents(application.totalCents, application.currency)}
                </TableCell>
                <TableCell>
                  <Badge variant={STATUS_VARIANT[application.status]}>
                    {STATUS_LABEL[application.status]}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-1">
                    {application.status === "ISSUED" && isInvoicePdfDownloadable(application) ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => onDownload(application)}>
                        <Download className="h-3.5 w-3.5" />
                        下载
                      </Button>
                    ) : null}
                    <Button type="button" variant="ghost" size="sm" onClick={() => onDetail(application)}>
                      详情
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

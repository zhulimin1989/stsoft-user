import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  ArrowRightLeft,
  RefreshCw,
  Search,
  Trash2,
  ToggleLeft,
  ToggleRight,
  UserPlus,
  Users,
} from "lucide-react";
import {
  maskMainlandPhonesInText,
  type InviteMemberResult,
  type MemberRole,
  type MemberStatus,
  type WorkspaceMember,
} from "@ruidong/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { SendCodeButton } from "@/features/account/components/send-code-button";
import {
  isDomesticDeployment,
  isPhoneMemberInviteEnabled,
} from "@/features/auth/auth-config";
import { useTenantContext } from "@/features/tenant/tenant-context";
import { useAuth } from "@/hooks/use-auth";
import { api } from "@/lib/api-client";
import { sendSecuritySms } from "@/lib/auth";
import { maskPhone } from "@/lib/utils";
import { toast } from "sonner";

type InviteChannel = "phone" | "email";

type MemberWithContact = Omit<WorkspaceMember, "email" | "phone"> & {
  email: string;
  phone: string;
};

type MemberPayload = Partial<Omit<WorkspaceMember, "email" | "phone">> & {
  email?: string | null;
  phone?: string | null;
};

const EMPTY_INVITE_FORM = {
  email: "",
  phone: "",
  displayName: "",
  role: "member" as MemberRole,
};

const PHONE_PATTERN = /^1[3-9]\d{9}$/;

export default function MembersPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { currentTenant, refreshTenants } = useTenantContext();
  const isDomestic = isDomesticDeployment();
  const phoneInvitesEnabled = isPhoneMemberInviteEnabled();
  const [members, setMembers] = useState<MemberWithContact[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [memberSearch, setMemberSearch] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteChannel, setInviteChannel] = useState<InviteChannel>(
    phoneInvitesEnabled ? "phone" : "email",
  );
  const [inviteForm, setInviteForm] = useState(EMPTY_INVITE_FORM);
  const [inviting, setInviting] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [transferTarget, setTransferTarget] = useState<MemberWithContact | null>(null);
  const [transferCode, setTransferCode] = useState("");
  const [transferError, setTransferError] = useState("");
  const [transferring, setTransferring] = useState(false);
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";

  const canManageCurrent = currentTenant?.role === "owner";
  const canTransferEnterpriseOwnership =
    currentTenant?.type === "enterprise"
    && canManageCurrent
    && Boolean(
      currentTenant.enterpriseRootTenantId
      && currentTenant.id === currentTenant.enterpriseRootTenantId,
    );

  useEffect(() => {
    setMembers([]);
    setMembersError(null);
    void fetchMembers();
  }, [currentTenant?.id]);

  async function fetchMembers() {
    setMembersLoading(true);
    setMembersError(null);
    try {
      const data = await api.get<MemberPayload[]>("/members");
      setMembers(Array.isArray(data) ? data.map((member) => normalizeMember(member, t)) : []);
    } catch (err) {
      const message = err instanceof Error ? err.message : t("members.toast.loadFailed");
      setMembersError(message);
      toast.error(t("members.toast.loadFailed"));
    } finally {
      setMembersLoading(false);
    }
  }

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (member) =>
        member.nickname.toLowerCase().includes(q) ||
        member.email.toLowerCase().includes(q) ||
        member.phone.toLowerCase().includes(q),
    );
  }, [members, memberSearch]);

  async function handleInvite() {
    const email = inviteForm.email.trim();
    const phone = inviteForm.phone.trim();

    if (inviteChannel === "phone") {
      if (!phone) {
        toast.error(t("members.toast.phoneRequired"));
        return;
      }
      if (!PHONE_PATTERN.test(phone)) {
        toast.error(t("members.toast.phoneInvalid"));
        return;
      }
    } else if (!email) {
      toast.error(t("members.toast.emailRequired"));
      return;
    }

    setInviting(true);
    try {
      const res = await api.post<InviteMemberResult>("/members/invite", {
        ...(inviteChannel === "phone" ? { phone } : { email }),
        role: inviteForm.role,
        displayName: inviteForm.displayName || undefined,
      });
      const normalized = normalizeMember(res.member, t);
      setMembers((prev) => [
        ...prev.filter((item) => !isSameMember(item, normalized)),
        normalized,
      ]);
      toast.success(
        res.accepted
          ? t("members.toast.inviteSuccess")
          : res.requiresRegistration
            ? t(
              inviteChannel === "phone"
                ? "members.toast.invitePendingPhone"
                : "members.toast.invitePending",
            )
            : t("members.toast.invitePendingExisting"),
        { duration: 7000 },
      );
      setInviteOpen(false);
      setInviteForm(EMPTY_INVITE_FORM);
      setInviteChannel(phoneInvitesEnabled ? "phone" : "email");
    } catch {
      toast.error(
        t(isDomestic ? "members.toast.inviteFailedDomestic" : "members.toast.inviteFailed"),
      );
    } finally {
      setInviting(false);
    }
  }

  async function handleToggleStatus(member: MemberWithContact) {
    const newStatus: MemberStatus =
      member.status === "active" ? ("inactive" as MemberStatus) : ("active" as MemberStatus);
    setTogglingId(member.id);
    try {
      const updated = await api.patch<MemberPayload>(
        `/members/${member.id}`,
        { status: newStatus },
      );
      const normalized = normalizeMember(updated, t);
      setMembers((prev) =>
        prev.map((item) => (item.id === normalized.id ? normalized : item)),
      );
      toast.success(newStatus === "active" ? t("members.toast.enabled") : t("members.toast.disabled"));
    } catch {
      toast.error(t("members.toast.actionFailed"));
    } finally {
      setTogglingId(null);
    }
  }

  async function handleRemove(member: MemberWithContact) {
    if (!confirm(t("members.confirmRemove", { name: getMemberName(member, t) }))) {
      return;
    }

    setRemovingId(member.id);
    try {
      await api.delete(`/members/${member.id}`);
      setMembers((prev) => prev.filter((item) => item.id !== member.id));
      toast.success(t("members.toast.removed"));
    } catch {
      toast.error(t("members.toast.removeFailed"));
    } finally {
      setRemovingId(null);
    }
  }

  function openTransferDialog(member: MemberWithContact) {
    if (
      !canTransferEnterpriseOwnership ||
      member.role !== "member" ||
      member.status !== "active"
    ) {
      return;
    }
    setTransferCode("");
    setTransferError("");
    setTransferTarget(member);
  }

  function closeTransferDialog() {
    if (transferring) return;
    setTransferTarget(null);
    setTransferCode("");
    setTransferError("");
  }

  function openInviteDialog() {
    setInviteForm(EMPTY_INVITE_FORM);
    setInviteChannel(phoneInvitesEnabled ? "phone" : "email");
    setInviteOpen(true);
  }

  async function handleTransferOwnership() {
    if (!transferTarget || transferring) return;
    const code = transferCode.trim();
    if (code.length !== 6) {
      setTransferError(t("members.transfer.codeRequired"));
      return;
    }

    setTransferError("");
    setTransferring(true);
    try {
      await api.post(`/members/${transferTarget.id}/transfer-owner`, { code });
    } catch (err) {
      const message = err instanceof Error ? err.message : t("members.toast.transferFailed");
      setTransferError(message);
      toast.error(message);
      setTransferring(false);
      return;
    }

    setTransferring(false);
    setTransferTarget(null);
    setTransferCode("");
    toast.success(t("members.toast.transferSuccess"));
    await refreshTenants();
    await fetchMembers();
  }

  return (
    <ConsolePage
      title={t("members.title")}
      description={t("members.description")}
    >
      <SectionPanel
        title={t("members.sectionTitle")}
        description={currentTenant ? t("members.currentWorkspace", { name: currentTenant.name }) : undefined}
      >
        {membersError ? (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{t("members.loadFailedTitle")}</p>
              <p className="mt-1 text-destructive/80">{membersError}</p>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1 max-w-sm">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder={t(
                isDomestic
                  ? "members.searchPlaceholderDomestic"
                  : "members.searchPlaceholder",
              )}
              value={memberSearch}
              onChange={(event) => setMemberSearch(event.target.value)}
              className="pl-9"
            />
          </div>
          <Button variant="outline" size="sm" onClick={fetchMembers}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            {t("members.refresh")}
          </Button>
          <Button size="sm" onClick={openInviteDialog} disabled={!canManageCurrent}>
            <UserPlus className="mr-1.5 h-3.5 w-3.5" />
            {t("members.invite")}
          </Button>
        </div>

        {membersLoading ? (
          <div className="flex h-64 items-center justify-center">
            <p className="text-muted-foreground">{t("members.loading")}</p>
          </div>
        ) : filteredMembers.length > 0 ? (
          <div className="mt-4 overflow-x-auto rounded-lg border border-[#E7E1D7]">
            <Table className="min-w-[760px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("members.columns.nickname")}</TableHead>
                  <TableHead>
                    {t(isDomestic ? "members.columns.contact" : "members.columns.email")}
                  </TableHead>
                  <TableHead>{t("members.columns.role")}</TableHead>
                  <TableHead>{t("members.columns.status")}</TableHead>
                  <TableHead>{t("members.columns.joinedAt")}</TableHead>
                  <TableHead className="text-right">{t("members.columns.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredMembers.map((member) => (
                  <TableRow key={member.id}>
                    <TableCell className="font-medium">
                      {getMemberName(member, t)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      <MemberContact member={member} domestic={isDomestic} t={t} />
                    </TableCell>
                    <TableCell>
                      <Badge variant={member.role === "owner" ? "info" : "default"}>
                        {member.role === "owner" ? t("members.roles.owner") : t("members.roles.member")}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          member.status === "active"
                            ? "success"
                            : member.status === "pending"
                              ? "info"
                              : "destructive"
                        }
                      >
                        {member.status === "active"
                          ? t("members.statuses.active")
                          : member.status === "pending"
                            ? t("members.statuses.pending")
                            : t("members.statuses.inactive")}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(member.joinedAt, locale, t)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        {canTransferEnterpriseOwnership &&
                        member.role === "member" &&
                        member.status === "active" ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={transferring}
                            onClick={() => openTransferDialog(member)}
                            title={t("members.actions.transferOwner", {
                              name: getMemberName(member, t),
                            })}
                            aria-label={t("members.actions.transferOwner", {
                              name: getMemberName(member, t),
                            })}
                          >
                            <ArrowRightLeft className="h-4 w-4 text-amber-600" />
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={
                            !canManageCurrent ||
                            member.role === "owner" ||
                            member.status === "pending" ||
                            togglingId === member.id
                          }
                          onClick={() => handleToggleStatus(member)}
                          title={member.status === "active" ? t("members.actions.disable") : t("members.actions.enable")}
                        >
                          {member.status === "active" ? (
                            <ToggleRight className="h-4 w-4 text-emerald-600" />
                          ) : (
                            <ToggleLeft className="h-4 w-4 text-muted-foreground" />
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!canManageCurrent || member.role === "owner" || removingId === member.id}
                          onClick={() => handleRemove(member)}
                          title={t("members.actions.remove")}
                        >
                          <Trash2 className="h-4 w-4 text-red-500" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : members.length === 0 ? (
          <EmptyState
            icon={<Users className="mx-auto h-12 w-12 text-primary-foreground" />}
            title={t("members.empty.title")}
            description={t("members.empty.description")}
          />
        ) : (
          <EmptyState
            icon={<Search className="mx-auto h-12 w-12 text-primary-foreground" />}
            title={t("members.empty.noMatchTitle")}
            description={t("members.empty.noMatchDescription")}
          />
        )}
      </SectionPanel>

      <Dialog
        open={inviteOpen}
        onOpenChange={(open) => {
          if (!inviting) setInviteOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("members.dialog.title")}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            {phoneInvitesEnabled ? (
              <div>
                <p className="mb-1.5 text-sm font-medium">
                  {t("members.dialog.inviteChannel")}
                </p>
                <div
                  className="inline-flex rounded-lg border border-[#0E2A47]/12 p-0.5 text-sm"
                  role="group"
                  aria-label={t("members.dialog.inviteChannel")}
                >
                  {(["phone", "email"] as const).map((channel) => (
                    <button
                      key={channel}
                      type="button"
                      aria-pressed={inviteChannel === channel}
                      onClick={() => {
                        setInviteChannel(channel);
                        setInviteForm((form) => ({
                          ...form,
                          email: channel === "email" ? form.email : "",
                          phone: channel === "phone" ? form.phone : "",
                        }));
                      }}
                      className={
                        inviteChannel === channel
                          ? "rounded-md bg-[#0E2A47] px-4 py-1.5 font-medium text-white"
                          : "rounded-md px-4 py-1.5 font-medium text-[#0E2A47]/70"
                      }
                    >
                      {t(`members.dialog.channels.${channel}`)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <label
                htmlFor="member-invite-contact"
                className="mb-1.5 block text-sm font-medium"
              >
                {t(
                  inviteChannel === "phone"
                    ? "members.dialog.phone"
                    : "members.dialog.email",
                )}{" "}
                <span className="text-red-500">*</span>
              </label>
              {inviteChannel === "phone" ? (
                <Input
                  id="member-invite-contact"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel"
                  maxLength={11}
                  placeholder={t("members.dialog.phonePlaceholder")}
                  value={inviteForm.phone}
                  onChange={(event) =>
                    setInviteForm((form) => ({
                      ...form,
                      phone: event.target.value.replace(/\D/g, "").slice(0, 11),
                    }))
                  }
                />
              ) : (
                <Input
                  id="member-invite-contact"
                  type="email"
                  autoComplete="email"
                  placeholder="member@example.com"
                  value={inviteForm.email}
                  onChange={(event) =>
                    setInviteForm((form) => ({ ...form, email: event.target.value }))
                  }
                />
              )}
              {inviteChannel === "phone" ? (
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                  {t("members.dialog.phoneHint")}
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="member-invite-display-name"
                className="mb-1.5 block text-sm font-medium"
              >
                {t("members.dialog.displayName")}
              </label>
              <Input
                id="member-invite-display-name"
                placeholder={t(
                  inviteChannel === "phone"
                    ? "members.dialog.displayNamePlaceholderPhone"
                    : "members.dialog.displayNamePlaceholder",
                )}
                value={inviteForm.displayName}
                onChange={(event) =>
                  setInviteForm((form) => ({ ...form, displayName: event.target.value }))
                }
              />
            </div>

          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setInviteOpen(false)}
              disabled={inviting}
            >
              {t("common.cancel")}
            </Button>
            <Button onClick={handleInvite} disabled={inviting}>
              {inviting ? t("members.dialog.inviting") : t("members.invite")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(transferTarget)}
        onOpenChange={(open) => {
          if (!open) closeTransferDialog();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("members.transfer.title")}</DialogTitle>
            <DialogDescription>
              {t("members.transfer.description", {
                name: transferTarget ? getMemberName(transferTarget, t) : "",
              })}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
              <p className="font-medium">{t("members.transfer.warning")}</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-amber-900/85">
                <li>{t("members.transfer.personalAccountPreserved")}</li>
                <li>{t("members.transfer.currentOwnerBecomesMember")}</li>
                <li>{t("members.transfer.workspaceAssetsPreserved")}</li>
              </ul>
            </div>

            <div>
              <p className="text-sm font-medium text-[#2A2F3A]">
                {t("members.transfer.verificationTitle")}
              </p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                {user?.phone
                  ? t("members.transfer.phoneHint", { phone: maskPhone(user.phone) })
                  : t("members.transfer.phoneHintWithoutNumber")}
              </p>
              <div className="mt-3 flex items-end gap-3">
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="transfer-owner-code"
                    className="mb-1.5 block text-sm font-medium"
                  >
                    {t("members.transfer.codeLabel")}
                  </label>
                  <Input
                    id="transfer-owner-code"
                    value={transferCode}
                    onChange={(event) =>
                      setTransferCode(event.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    placeholder={t("members.transfer.codePlaceholder")}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    disabled={transferring}
                    className="h-11"
                  />
                </div>
                <SendCodeButton
                  onSend={() => sendSecuritySms("transfer-enterprise-owner")}
                  onError={setTransferError}
                  disabled={transferring}
                />
              </div>
            </div>

            {transferError ? (
              <p className="rounded-lg border border-destructive/20 bg-destructive/5 p-2.5 text-sm text-destructive">
                {transferError}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={closeTransferDialog}
              disabled={transferring}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleTransferOwnership}
              disabled={transferCode.trim().length !== 6 || transferring}
            >
              {transferring
                ? t("members.transfer.transferring")
                : t("members.transfer.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ConsolePage>
  );
}

function EmptyState({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="mt-6 rounded-lg border border-dashed border-[#E7E1D7] p-8 text-center">
      {icon}
      <p className="mt-4 text-muted-foreground">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

function MemberContact({
  member,
  domestic,
  t,
}: {
  member: MemberWithContact;
  domestic: boolean;
  t: (key: string) => string;
}) {
  if (!domestic) {
    return member.email || t("members.noContact");
  }

  if (!member.phone) {
    return member.email || t("members.noContact");
  }

  return (
    <div className="flex flex-col">
      <span>{maskPhone(member.phone)}</span>
      {member.email ? <span className="text-xs text-muted-foreground/75">{member.email}</span> : null}
    </div>
  );
}

function normalizeMember(member: MemberPayload, t: (key: string) => string): MemberWithContact {
  const email = typeof member.email === "string" ? member.email.trim() : "";
  // Treat the API contract as masked, but defensively redact values from an old
  // server before they enter component state or client-side search.
  const rawPhone = typeof member.phone === "string" ? member.phone.trim() : "";
  const phone = rawPhone ? maskPhone(rawPhone) : "";
  const suppliedNickname = typeof member.nickname === "string"
    ? maskMainlandPhonesInText(member.nickname.trim())
    : "";
  const nickname =
    suppliedNickname && suppliedNickname !== phone
      ? suppliedNickname
      : email.split("@")[0] || (phone ? maskPhone(phone) : t("members.unnamed"));
  const role = member.role === "owner" ? "owner" : "member";
  const status =
    member.status === "pending"
      ? "pending"
      : member.status === "inactive"
        ? "inactive"
        : "active";

  return {
    id: String(member.id ?? member.userId ?? `member-${email || nickname}`),
    userId: String(member.userId ?? ""),
    email,
    phone,
    nickname,
    role: role as MemberRole,
    status: status as MemberStatus,
    joinedAt: typeof member.joinedAt === "string" ? member.joinedAt : "",
    lastActiveAt: typeof member.lastActiveAt === "string" ? member.lastActiveAt : null,
  };
}

function isSameMember(left: MemberWithContact, right: MemberWithContact): boolean {
  return (
    left.id === right.id ||
    Boolean(left.userId && right.userId && left.userId === right.userId) ||
    Boolean(left.email && right.email && left.email === right.email) ||
    Boolean(
      PHONE_PATTERN.test(left.phone)
      && PHONE_PATTERN.test(right.phone)
      && left.phone === right.phone,
    )
  );
}

function getMemberName(member: MemberWithContact, t: (key: string) => string) {
  return member.nickname || member.email || (member.phone ? maskPhone(member.phone) : t("members.unnamed"));
}

function formatDate(value: string, locale: string, t: (key: string) => string) {
  if (!value) return t("members.unknownDate");
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t("members.unknownDate");
  return date.toLocaleDateString(locale);
}

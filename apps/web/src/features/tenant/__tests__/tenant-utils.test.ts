import { describe, expect, it } from "vitest";
import type { Tenant } from "@ruidong/shared";
import {
  belongsToCurrentAccountSubject,
  isEnterpriseRootWorkspace,
  isMainAccountWorkspace,
  pickEnterpriseRootTenant,
  sortWorkspacesForSwitcher,
} from "../tenant-utils";

function tenant(overrides: Partial<Tenant>): Tenant {
  return {
    id: "t1",
    name: "ws",
    type: "personal",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as Tenant;
}

describe("isMainAccountWorkspace — 主账务工作区判定", () => {
  const personal = tenant({ id: "p1", type: "personal", role: "owner" });
  const enterpriseRoot = tenant({
    id: "e1",
    type: "enterprise",
    role: "owner",
    slug: "enterprise-ver-1",
    billingAccountId: "ba-1",
    enterpriseRootTenantId: "e1",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const enterpriseDept = tenant({
    id: "e1b",
    type: "enterprise",
    role: "owner",
    slug: "enterprise-ws-abc",
    billingAccountId: "ba-1",
    enterpriseRootTenantId: "e1",
    createdAt: "2026-02-01T00:00:00.000Z",
  });
  const enterpriseMember = tenant({
    id: "e1",
    type: "enterprise",
    role: "member",
    slug: "enterprise-ver-1",
    billingAccountId: "ba-1",
    enterpriseRootTenantId: "e1",
  });
  const team = tenant({ id: "team1", type: "team", role: "owner" });

  it("未升级：个人工作区是主工作区", () => {
    expect(isMainAccountWorkspace(personal, [personal, team])).toBe(true);
  });

  it("企业开通主区（owner）是企业账号主入口", () => {
    expect(isMainAccountWorkspace(enterpriseRoot, [personal, enterpriseRoot, enterpriseDept])).toBe(true);
  });

  it("企业部门工作区即使 owner 也不是主账务入口", () => {
    expect(isMainAccountWorkspace(enterpriseDept, [personal, enterpriseRoot, enterpriseDept])).toBe(false);
  });

  it("企业认证后：个人工作区仍是个人账号主入口", () => {
    expect(isMainAccountWorkspace(personal, [personal, enterpriseRoot])).toBe(true);
  });

  it("企业工作区普通成员不获得主工作区入口", () => {
    expect(isMainAccountWorkspace(enterpriseMember, [enterpriseMember])).toBe(false);
  });

  it("团队工作区从来不是主工作区", () => {
    expect(isMainAccountWorkspace(team, [personal, team])).toBe(false);
  });

  it("不传 tenants 列表时：enterprise-ws 部门区不为主；开通 slug 为主", () => {
    expect(isMainAccountWorkspace(personal)).toBe(true);
    expect(isMainAccountWorkspace(enterpriseRoot)).toBe(true);
    expect(isMainAccountWorkspace(enterpriseDept)).toBe(false);
  });
});

describe("pickEnterpriseRootTenant / isEnterpriseRootWorkspace", () => {
  it("优先选择 enterpriseRootTenantId，而不是最早创建的部门区", () => {
    const root = tenant({
      id: "root",
      type: "enterprise",
      slug: "custom-root",
      billingAccountId: "ba-1",
      enterpriseRootTenantId: "root",
      createdAt: "2026-03-01T00:00:00.000Z",
    });
    const dept = tenant({
      id: "dept",
      type: "enterprise",
      slug: "enterprise-ws-x",
      billingAccountId: "ba-1",
      enterpriseRootTenantId: "root",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(pickEnterpriseRootTenant([dept, root])?.id).toBe("root");
    expect(isEnterpriseRootWorkspace(root, [root, dept])).toBe(true);
    expect(isEnterpriseRootWorkspace(dept, [root, dept])).toBe(false);
  });

  it("无 root id 时用标准 slug；不再用最早创建兜底", () => {
    const earlyDept = tenant({
      id: "dept",
      type: "enterprise",
      slug: "enterprise-ws-x",
      billingAccountId: "ba-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const lateRoot = tenant({
      id: "root",
      type: "enterprise",
      slug: "enterprise-ver-1",
      billingAccountId: "ba-1",
      createdAt: "2026-03-01T00:00:00.000Z",
    });
    expect(pickEnterpriseRootTenant([earlyDept, lateRoot])?.id).toBe("root");
    expect(pickEnterpriseRootTenant([earlyDept])).toBeNull();
    expect(isEnterpriseRootWorkspace(earlyDept, [earlyDept])).toBe(false);
  });
});

describe("sortWorkspacesForSwitcher", () => {
  it("把开通主区排在部门区前面", () => {
    const root = tenant({
      id: "root",
      type: "enterprise",
      name: "上海石棠",
      enterpriseRootTenantId: "root",
      billingAccountId: "ba-1",
      createdAt: "2026-03-01T00:00:00.000Z",
    });
    const dept = tenant({
      id: "dept",
      type: "enterprise",
      name: "SSG团队",
      enterpriseRootTenantId: "root",
      billingAccountId: "ba-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(sortWorkspacesForSwitcher([dept, root], [dept, root]).map((item) => item.id)).toEqual([
      "root",
      "dept",
    ]);
  });
});

describe("belongsToCurrentAccountSubject — 当前账号主体过滤", () => {
  const personal = tenant({ id: "p1", type: "personal", role: "owner" });
  const team = tenant({ id: "team1", type: "team", role: "owner" });
  const enterpriseA = tenant({
    id: "e1",
    type: "enterprise",
    role: "owner",
    billingAccountId: "ba-1",
  });
  const enterpriseSibling = tenant({
    id: "e1b",
    type: "enterprise",
    role: "owner",
    billingAccountId: "ba-1",
  });
  const enterpriseB = tenant({
    id: "e2",
    type: "enterprise",
    role: "owner",
    billingAccountId: "ba-2",
  });
  const enterpriseLegacy = tenant({ id: "e-legacy", type: "enterprise", role: "owner" });

  it("个人主体只包含个人/团队工作区", () => {
    expect(belongsToCurrentAccountSubject(personal, personal)).toBe(true);
    expect(belongsToCurrentAccountSubject(team, personal)).toBe(true);
    expect(belongsToCurrentAccountSubject(enterpriseA, personal)).toBe(false);
  });

  it("团队工作区仍归个人主体", () => {
    expect(belongsToCurrentAccountSubject(personal, team)).toBe(true);
    expect(belongsToCurrentAccountSubject(team, team)).toBe(true);
    expect(belongsToCurrentAccountSubject(enterpriseA, team)).toBe(false);
  });

  it("企业主体包含同一计费账户下的全部企业工作区（主区+部门区）", () => {
    expect(belongsToCurrentAccountSubject(enterpriseA, enterpriseA)).toBe(true);
    expect(belongsToCurrentAccountSubject(enterpriseSibling, enterpriseA)).toBe(true);
    expect(belongsToCurrentAccountSubject(enterpriseB, enterpriseA)).toBe(false);
    expect(belongsToCurrentAccountSubject(personal, enterpriseA)).toBe(false);
    expect(belongsToCurrentAccountSubject(team, enterpriseA)).toBe(false);
  });

  it("企业主体无 billingAccountId 时退化到仅当前 id", () => {
    expect(belongsToCurrentAccountSubject(enterpriseLegacy, enterpriseLegacy)).toBe(true);
    expect(belongsToCurrentAccountSubject(enterpriseA, enterpriseLegacy)).toBe(false);
  });
});

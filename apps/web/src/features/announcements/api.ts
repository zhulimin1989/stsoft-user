import { api } from "@/lib/api-client";
import type { AnnouncementFilter, PortalAnnouncement, PortalAnnouncementList } from "./types";

export function listAnnouncements(params: { filter?: AnnouncementFilter; q?: string } = {}) {
  const search = new URLSearchParams();
  if (params.filter && params.filter !== "all") search.set("filter", params.filter);
  if (params.q?.trim()) search.set("q", params.q.trim());
  const suffix = search.toString();
  return api.get<PortalAnnouncementList>(`/announcements${suffix ? `?${suffix}` : ""}`, { skipTenantHeader: true });
}

export function getAnnouncement(id: string) {
  return api.get<PortalAnnouncement>(`/announcements/${encodeURIComponent(id)}`, { skipTenantHeader: true });
}

export function markAnnouncementRead(id: string, revision?: string) {
  return api.post<PortalAnnouncementList>(`/announcements/${encodeURIComponent(id)}/read`, { revision }, { skipTenantHeader: true });
}

export function markAllAnnouncementsRead(items: Array<{ id: string; revision: string }>) {
  return api.post<PortalAnnouncementList>("/announcements/read-all", { items: items.map(({ id, revision }) => ({ id, revision })) }, { skipTenantHeader: true });
}

export function openAnnouncement(id: string, revision: string) {
  return api.post<PortalAnnouncementList>(`/announcements/${encodeURIComponent(id)}/open`, { revision }, { skipTenantHeader: true });
}

export type AnnouncementType = "normal" | "important" | string;

export interface PortalAnnouncement {
  id: string;
  revision: string;
  expired: boolean;
  withdrawn: boolean;
  title: string;
  content: string;
  type: AnnouncementType;
  targetAudience: string;
  isImportant: boolean;
  publishedAt: string;
  updatedAt: string;
  read: boolean;
}

export interface PortalAnnouncementList {
  items: PortalAnnouncement[];
  unreadCount: number;
  banner: PortalAnnouncement | null;
}

export type AnnouncementFilter = "all" | "unread" | "important";

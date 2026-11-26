export function announcementTypeKey(type: string): string {
  if (type === "warning") return "announcements.types.warning";
  if (type === "maintenance") return "announcements.types.maintenance";
  if (type === "update") return "announcements.types.update";
  return "announcements.types.info";
}

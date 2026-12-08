import { getBellFeed } from "@/lib/notifications-feed";
import { NotificationBell } from "./notification-bell";
import type { AccessScope } from "@/lib/access/content-scope";

// Re-exported for back-compat with existing imports.
export type { UserNotification } from "@/lib/notifications-feed";

export async function NotificationBellServer({ scope = "full" }: { scope?: AccessScope } = {}) {
  const { notifications, unreadCount, homeHidden } = await getBellFeed();
  return <NotificationBell notifications={notifications} unreadCount={unreadCount} homeHidden={homeHidden} scope={scope} />;
}

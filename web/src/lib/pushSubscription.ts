import { watchReminders } from "./reminderNotifications";
import { isAppProtocol } from "../../../server/shared/appAddress";
import { writable } from "svelte/store";
import { base64UrlToBytes } from "./encoding";
import { mutateJson } from "./mutate";
import { queries } from "./queryCatalogue";
import { queryClient } from "./queryClient";
import { isRemovedHere } from "./deviceRemoval";

/** Whether this browser gets notifications. Null until it is known, and in a browser that cannot get them. */
export const pushIsOn = writable<boolean | null>(null);

/** Give the server this browser's push subscription. The request names this browser as its device. */
export async function registerPushSubscription(subscription: PushSubscription): Promise<string> {
  const json = subscription.toJSON();
  const response = await mutateJson<{ subscription_id: string }>("/api/notifications/subscriptions", {
    method: "POST",
    body: { endpoint: subscription.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } }
  });
  pushIsOn.set(true);
  watchReminders(await navigator.serviceWorker.ready);
  return response.subscription_id;
}

/** Asks for permission and subscribes. Call it from a press: an iPhone refuses to ask at another time. */
export async function turnOnPush(): Promise<NotificationPermission> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToBytes((await queryClient.ensureQueryData(queries.notificationSettings())).body.vapid_public_key)
  });
  await registerPushSubscription(subscription);
  return permission;
}

/** Remove of another browser also deletes each record without a device. Register again at each start,
 *  so that this browser's record has its device and comes back. */
export async function keepPushSubscription(): Promise<void> {
  if (isAppProtocol(location.protocol) || !("serviceWorker" in navigator) || !("PushManager" in window)) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) pushIsOn.set(false);
  else if (!isRemovedHere()) await registerPushSubscription(subscription);
}

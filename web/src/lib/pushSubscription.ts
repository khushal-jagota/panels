import { mutateJson } from "./mutate";
import { isRemovedHere } from "./deviceRemoval";

/** Give the server this browser's push subscription. The request names this browser as its device. */
export async function registerPushSubscription(subscription: PushSubscription): Promise<string> {
  const json = subscription.toJSON();
  const response = await mutateJson<{ subscription_id: string }>("/api/notifications/subscriptions", {
    method: "POST",
    body: { endpoint: subscription.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } }
  });
  return response.subscription_id;
}

/** Remove of another browser also deletes each record without a device. Register again at each start,
 *  so that this browser's record has its device and comes back. */
export async function keepPushSubscription(): Promise<void> {
  if (location.protocol === "panels:" || !("serviceWorker" in navigator) || !("PushManager" in window)) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription && !isRemovedHere()) await registerPushSubscription(subscription);
}

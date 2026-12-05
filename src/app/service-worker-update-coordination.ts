let serviceWorkerUpdatePending: Promise<void> | null = null;

export function deferServiceWorkerMessagesUntilControllerChange() {
  if (serviceWorkerUpdatePending || !("serviceWorker" in navigator)) {
    return;
  }
  serviceWorkerUpdatePending = new Promise((resolve) => {
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      () => {
        serviceWorkerUpdatePending = null;
        resolve();
      },
      { once: true },
    );
  });
}

export async function waitForServiceWorkerUpdate() {
  await serviceWorkerUpdatePending;
}

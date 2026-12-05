export const DEVICE_SESSION_GENERATION_KEY = "thrive-bank:device-session-generation";
export const DEVICE_SESSION_COOKIE = "thrive-bank-device-generation";

export function deviceSessionGeneration() {
  const metadata = document.querySelector<HTMLMetaElement>(
    `meta[name="${DEVICE_SESSION_COOKIE}"]`,
  );
  if (!metadata) {
    throw new Error("The authorized device session is unavailable. Sign in again.");
  }
  const generation = metadata.content || null;
  assertDeviceSessionGeneration(generation);
  return generation;
}

export function assertDeviceSessionGeneration(generation: string | null) {
  if (generation !== localStorage.getItem(DEVICE_SESSION_GENERATION_KEY)) {
    throw new Error("This Guardian session has ended. Sign in again.");
  }
}

export function revokeDeviceSession() {
  // Keep a non-personal tombstone so suspended tabs cannot restore cleared data.
  const generation = crypto.randomUUID();
  localStorage.setItem(DEVICE_SESSION_GENERATION_KEY, generation);
  restoreDeviceSessionCookie();
}

export function restoreDeviceSessionCookie() {
  const generation = localStorage.getItem(DEVICE_SESSION_GENERATION_KEY);
  document.cookie = `${DEVICE_SESSION_COOKIE}=${generation ?? ""}; Path=/; SameSite=Strict; Max-Age=${generation ? 31536000 : 0}`;
}

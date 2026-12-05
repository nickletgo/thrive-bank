export function createUnavailableWarning() {
  let warned = false;
  return () => {
    if (warned) return;
    warned = true;
    try {
      console.warn("Production error reporting is unavailable.");
    } catch {
      // A replaced console must not start recursive error reporting.
    }
  };
}

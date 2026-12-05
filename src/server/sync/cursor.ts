export type HouseholdCursor = {
  ledger: number;
  commands: number;
};

export function encodeHouseholdCursor(cursor: HouseholdCursor) {
  return Buffer.from(`v2:${cursor.ledger}:${cursor.commands}`).toString(
    "base64url",
  );
}

export function decodeHouseholdCursor(
  cursor: string | null,
): HouseholdCursor | undefined {
  if (cursor === null) {
    return { ledger: 0, commands: 0 };
  }
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const current = /^v2:(\d+):(\d+)$/u.exec(decoded);
    if (current) {
      const ledger = Number(current[1]);
      const commands = Number(current[2]);
      return Number.isSafeInteger(ledger) && Number.isSafeInteger(commands)
        ? { ledger, commands }
        : undefined;
    }
    const legacy = /^v1:(\d+)$/u.exec(decoded);
    if (!legacy) {
      return undefined;
    }
    const ledger = Number(legacy[1]);
    return Number.isSafeInteger(ledger)
      ? { ledger, commands: 0 }
      : undefined;
  } catch {
    return undefined;
  }
}

export function convertStarsToMinorUnits(
  starAmount: number,
  rateStars: number,
  rateMinorUnits: number,
) {
  if (
    !Number.isSafeInteger(starAmount) ||
    starAmount <= 0 ||
    !Number.isSafeInteger(rateStars) ||
    rateStars <= 0 ||
    !Number.isSafeInteger(rateMinorUnits) ||
    rateMinorUnits <= 0
  ) {
    throw new RangeError("Conversion values must be positive safe integers.");
  }

  const numerator = BigInt(starAmount) * BigInt(rateMinorUnits);
  const denominator = BigInt(rateStars);
  const two = BigInt(2);
  const result = Number(
    (numerator * two + denominator) / (denominator * two),
  );
  if (!Number.isSafeInteger(result)) {
    throw new RangeError("Converted value is outside the supported range.");
  }
  return result;
}

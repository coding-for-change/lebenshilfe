/**
 * Splits `total` hundredths of an hour in proportion to `weights`, in whole
 * hundredths, by the largest remainder method, so the shares add up exactly
 * to `total` (decided 2026-12-21): each slot gets the whole hundredths of its
 * exact share, and the hundredths left over go one each to the slots with
 * the largest remainder. Equal remainders go to the earlier slot, so the
 * caller passes the slots in a fixed order (the export's sheet order) and
 * every export of the same entries splits the same way.
 *
 * 1000 hundredths (10 h) in three equal parts are 334, 333 and 333; in
 * 2 : 3 : 4 they are 222, 333 and 445.
 *
 * Everything is counted in whole numbers: a slot's exact share is
 * total × weight / (sum of weights), and its remainder is total × weight
 * modulo that sum. So floating-point noise can never decide who gets a
 * hundredth.
 *
 * `total` and the weights are whole numbers, none below 0, and the weights
 * add up to more than 0.
 */
export function splitInHundredths(total: number, weights: number[]): number[] {
  const sumOfWeights = weights.reduce((sum, weight) => sum + weight, 0);
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0) ||
    sumOfWeights === 0 ||
    // Every total × weight is at most this, so it stays exact too.
    !Number.isSafeInteger(total * sumOfWeights)
  ) {
    throw new RangeError(
      `splitInHundredths: needs whole numbers ≥ 0 and weights above 0 in all, got ${total} and [${weights.join(", ")}]`,
    );
  }

  const parts = weights.map((weight, slot) => {
    const numerator = total * weight;
    const remainder = numerator % sumOfWeights;
    return {
      slot,
      share: (numerator - remainder) / sumOfWeights,
      remainder,
    };
  });
  const leftOver = total - parts.reduce((sum, part) => sum + part.share, 0);
  const getsOneMore = new Set(
    [...parts]
      .sort((a, b) => b.remainder - a.remainder || a.slot - b.slot)
      .slice(0, leftOver)
      .map((part) => part.slot),
  );
  return parts.map((part) => part.share + (getsOneMore.has(part.slot) ? 1 : 0));
}

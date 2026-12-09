const MAX_CENTS = 2_147_483_647;

function requireCents(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_CENTS) {
    throw new RangeError("Expected nonnegative integer cents within database limits.");
  }
}

export function platformCommission(merchandiseCents: number) {
  requireCents(merchandiseCents);
  return Math.floor((merchandiseCents + 2) / 5);
}

export function merchandiseDiscount(
  subtotalCents: number,
  promo: { percentOff: number | null; amountOffCents: number | null }
) {
  requireCents(subtotalCents);
  const discount = promo.percentOff
    ? Math.round(subtotalCents * promo.percentOff / 100)
    : promo.amountOffCents ?? 0;
  requireCents(discount);
  return Math.min(discount, subtotalCents);
}

export function allocateMerchandise(
  lines: { id: string; grossCents: number; discountCents: number }[]
) {
  if (new Set(lines.map(({ id }) => id)).size !== lines.length) {
    throw new Error("Duplicate checkout line IDs.");
  }

  const allocations = lines.map(({ id, grossCents, discountCents }) => {
    requireCents(grossCents);
    requireCents(discountCents);
    if (discountCents > grossCents) throw new RangeError("Discount exceeds merchandise.");
    const merchandiseCents = grossCents - discountCents;
    return { id, discountCents, merchandiseCents, commissionCents: Math.floor(merchandiseCents / 5) };
  });

  const merchandiseCents = allocations.reduce((total, line) => total + line.merchandiseCents, 0);
  const commissionCents = platformCommission(merchandiseCents);
  const floorTotal = allocations.reduce((total, line) => total + line.commissionCents, 0);
  // Allocate leftover cents to the largest fractional commissions, with stable ties.
  const ranked = [...allocations].sort((a, b) =>
    (b.merchandiseCents % 5) - (a.merchandiseCents % 5) ||
    (a.id < b.id ? -1 : Number(a.id > b.id))
  );
  for (const line of ranked.slice(0, commissionCents - floorTotal)) {
    line.commissionCents++;
  }

  return {
    merchandiseCents,
    commissionCents,
    vendorCents: merchandiseCents - commissionCents,
    lines: allocations.map((line) => ({
      ...line,
      vendorCents: line.merchandiseCents - line.commissionCents,
    })),
  };
}

export function allocatePartialRefund(
  line: { quantity: number; merchandiseCents: number; commissionCents: number },
  previouslyRefunded: number,
  quantity: number,
) {
  requireCents(line.merchandiseCents);
  requireCents(line.commissionCents);
  if (
    !Number.isSafeInteger(line.quantity) || line.quantity < 1 ||
    !Number.isSafeInteger(previouslyRefunded) || previouslyRefunded < 0 ||
    !Number.isSafeInteger(quantity) || quantity < 1 ||
    quantity > line.quantity - previouslyRefunded ||
    line.commissionCents > line.merchandiseCents
  ) {
    throw new RangeError("Refund exceeds the eligible line amount or quantity.");
  }

  const allocate = (cents: number) => {
    const cumulative = (units: number) =>
      BigInt(cents) * BigInt(units) / BigInt(line.quantity);
    return Number(cumulative(previouslyRefunded + quantity) - cumulative(previouslyRefunded));
  };
  const commissionCents = allocate(line.commissionCents);
  const vendorCents = allocate(line.merchandiseCents - line.commissionCents);
  return { merchandiseCents: commissionCents + vendorCents, commissionCents, vendorCents };
}

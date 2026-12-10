# Financial protection and legal review

## Preview operation

Use only the restricted Preview, test Stripe platform, Clerk test accounts and isolated PostgreSQL described in the Stripe settlement guide. Add `review.opened` and `review.closed` to the signed platform webhook. Optionally set `MARKETPLACE_RADAR_3DS=any` for a sandbox 3DS test. Stripe Radar rules, available review features, and regional authentication requirements need independent platform validation.

New checkout reservations snapshot the 14-day return request window, seven-day shipping window after approval and day-15 settlement. Historical orders keep their recorded terms. An older order without a recorded snapshot requires manual return-policy review. Settlement for those records uses the separately configured sandbox policy and existing legacy checks. UTC defines the provisional calendar boundary. Day 14 closes at midnight starting day 15. Verified delivery must cover every quantity fulfilled by that vendor. Carrier integration must populate verified delivery on actual shipments before release can run under the new terms.

Use **Admin → Payouts → Settlement review → Financial protection** to pause all new transfers or a vendor's transfers, place an order on hold, set a proposed reserve or a rolling 24-hour gross sales cap, and view control-change and transfer-alert records. An emergency pause does not recall an already submitted transfer. Open returns hold the affected vendor, and an incomplete return record conservatively holds the whole order. The administrative review queue handles uncertain provider outcomes. Historical payments and duplicate provider operations require reconciliation.

The USD dashboard shows recorded values. Missing historical fees and exposures still require reconciliation. It does not represent a complete double-entry ledger or a net exposure estimate. No automatic negative-balance offset runs. Reserve calculations are available for evaluation, but no funds are withheld or released automatically while approval is pending. Any future reserve must remain a vendor liability and be settled separately from commission.

## Stripe questions to confirm with platform support

- Can the platform use separate charges and transfers for all seller and buyer regions? Can it reliably meet day-15 release given the payment method, funds availability and platform balance? What transfer, payout and regional limits apply?
- Can approved rolling reserves be implemented using a Stripe-supported arrangement for these connected accounts? Confirm which entity holds funds, how reserves are segregated, what the maximum duration is, and how refunds, disputes and seller insolvency affect release. Do not equate delaying a transfer from the platform with delaying a bank payout from a connected account.
- Confirm Radar review, 3DS, dispute and transfer reversal availability. Verify insufficient connected balances and what negative-balance collection mechanisms are permitted. Customer refund execution must be independent of successful vendor collection.

If the proposed 10% reserve for 90 days is unavailable or legally unsuitable, keep it disabled. Ask Stripe about supported delayed payouts or an approved financial reserve product. Prefer seller sales caps, verified-delivery release, holds on open cases and a separately funded platform liquidity buffer until an approved arrangement exists.

Stripe references for confirmation:
- https://docs.stripe.com/connect/separate-charges-and-transfers
- https://docs.stripe.com/connect/manual-payouts
- https://docs.stripe.com/connect/account-balances
- https://docs.stripe.com/radar/reviews

## Draft return terms for legal review

Request a standard return within 14 calendar days after verified delivery of the applicable shipment. Ship approved returns within seven calendar days after approval. Standard returns should be unworn, unwashed, undamaged, and have original tags attached. Appropriate exceptions apply, including mandatory consumer remedies.

For preference or sizing returns, the customer pays return postage and original shipping is nonrefundable where permitted. The vendor is responsible for return postage when merchandise arrives damaged, defective or incorrect. The marketplace processes refunds following inspection, subject to applicable law. Final-sale designations never limit statutory remedies. Have counsel review timing, refund method, tax treatment, exceptions, and the meaning and disclosure of delivery dates in each launch jurisdiction.

## Draft vendor agreement requirements for legal review

Identify the merchant and payment responsibilities, the 80% vendor share after merchandise discounts, and excluded shipping and taxes. Specify day-15 eligibility after verified delivery, bank payout timing as a separate event, and holds for open returns, shipment issues, fraud and disputes. Define inspection and vendor-funded postage obligations. Any reserve addendum needs permitted structure, notice, amount, duration, liability ownership, statement and release rules, dispute procedure, and termination handling. Set out recovery and negative-balance rights only after Stripe and legal approval. Preserve applicable consumer rights and disclose shipping, tax, and processing fee treatment separately.

Stripe's public documentation confirms that manual payouts are not escrow and that payout holding limits depend on the connected business's country. Its separate-charges documentation describes source-linked transfers and platform negative-balance responsibility, and its balance documentation describes Stripe reserves used for certain negative-balance exposures. None of these statements establishes the marketplace's right to impose a 10% seller reserve for 90 days. Stripe support and counsel still need to confirm the exact account, geography, contract, and release arrangement.

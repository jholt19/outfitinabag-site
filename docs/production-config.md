# Production configuration review

Run `node scripts/check-production-config.mjs` with Node 24 in an isolated, trusted process with the proposed configuration already supplied by the secret manager. No npm install, dotenv file, network or database connection is needed. Never paste secrets into chat or pass them as command arguments. Never install production credentials in Preview.

Exit 1 lists findings by fixed label. Exit 0 only means the supplied values passed these offline checks. The command cannot enable transactions, confirm provider accounts or validate secret ownership. The checkout and carrier integrations in this branch remain sandbox-only.

## Scope and assumptions

- The intended host is outfitinabag.com or www.outfitinabag.com on Vercel production from main. Review any alternative domain or release branch before changing the check.
- Set audit-only inputs AUDIT_PRODUCTION_DATABASE_TARGET and AUDIT_PREVIEW_DATABASE_TARGET from independent, previously approved database identities. Use the existing target fingerprint format from scripts/verify-preview-database.mjs with --fingerprint and secret-manager input on stdin. Never derive the expected target from the candidate being checked. The checker assumes paired Neon direct and pooled hosts with required TLS. A matching fingerprint cannot prove data isolation or role permissions.
- The check expects distinct webhook and automation credentials, a branded sender, the same Cloudinary account across upload paths and a delivery-based settlement policy with manual recovery. The 16-character minimum is a screening rule for scheduler and carrier secrets. Use independently generated random secrets. Country code checks cover format only. Explicitly review eligible countries, shipping rates, taxes and return policy.
- Key prefixes and checks for copied secrets in public variables are preliminary safeguards. Verify the intended Clerk instance, administrator identities, Stripe account, Connect capabilities, separate signed webhook destinations, provider access and secret scopes independently. Confirm delivery evidence, email receipts and scheduler alerts with controlled test data. No scheduler or external integration is activated by this check.

## Release decision

Keep commercial launch blocked until a separately reviewed live adapter exists, populated database recovery is rehearsed, and the signed-in mobile purchase and return journeys pass. Follow the rollback procedure in launch-readiness-audit.md. No database migration is required for this checker or the production carrier guard.

## Transactional email sender

The approved production sender is `orders@outfitinabag.com`. The marketplace release uses this fixed address across order confirmations, shipping, returns and vendor notifications. Set a Production-only EMAIL_FROM to that exact address for configuration consistency before launch. Keep the restricted Preview sender on onboarding@resend.dev. Separate the shared Resend credential into environment-specific sending-only credentials before launch. Verify an inbox or forwarding route for customer replies separately from domain verification.

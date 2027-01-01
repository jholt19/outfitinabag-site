# Operational checks before launch

Use Node 24 in a trusted local process. These standalone commands never start the application, invoke a job, send a message or initiate a payment. Only the email and Stripe modes contact providers. Inject dedicated read credentials through a local secret manager. Keep them out of source control, shell history, Preview, shared logs and chat. Exit 1 means review is needed or verification was incomplete.

## Scheduling rehearsal

Run `node scripts/operations-check.mjs plan` for a disabled external scheduler template in UTC. The proposed intervals are five minutes for checkout and returns and fifteen minutes for settlement and reconciliation. The offset separates start times. Confirm cost, provider limits, execution duration and batch throughput before choosing a cadence. This is not a Vercel Cron configuration.

Before activation, bind the approved deployment and environment, use the matching bearer CRON_SECRET over HTTPS, disable redirects and overlapping runs, and alert on non-2xx responses. Use approved machine access for deployment protection. Never disable sign-in for testing. Prove the scheduler can reach a harmless authenticated test endpoint before enabling workers. Checkout can finalize orders and retry email. Returns and settlement can move money. Activation requires separate review.

Export only marketplace_job completion records from one deployment as newline-delimited JSON, one raw log object per line. Run `node scripts/operations-check.mjs jobs < completions.ndjson`. Include at least the last 30 minutes and use synchronized clocks. Missing jobs, a latest run needing attention, or no completion for two proposed intervals fail the check. Run the check from independent monitoring so a stopped scheduler can still trigger an alert. Verify with one omitted job. Review historical failures separately. Stop scheduling and reconcile provider records before replaying uncertain work.

## Existing email

Use `node scripts/operations-check.mjs email` with AUDIT_RESEND_KEY, AUDIT_MESSAGE_ID, AUDIT_FROM, AUDIT_RECIPIENT and AUDIT_SUBJECT for an already authorized single-recipient test. Copy the exact sender including display name and ID from Resend. Inspect one order confirmation and one return update separately. Only a matching delivered, opened or clicked event passes. Check the controlled inbox for placement, duplication and content. If no message exists, leave this check pending. Never create another order or retry a message to obtain evidence.

## Stripe inventory

Use `node scripts/operations-check.mjs stripe` outside Preview with AUDIT_STRIPE_KEY (restricted live key with read-only account, balance and webhook access), an independently confirmed AUDIT_STRIPE_ACCOUNT and NEXT_PUBLIC_SITE_URL. Never substitute a full secret key. The checker reads platform onboarding, balance mode and up to 100 endpoint registrations. Incomplete pagination, mismatched identity and denied access stop verification. It checks enabled URLs and subscriptions for the platform and Connect routes. It cannot confirm webhook signing secrets, connected-account event scope, delivery, individual vendor eligibility or actual charge processing.

Keep live endpoints disabled until compatible handlers are approved. Missing endpoints at this stage are expected. Do not point live traffic at this branch to clear a finding. Review the platform versus connected account scope, API version, separate signing secrets, replay handling, alerts and rollback plan before activation. Follow production-config.md for the offline configuration checks.

### Restricted Preview confirmation test

Only on the codex/marketplace-launch-reconciliation branch in Preview, configure
MARKETPLACE_PREVIEW_TEST_INBOX for one controlled address and
MARKETPLACE_PREVIEW_TEST_EMAIL_KEY for a dedicated sending-only Resend key.
Keep both server-side. Redeploy Preview. In /admin/orders/exceptions an admin
can send a real sample using synthetic order details without running any jobs.
Verify the recipient before clicking. Check Resend and the inbox for delivery.
The sample uses a fixed idempotency key within Resend's 24-hour window.
Remove the test settings and redeploy after testing. Revoke the dedicated key
to disable earlier deployments as well.

Vendor decisions attempt delivery immediately. Repeated saves of the same
status do not enqueue another message. Superseded unsent notices are flagged
for review and should not be replayed. The returns job handles queued shipping,
return and refund notices and retries. It also processes financial operations.
Do not run it as an email test. No schedule is enabled by this change.

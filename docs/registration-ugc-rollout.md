# Cast registration: UGC, duplicate review and automatic publication

## Release order and rollback

1. Compare the full Vercel production bundle, reusing the matched source for
   unchanged files. Record the prior deployment ID. Install the additive SQL
   migration first; it leaves `cast_auto_policy.enabled` false.
2. Deploy the Vercel broker and private publisher first, then deploy profile-edit
   and registration Edge Functions against the verified production function
   packages. Inject `waitUntil: (promise) => EdgeRuntime.waitUntil(promise)` into
   the registration entrypoint. Keep all existing authorization and runtime
   settings. An older worker can process the usual sealed-grant job payload.
3. Publish the GitHub Pages UI after isolated tests and backend read checks.
   Enable the automatic policy last, only by updating the singleton
   `public.cast_auto_policy` row. Older forms or existing requests with no
   explicit publication consent stay under manual review.
4. Disable that row first when rolling back. It blocks new claims and proof
   confirmations. Grants already issued may finish; monitor in-flight jobs
   before reversing services. Roll back Pages and functions as needed, leaving
   answers and private duplicate flags intact.

## Behavior and validation

Phones are normalized by the registration rules before storing (including
Saudi local and international formats). The stable Drive folder ID is used,
not query parameters. Database matching covers previous submitted records.
The broker also checks both public catalogs, including hidden records and older
manually entered portfolios, at a pinned Git commit. There is no phone matching
for legacy profiles which never supplied a private phone.

Eligibility requires a verified submission, explicit consent, an untouched
revision, and no duplicate. A private or unverifiable Drive folder stays pending;
public Drive requires two distinct visible image/video file tiles. If verification
or the background launch cannot complete, the request remains reviewable.
The browser never receives the match reason or any other applicant's details.
One-use server proofs are bound to the exact requested broker payload and expire
quickly. Automatic grants use the Cast-only GitHub App installation, not the
owner session. Public catalog writes are non-force and revision-pinned. An
otherwise valid request may still need an owner following an external failure.

UGC is yes/no for the updated registration form, unknown for existing profiles.
A private edit updates only scoped fields and preserves visibility. Never expose
private contact information in the catalog. Test the existing manual approval
path, both registration methods, invalid or inaccessible media, both duplicates,
consent, auth, invalid/reused proof, stale revision, concurrent catalog commits,
and the kill switch. Use isolated data rather than public fixture profiles.


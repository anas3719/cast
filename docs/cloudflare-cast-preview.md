# Cast on Cloudflare Pages (preview only)

- Repository: `anas3719/cast`, branch `cast-cloudflare-preview` only. Do not merge this branch into `main` as part of the preview.
- Use a separate, free Cloudflare Pages project (Git integration, not Direct Upload). Restrict the integration to the Cast repo. Set the Pages production branch to `cast-cloudflare-preview` only; this is the stable `pages.dev` address of the separate preview project, not an override of either public domain. Disable builds from other branches.
- Framework preset: None. Root directory: repository root. Build command: `node scripts/build-cast-preview.cjs`. Output directory: `dist-cast-preview`. Set `SKIP_DEPENDENCY_INSTALL=true`; the build uses only Node's standard library. No credentials, bindings, Functions, or custom domains.
- The public catalog and its images/Drive links are already public. The build copies only named frontend files, fixes the single old absolute Rana image reference in the generated copy, and emits a no-index header. Do not include any unpublished requests, review notes, contacts, admin service output, or raw repository root. Registration, edit, admin and API paths return 404. Keep production origins, Turnstile, OAuth, and storage unchanged.
- Once connected, commits to this preview branch build automatically. To preview newer public data from `main`, review and sync it into this branch first; do not switch the Pages branch to `main` or merge the preview config back as an incidental operation. Review any new local assets before allowing them in the build.

## Acceptance

1. Run `node --test tests/cast-preview.test.cjs`, and exercise the public bundle with `wrangler pages dev dist-cast-preview`. The tests prove two builds use two different synthetic catalog revisions without modifying the original catalog.
2. After a successful remote build, verify HTTPS, the source revision, home, the rendered category links, photographers, direct `/cast-data.js`, local images, and existing Drive link destinations. Verify private paths return 404 and the network/form restrictions are present. Do not send messages or files.
3. To prove automatic redeploy, add a synthetic source-version marker on this branch, check a new HTTPS deployment serves the changed `cast-data.js`, then remove it and verify the restored artifact. Never add a test profile to the live catalog.
4. Exercise registration with fake Turnstile/storage, profile-edit with fake scoped links, and approval with fake Drive/GitHub in local handler tests. Their success is not evidence of live registration or approval on the preview hostname.

# MitoNews

A private workspace growing into a complete Constant Contact replacement: Salesforce and later Funraisin provide audiences, MitoNews owns consent and campaigns, Resend sends, and Templatical builds emails. Constant Contact remains connected only for legacy workflows and the historical sent-email archive during cutover. The features below describe the current implementation, not the completed target.

## Available now

- Invite-only Supabase Auth sign-in with email/password, password reset, optional Google and Microsoft SSO, Admin/Member roles, in-app user management (**Workspace → Users**), and self-service profile/password controls (**Account**).
- Separate Salesforce and Constant Contact connection settings, OAuth callbacks, encrypted credentials, automatic token refresh, connection testing, and disconnect/reconnect.
- Audiences from Contact SOQL queries, Contact list views, Salesforce Campaign members, and supported standard Contacts report filters.
- An optional, private Salesforce Contact mirror that incrementally copies core identity and opt-out fields plus selected Contact fields, with field-based exclusions and removal of newly excluded rows. It does not affect current audiences or sends. See [the mirror runbook](docs/salesforce-contact-mirror.md).
- A private Funraisin event catalog with event-specific participant and donor lists, grouped by Salesforce Contact ID. A scheduled worker backfills and refreshes events, participants, registrations, and donations.
- The staged [Salesforce Contact and audience cutover plan](docs/salesforce-contact-cutover-plan.md) records the next validation, parity, migration, and cleanup gates.
- A metadata field explorer for Contact custom fields and parent relationships, including custom lookups. Selected fields are fetched separately from audience membership.
- A 25-contact preview and resumable, paginated full pulls, including audiences larger than 2,000 records. Completed snapshots are saved in Supabase and remain visible during subsequent pulls.
- Constant Contact list browsing, member inspection, empty-list creation, and custom-field catalog browsing.
- Search across pulled contact names, email addresses, and Salesforce IDs.
- A consolidated Salesforce Contact view with identity, consent status, latest captured custom-field values, current and historical audience membership, campaign history, and operational activity.
- Resumable Constant Contact delivery of names, email addresses, and mapped custom fields, with destination-list selection, Salesforce opt-out filtering, consent confirmation, managed-membership reconciliation, provider activity checks, and per-contact issue reporting.
- Per-audience scheduled syncs that run hourly, daily, or weekly through a secured Vercel Cron worker, with time-zone-aware scheduling, retries, pause/resume, and run history.
- CSV-driven Constant Contact resubscription jobs that preserve contact details and list memberships, process at most 2,500 requested contacts per UTC day, and can optionally match and prioritize Salesforce Contact fields.
- A provider-neutral global suppression ledger with additive CSV mass import, signed real-time Resend unsubscribe webhooks, and monotonic Salesforce two-way opt-out synchronization. Local, Resend, and Salesforce opt-outs are excluded from both Resend campaigns and legacy Constant Contact deliveries; uniquely matched local suppressions can set `Contact.HasOptedOutOfEmail` to `true`.
- Pull and delivery history with progress and recoverable errors.
- A Resend domain check on Connections, signed-in-user-only campaign test emails, and resumable production Broadcast preparation through campaign-specific segments.
- Configurable Resend contact retention (90 days by default), with active-send protection, batched cleanup, and local preservation of Resend unsubscribe state before provider deletion.
- A Constant Contact sent-email archive: resumable read-only import, campaign/subject/text search, a restricted HTML preview, and a resumable image backup to Supabase Storage. Original and preview HTML remain in the private database; successfully copied image URLs are substituted only in the displayed copy.
- A Templatical email-template library with drag-and-drop authoring, responsive content blocks, Supabase-backed image uploads, accessibility and link checks, database-backed saves, version restore, and inline Liquid-style merge tags from saved Salesforce audience fields.
- A campaign flow covering campaign name, optional saved-template starting point, Templatical design and quality checks, sender/subject/preheader settings, native desktop/mobile preview, Resend test sends, audience exclusions, marketing Broadcast submission, and an opt-in service-notice path for essential non-promotional email.

**The target is now a complete Constant Contact replacement, not a bidirectional Constant Contact integration.** Existing Constant Contact delivery and resubscription code remains available for legacy operations, but unsubscribe polling is off and is not part of the forward plan. The implemented consent integration is monotonic two-way Salesforce opt-out synchronization: Salesforce opt-outs suppress MitoNews/Resend sends, and confirmed global opt-outs set the Salesforce field to `true`; automated sync never clears it.

## Start locally

Use Node.js 22.22.2+ or a supported newer LTS release.

For this existing workspace, dependencies, local secrets, and the private Supabase schema have already been prepared. Start with:

```bash
npm run dev
```

Open **http://localhost:3000** and sign in with a user created under **Supabase → Authentication → Users**. In **Authentication → Sign In / Providers**, disable new-user signup for this private workspace. Then open **Connections** and configure both apps. Always use the same hostname as `APP_URL`; `localhost` and `127.0.0.1` are different OAuth/cookie origins.

### Fresh installation

```bash
cp .env.example .env
# Fill in the database, project URL, and publishable-key values from Supabase Connect.
npm install
npm run setup
npm run db:deploy
npm run db:check
npm run dev
```

`npm run setup` generates a missing encryption key and targets the `forcemultiplier` PostgreSQL schema. It preserves existing keys. Back up `APP_ENCRYPTION_KEY`: replacing it makes saved app secrets and tokens unreadable. Provider application keys are entered in Connections and stored encrypted in the database; legacy `SALESFORCE_CLIENT_*` environment variables are unused.

### Supabase Auth & User Management

1. In the Supabase project, click **Connect**, choose the Next.js app/framework view, and copy the **Project URL** and **Publishable key** into `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `.env`.
2. Copy the server-only **Secret key** (`sb_secret_...`) from **Supabase → Settings → API Keys** into `SUPABASE_SECRET_KEY` in `.env` and Vercel Environment Variables. Keep it server-only; never expose it with a `NEXT_PUBLIC_` prefix.
3. Open **Authentication → Users**, choose **Add user**, and create the initial trusted user (or use your existing user). The first authenticated user to sign in is automatically bootstrapped as the workspace **Admin**.
4. Open **Authentication → Sign In / Providers** and turn off **Allow new users to sign up**. MitoNews also enforces an invite-only `WorkspaceUser` allowlist on the server so uninvited password or SSO logins cannot access the workspace.
5. After signing in as an Admin, open **Workspace → Users** to invite additional staff as **Admin** (manages Users, Connections, and Settings) or **Member** (manages Audiences, Templates, Campaigns, Preferences, and Suppressions), resend invite/reset links, disable/reactivate accounts, or remove users. Invite and password-reset emails are sent via your verified Resend domain when `RESEND_API_KEY` is configured, and admins also receive a copyable one-time link.
6. To enable **Google** or **Microsoft (Azure)** SSO, enable the provider in **Supabase → Authentication → Sign In / Providers** and add `${APP_URL}/auth/callback` to **Authentication → URL Configuration → Redirect URLs** (for both local and hosted URLs). Set `AUTH_SSO_PROVIDERS` (default `google,azure`) to control which SSO buttons appear on `/login`.

For Vercel, add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL`, `DIRECT_URL`, `APP_ENCRYPTION_KEY`, `CRON_SECRET`, and the hosted HTTPS `APP_URL` under the project’s Environment Variables. Redeploy after changing them.

## Connect Salesforce

1. In the production org, create an **External Client App** with OAuth enabled. Use the web-server authorization-code flow, require the client secret, and enable PKCE.
2. Add `api`, `openid`, and `refresh_token` / `offline_access` scopes. Add the exact callback displayed in Connections:
   `http://localhost:3000/api/oauth/salesforce/callback` for local use.
3. Put the consumer key and secret in Connections. Use `https://login.salesforce.com` or your production My Domain as the login URL. Save, then select **Connect account**.
4. Authorize a user with API access and read permissions for the intended Contacts, related objects, fields, reports, and list views. If the app uses admin-preauthorized policies, assign the appropriate access first.
5. Use **Test connection**, then create a SOQL audience and preview it.

Use `https://test.salesforce.com` or the sandbox My Domain for a sandbox. A refresh still requires reauthorization; production configuration avoids coupling the real integration to sandbox refreshes. Each audience is bound to its original org. Disconnect explicitly before switching orgs or application credentials.

The new app does not deploy Salesforce objects or Apex. A package is unnecessary for this milestone. ECA metadata and permission sets can be versioned/deployed later if you need installation across multiple orgs.

[Salesforce External Client Apps](https://developer.salesforce.com/docs/platform/external-client-apps/guide/eca-intro.html)

## Sync Funraisin events

Set `FUNRAISIN_BASE_URL` and `FUNRAISIN_API_KEY` in the server environment, including Vercel, and connect the intended Salesforce org. The secured `/api/cron/funraisin` worker starts automatically and first imports the complete event, participant, registration, team, and donation feeds. In **Connections → Funraisin**, **Sync current year’s event data on daily sync** defaults to on. After the initial historical import finishes, daily syncs refresh the event catalog, recent changes to shared participant profiles, and all registrations, teams and donations for events dated in the current calendar year in the workspace time zone. Events without a date are excluded from these daily event refreshes; historical event records remain available. Event IDs and page offsets are checkpointed, and reconciliation deletes missing activity only within the selected events. Turn the switch off to refresh changes across all years daily and reconcile the full feeds weekly. A setting change applies after the active sync completes. Each cron run processes five pages of at most 1,000 records and resumes after an interruption. **Funraisin events** and **Connections** distinguish an active worker, batches waiting for the scheduler, scheduled retries, and the next daily sync. A source URL or Salesforce org change pauses the worker for review.

Event names come from Funraisin's `events` endpoint. Participants join through `participantsevents.event_id` and `member_id` to the participant's `crm_member_id`; donors join through `donations.event_id` and `crm_donor_id`. Only valid Salesforce Contact IDs are stored as people links. The import saves selected identity, event, registration status (`is_active`, `is_complete`, `is_paid`, `is_archived`), donation status and amounts, donation recipient IDs and date, participant first names, and team names, not the full API payload. The event views group repeated activity by Contact ID. **Is paid** is true when at least one registration for that Contact and event has Funraisin's `is_paid` flag. The donor view counts records for the selected event only, distinguishes all donation records from paid gifts, and sums paid `d_amount - d_refund_amount` in the platform currency (AUD). **Last donated to** uses the most recent paid sponsored gift in that event, showing the participant's first name when `member_id` is present and the team name for a direct team gift; it is blank when the recipient cannot be resolved. Records without a valid Contact or event link appear by source ID in the **Unlinked Funraisin records** table for review. Funraisin names and email addresses are display fallbacks when the Salesforce Contact mirror has no row. The import does not change Salesforce Contacts or marketing consent, and Funraisin lists are not yet campaign audiences.

## Connect Constant Contact

1. Create an application in the [developer portal](https://app.constantcontact.com/pages/dma/portal/).
2. Register the exact callback from Connections:
   `http://localhost:3000/api/oauth/constant-contact/callback` for local use.
3. Save its API key/client ID and client secret in Connections, then select **Connect account**. The app requests `contact_data`, `campaign_data`, `account_read`, and `offline_access`.
4. Open **Constant Contact lists** to browse lists and members, inspect custom fields, or create an empty destination list. List creation immediately creates a real list in the connected account.

New private apps must be authorized by their creator; follow Constant Contact's public-app process if other account users need to authorize your app. Refresh tokens rotate and are stored after each refresh.

[Constant Contact authorization-code flow](https://developer.constantcontact.com/api_guide/server_flow.html)

## Check Resend readiness

Add a Resend **Full access** API key as `RESEND_API_KEY` in local `.env` and the Vercel environment, then open **Connections**. Resend's Sending access keys cannot list domains; the card reads domain verification and sending capability. Campaign test sends and production segment/Broadcast creation use the same server-only key. Keep the key server-side. Resend account limits still need review in its dashboard because its [Usage API](https://resend.com/docs/api-reference/usage/retrieve-usage) is a private beta. See [Resend key permissions](https://resend.com/changelog/new-api-key-permissions).

Register `https://YOUR_APP_URL/api/webhooks/resend` as a Resend webhook for `contact.updated`, then save its signing secret as server-only `RESEND_WEBHOOK_SECRET`. Valid unsubscribe events are signature-checked against the raw request, written idempotently to the suppression ledger immediately, displayed in the unsubscribe activity log, and picked up by the existing Salesforce writeback worker. Resubscribe events never clear a local suppression.

Open **Settings** to change the Resend contact retention window, which defaults to 90 days. The scheduled cleanup removes only contacts imported by MitoNews whose latest completed campaign send is older than the window; for a contact that has never reached a completed send, the import date starts the clock. Contacts attached to pending, importing, or ready campaigns are protected. Cleanup first copies a Resend-level unsubscribe into the MitoNews suppression ledger, then deletes the provider contact. A later campaign can recreate the contact without losing the local suppression decision.

The [migration inventory](docs/constant-contact-migration-inventory.md) records read-only Constant Contact, Resend, Funraisin, and database checks. The target does **not** copy Constant Contact lists: audiences come from Salesforce and later Funraisin entrants. The [historical email strategy](docs/template-archive-strategy.md) preserves past sent campaigns as an archive and converts an item into a Templatical campaign draft only when a user selects it. Keep the existing sender active until the planned workflow-by-workflow cutover.

## Email archive

Open **Email archive** and select **Start import**. The page advances the import while open; a secured Vercel Cron job also processes one small page each minute. A failed page pauses with its cursor intact so it can be resumed. The importer stores only activities with completed send history, including A/B variants, and never copies Constant Contact list memberships. Search uses saved campaign names, subjects, and text versions.

After importing sent emails, select **Start image backup** on the archive page and keep it open until the job completes. It inventories both HTML versions from the last five years, copies account-hosted `files.constantcontact.com` images to the public `email-archive-images` Supabase Storage bucket, and records failures and shared/external images for review. New emails are re-inventoried as the campaign import advances; **Check for new images** can also restart a completed backup. The preview permits only copied Supabase images; scripts, links, and other remote requests remain blocked. The stored source HTML is unchanged. No Supabase secret key is needed: signed-in users upload through a bucket-specific Storage policy. Complete the visual comparison and review unresolved images in the [archive strategy](docs/template-archive-strategy.md) before cancelling Constant Contact.

Open an archived email and select **Use in new campaign** to convert its saved HTML to an editable Templatical draft. Adjacent imported paragraphs in the same column become one editable text block, and supported Constant Contact merge tags and fallbacks (such as `[[firstName]]`, `[[firstName OR "friend"]]`, and `[[IF firstName IS NOTEMPTY]]Hello [[firstName]][[ELSE]]Hello[[ENDIF]]`) are converted into MitoNews merge tags with fallbacks (any unconverted `[[...]]` tags are listed in the conversion warnings). The draft retains its archive source and shows conversion warnings; the original preview remains in **Email archive**. Images that have not been backed up are omitted. Preview desktop and mobile, review and replace old links, merge tags, images, and footer content, send yourself a test, then confirm that review before sending. **Save as template** copies the current draft into the reusable library only when selected.

## Build an email template

Open **Email templates**, create a template, and use the Templatical block library to compose the email. Images can be uploaded or selected from the workspace's `email-template-assets` Supabase Storage bucket. Choose **Merge tag** in supported fields (or click an existing merge tag pill) to select a Salesforce or Funraisin field and enter optional fallback text shown when the field is blank, or type `{{` directly for autocomplete. Tags are stored as tokens such as `{{contact.FirstName}}` or `{{contact.FirstName|friend}}` (Liquid `{{contact.FirstName | default: "friend"}}` is also supported); `{{contact.FirstName}}` defaults to `there` when no custom fallback is set, and the delivery-only `{{unsubscribe_url}}` token is also available. Save creates a database-backed revision that can be previewed and restored from the editor's history control.

## Create and test a campaign

Open **Email footers** to build reusable required footers in Templatical and choose the default for new campaigns. Footers are composed into Templatical Preview and rendered output without becoming removable campaign-body blocks; each send freezes the selected footer revision.

Open **Campaigns**, name the draft, and optionally start from a saved email template. Design and save the email in Templatical, resolve the live accessibility/structure/link findings, then choose the Bloody Long Walk or Mito Foundation sender identity and add the subject and preheader. Sender and reply-to fields remain editable, but the From address must use a verified Resend domain. In the final steps, preview or test the message, select included and excluded audiences, review suppression counts, and submit a campaign-specific Resend Broadcast. An included audience's saved exclusions also apply automatically to the campaign by normalized email address, including duplicate Salesforce Contacts. Test recipients are restricted on the server to the signed-in user's email address.

Campaign contact imports retain the source identity in Resend as the string contact property `salesforce_contact_id`, populated from the Salesforce Contact `Id` saved in the selected audience snapshot.

For essential, non-promotional communication, enable **Service notice** in Send settings. This is off by default and may include people who have opted out of marketing, while audience, field, manual, and non-marketing delivery blocks still apply. Service notices are personalized and sent through Resend's transactional Batch API; they cannot contain the unsubscribe merge tag. Resend account-level hard-bounce and complaint suppressions remain in force.

## Import unsubscribes

Open **Suppressions** and upload a CSV with exactly one `Email` or `Email Address` column. Files may contain up to 100,000 rows and be up to 20 MB. Valid addresses are normalized and deduplicated in the browser, then added to the private global suppression ledger in resumable chunks. Existing rows are preserved, and retrying the same file is safe.

Imports are additive and take effect locally immediately: matching addresses are excluded from Resend campaigns and any remaining legacy Constant Contact deliveries. The import itself does not call Constant Contact, Salesforce, or Resend. If Salesforce opt-out sync is active, uniquely matched Contacts are updated during a later worker run.

## Synchronize Salesforce opt-outs

Open **Suppressions** and enable **Salesforce two-way opt-out sync** after connecting the intended Salesforce org. Enabling validates that the connected user can update `Contact.HasOptedOutOfEmail`; select **Run now** to begin the resumable baseline. The secured scheduled worker then imports new `true` values and writes local global suppressions back to uniquely matched Contacts every five minutes. If Contacts share an email address and any one is opted out, that address is treated as opted out for all of them. Existing ambiguous matches are rechecked automatically; duplicate emails with no opted-out Contact and unmatched emails remain suppressed locally and are shown for review. The worker only writes `true` and never clears an opt-out.

The unsubscribe activity log retains the normalized email, direction, source, recorded time, Salesforce Contact ID, processing result, retries, and errors. Resend contact updates arrive through the signed webhook immediately. For Salesforce-originated records, the displayed observed time is the Contact's `SystemModstamp`; Salesforce does not expose the exact opt-out action time or originating campaign/message through this field.

### Marketing email checks

Before the first marketing send, open **Suppressions**, finish importing all approved historical unsubscribe sources, review rejected or missing addresses, and verify that a test Resend unsubscribe appears in this workspace. Record that review with **Confirm unsubscribe review**. This records the operator and confirmation time; it does not infer completeness from the number of imported addresses. Each new CSV import clears the confirmation, including partial uploads. Switching Salesforce orgs also requires a new review.

Marketing sends require a connected matching Salesforce org, enabled opt-out sync, `CRON_SECRET`, `RESEND_WEBHOOK_SECRET`, the baseline confirmation, and a complete Salesforce consent scan covering a boundary no more than 15 minutes old, with no current sync error. Finishing a long scan does not make its old boundary fresh: the background worker must catch up. A newer scan in progress is fine while the previous complete boundary is still fresh.

These checks read only local configuration and snapshot metadata. They do not refresh audiences, scan their recipients again for consent readiness, or query Salesforce per recipient. Older audience snapshots remain usable when consent is current; existing recipient suppression checks still run. Only snapshots from the verified Salesforce org are supported; future sources such as Funraisin must establish their own consent integration before marketing eligibility is enabled.

Readiness is enforced when a campaign is requested, during preparation, and immediately before Broadcast submission. A queued campaign whose consent checks become unavailable retains its stage, displays the reason, and retries automatically after a minute. Once readiness returns, recipient suppressions are checked again before sending; a newly suppressed recipient still stops that campaign for rebuilding. Service notices retain their existing marketing opt-out exception.

The webhook check verifies configuration plus the operator's baseline test; it does not monitor webhook delivery health or recover missed events. Consent can lag within the 15-minute window, and these checks cannot recall a Broadcast already handed to Resend. Webhook reconciliation and the other consent-review recommendations remain separate work.

## Run a resubscription job

Open **Resubscriptions** and upload a CSV with an `Email` or `Email Address` column. Choose the Constant Contact list that each successfully restored contact should join. Optional Salesforce filters match Contacts by email, require a selected field to have a value, and require an amount field to exceed a threshold; amount-filtered jobs process the largest values first.

After review, start the job. The secured worker performs an exact-email GET, skips contacts that are already subscribed or unsubscribed after the job was created, then PUTs the preserved core contact values with `update_source=Contact`, explicit permission, and all existing list memberships plus the selected list. All jobs sharing the Constant Contact application are capped at 2,500 contact attempts and 5,000 worker API calls per UTC day. A PUT whose outcome cannot be confirmed is flagged for manual review and is never automatically repeated.

## Build and pull an audience

A typical query is:

```sql
SELECT Id
FROM Contact
WHERE Email != null
  AND HasOptedOutOfEmail = false
  AND Account.BillingState = 'NSW'
```

Select related/custom fields through the explorer, such as `Account.Name` or a custom parent lookup's field. Save the audience and select **Pull audience**. The browser advances one page at a time; keep the page open. Closing the page stops further requests after the in-flight page. Resume from the audience page. If Salesforce expires a query cursor, cancel and start a new pull.

After a complete pull, search the saved snapshot by name, email address, or Salesforce ID. Select **Send to a list**, choose the Constant Contact destination, and confirm that the eligible contacts have permission to receive email. The delivery excludes Salesforce email opt-outs, missing emails, and invalid emails. Constant Contact's JSON import creates or updates contacts by email, preserves existing contacts' email permission state, and adds eligible contacts to the selected list. New contacts receive Constant Contact's default implicit permission, so do not send purchased, borrowed, or otherwise unconsented addresses. Deliveries are chunked, tracked, and resumable; keep the page open while it advances, or use **Resume delivery** later.

Delivery history separates locally excluded Salesforce rows from Constant Contact failures. Expand **issues** to see the contact, email address, reason, field-validation message, and Constant Contact opt-out reason when available. Provider activity summaries alone do not identify every rejected address, so MitoNews also verifies which submitted addresses reached the destination list and checks the Constant Contact permission state for the first 25 failures in each delivery.

Contact-level issue details are retained for 90 days, then the secured cleanup worker deletes the names, email addresses, Salesforce IDs, and diagnostic text. Aggregate delivery totals and statuses remain available for long-term operational reporting. The same once-per-minute worker drains Resend contact-retention work in bounded batches.

Existing MitoNews delivery history is used to establish the managed-membership baseline. If no prior delivery exists, the first successful delivery establishes that baseline and does not remove anyone. Later manual and scheduled deliveries remove only contacts that this audience previously managed and that no longer qualify, including Salesforce opt-outs and invalid or changed email addresses. Other members already on the Constant Contact list are preserved, and contacts are removed only from this list—not deleted from Constant Contact or unsubscribed. A Constant Contact list can be managed by only one audience, which prevents two audience filters from removing each other's members.

Select **Schedule sync** on an audience to choose the destination list, custom-field mappings, and a daily, weekly, or 1–168 hour recurrence. Scheduled times use the saved IANA time zone and account for daylight-saving changes. Vercel calls the secured worker once per minute; database leases prevent overlapping runs, and interrupted provider work resumes with backoff. Add the locally generated `CRON_SECRET` to Vercel Production environment variables before saving a schedule.

Supported queries have `Contact` as the root, include `Id`, and select scalar or parent fields. Semi-joins can select Contacts through Campaigns or child/custom objects. Mutating clauses, aggregates, child subqueries in the SELECT list, and OFFSET are blocked. If intentionally using LIMIT, also use a deterministic ORDER BY with an Id tie-breaker. Membership is deduplicated by Salesforce Contact ID, and outbound membership is reconciled by normalized email address.

Saved reports and list views are re-resolved before each new pull. The run records the query it actually used. Report translation supports the standard `ContactList` report type and custom report types rooted on Contact whose additional objects are optional joins, with organization-wide scope, All Time date range, supported Contact/Account scalar filters and boolean logic, supported Contact related-record cross-filters, and `LAST n MONTHS` or absolute date field filters. Required child joins, unsupported cross-filter relationships, summary filters, other relative dates, hierarchy scope, ambiguous field mappings, and unsupported operators require an independent reviewed SOQL query. Unsupported criteria do not silently disappear. Report extraction uses paginated SOQL, not the report-results API's 2,000-row response.

Current limits: 30 additional fields, four parent relationship hops, Contact records only, 150,000 records per manual pull. Polymorphic relationships and child-to-one reductions require reviewed SOQL/aggregation design. Fields follow the connected user's visibility. Salesforce records can change while a multi-request pull is running; a completed pull means all query-result pages were received, not a transactionally frozen Salesforce database.

## Database and operational notes

- Prisma connects server-side to Supabase PostgreSQL. Supabase Auth uses the browser-safe project URL and publishable key; no secret or service-role key is required.
- New tables live in the private `forcemultiplier` schema, with RLS enabled and schema/table privileges revoked from public API roles. Do not expose this schema through the Supabase Data API.
- The old `public` tables and their data remain as a rollback/reference archive. This app neither uses nor migrates their rows or old OAuth tokens.
- Vercel runs `npm run db:deploy` before each build, applying checked-in migrations through Prisma's production-safe deploy command. For other hosts, run it during deployment. It checks both URLs target the private schema. Do not run `prisma migrate reset` on the existing project.
- OAuth state is session-bound, expires, and is consumed once. Tokens/client secrets are encrypted with AES-256-GCM. Mutations require the configured origin. Token refresh, pull processing, deliveries, and scheduled runs use database leases.
- The app is an invite-only single-workspace deployment with **Admin** and **Member** roles. Keep public signup disabled in Supabase and manage users from **Workspace → Users**.
- Pull snapshots are retained until a future retention feature is added. Monitor database size during large repeated pulls.
- A hosted deployment needs HTTPS `APP_URL`, persistent environment secrets, exact hosted OAuth callbacks, and a Node runtime. The included Vercel Cron job requires a Pro plan for its once-per-minute frequency and a Production `CRON_SECRET` environment variable.

## Verification

```bash
npm test
npm run typecheck
npm run build
npm run db:check
# With the local app running and Chrome installed:
npm run test:smoke
```

Unit tests cover OAuth state/replay/rotation, disconnect races, query restrictions, filter translation, encryption, pagination beyond 2,000, interrupted/truncated pulls, and outbound eligibility mapping. The browser smoke test verifies the login/configuration state without credentials. Set `SUPABASE_SMOKE_EMAIL` and `SUPABASE_SMOKE_PASSWORD` temporarily to include signed-in desktop/mobile pages and protected APIs. It never authorizes or writes to either provider. End-to-end provider authorization, Constant Contact imports, and org-specific report comparisons still require your real app credentials.

See [the email marketing platform plan](docs/email-marketing-platform-plan.md) for the target product and Constant Contact cutover, [Salesforce source design](docs/salesforce-audience-sources.md) for audience extraction, and the [earlier Cazoomi replacement plan](docs/cazoomi-replacement-plan.md) for implementation history. The implemented scope above is authoritative for this release.

### Explicit marketing resubscriptions

Use **Marketing resubscriptions** to record an explicit request and its evidence, then reconcile Salesforce and Resend before releasing the local marketing block. The scope is all workspace marketing across brands. Provider failures and concurrent opt-outs keep the block in place; ambiguous writes are never automatically repeated. Refresh audience snapshots before including a resubscribed contact in a new campaign.

See [the workflow, recovery rules and scenario checks](docs/marketing-resubscriptions.md). The older Constant Contact tool remains separately labeled on the same page.

### Email preferences

Open **Preferences** to add or edit subscriber-visible email categories. Search an existing contact to record an individual opt-in or opt-out, or choose a completed audience snapshot to preview and confirm a bulk update. Bulk opt-ins fill only unset category choices and skip globally suppressed or Salesforce-opted-out addresses; they never reverse an existing category opt-out. Each change records its source and time.

In a campaign's recipient step, choose one category or **No category**, and optionally exclude addresses opted in to other categories. A selected category requires an explicit opt-in. The preview counts category exclusions, and the send worker checks the saved choices again before submitting the Broadcast. Marketing Broadcasts include a personalised **Manage email preferences** link in addition to Resend's unsubscribe link. The subscriber page needs no login and can record category choices or a global marketing unsubscribe. Its link grants access to that email address's preferences, so treat it as private. Global unsubscribes remain governed by the existing consent and resubscription workflow; selecting a category cannot clear one.

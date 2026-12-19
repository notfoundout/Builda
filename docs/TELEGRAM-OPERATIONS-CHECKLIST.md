# Builda Telegram workflows and release checklist

Repository: `notfoundout/Builda`. The application is a Telegram bot using the
existing Node.js worker and PostgreSQL. No Mini App, new service, or separate
ledger is needed.

## Everyday navigation

| Start here | What it does |
|---|---|
| **Record activity** | Record a settled sale, purchase, expense or transfer. Other entries holds multi-line sales, cash inflows and specialist accounting. |
| **Orders** | Work the active queue or open history. Ready orders still require full settlement; decline or cancellation has a separate review. Customers have a separate Shop, Cart and My orders. |
| **Check business** | Open a short financial summary, stock filters, monthly close or Path to $2,400. Profit, balances and cash protections have separate detail views. |
| **Manage** | Manage Products (including pricing and categories), Inventory (stock, history and suppliers), Customers (profiles, links, credit and loyalty), Finances and Settings. |
| **Saved drafts** | Resume work without posting it. Creating a missing prerequisite does not alter a separate draft of that task. |

- **Manage → Settings → Set up Builda** separates opening finances from
  catalog and opening stock. Add only records you can verify.
- Everyday forms show the primary controls first; **More options** reveals
  search, sorting and other secondary actions. Use **Choose date** for the
  calendar. Selecting a payment amount fills a draft; only confirmation posts.
- Read-only reports use search, page controls and result buttons, not draft
  actions. **Find a customer** opens a profile when you tap a name; **Back to
  results** returns to the same list. **Cash scenarios** opens the button-driven
  form and does not record a transaction.
- Ordinary text is accepted only while a form is expecting it, for example
  after **Type** or **Search**, or on a catalog name prompt. Navigating away
  disarms input.
- In the private owner chat, Builda processes each new message before asking
  Telegram to remove that message. This does not erase stored drafts, ledger
  history, or bot receipts. Recovery files stay in the chat even if their
  temporary restore previews expire.
  Deletion of older or protected messages is subject to the
  [Telegram Bot API limit](https://core.telegram.org/bots/api#deletemessage).
- Dashboard navigation and **Refresh** update the existing message from the
  current data. Refresh is manual; the bot does not replace an active form
  when another order or background event arrives. The customer shop, cart and
  order history update their own message. Customer texts, receipts and status
  notifications are not removed.
- Confirm a month only after checking its statements. Builda shows the first
  unverified account and distinguishes a missing balance from a mismatch.
- **Manage → Settings → Backups & status** keeps recovery instructions, worker
  status and failed deliveries separate from daily work. Failed deliveries
  can be paged and retried individually.

The owner and customer interfaces use the existing accounting engine, order
service, schema and data. No deployment is part of the GitHub review.

## Repository acceptance

- [x] Verify the fork baseline and inspect the existing Node/Telegram/PG paths.
- [x] Encrypted guided workflow persistence, owner-only routing, keypad,
  dates, search/sort/pagination, optional values, explicit review and confirmation.
- [x] First-time account/catalog setup and return from nested prerequisites.
- [x] Product metadata, separate publication, inventory/supplier views and physical
  counts, customer contact/notes, and guided reporting/settings.
- [x] Existing monthly close, financial policy and backup regressions preserved.
- [x] Operational restore checks include workflow table counts when present,
  without invalidating earlier authenticated manifests.
- [x] Private customer consent, owner verification, and reversible future-order identity binding.
- [x] Owner-only duplicate grouping without moving historical records, credits, rewards or orders.
  Financial consolidation of distinct historical identities is intentionally not supported.
- [x] Multiple independent drafts, including more than one draft of the same operation.
- [x] Atomic multi-line manual sales, wider finance correction and resumed confirmations.
- [ ] Remaining policy-specific financial corrections and complete legacy entrypoint coverage.
- [x] Twelve months of Telegram activity, reconciliation and closing followed by
  an encrypted operational archive round-trip with orders and reservations.
- [x] Exact pre-PR schema upgrade against synthetic PostgreSQL data preserves posted
  history, order reservations and historical request keys.
- [ ] Native Telegram acceptance against a separately authorized release.
- [ ] Exact fork GitHub CI, final independent review and authorized protected or
  standard merge. Do not bypass tests, review or deployment safeguards.

## Backups and hosting

Telegram accepts encrypted ledger-only backups up to 16 MiB into an empty
ledger. Larger archives require the offline recovery route. Expired staged
previews are removed; the original uploaded recovery file is retained. A complete
operational PostgreSQL archive and restoration use the separately documented
offline runbook in [Backup and Restore](BACKUP-AND-RESTORE.md). These are not the
same backup. Older exports without an authenticated manifest are not treated as
trusted restores.

Keep the current EthioDeploy PostgreSQL background worker. Configure the existing
ledger key and bot token as runtime-only variables. `BUILDA_RELEASE_SHA` may be
supplied by the host for the private status screen. Do not expose secrets, use
live inputs for automated acceptance, or redeploy as part of the GitHub review.

### Recovering the owner dashboard after clearing Telegram history

Open Builda in the private owner chat. If Start does not show the dashboard
after clearing chat history, choose **Recreate the menu after clearing chat** from the bot's command menu or send `/recover` once. Builda
creates a fresh dashboard rather than editing one that may still exist on
Telegram's side. This does not delete ledger entries, drafts, receipts, or
backup files. If Telegram does not confirm delivery, follow the recovery
instructions instead of repeatedly resending.

### First category and product

From **Home → Manage → Products**, tap **Add category** or **Add
product**. A category needs a name. A product needs a name, category and
stock measurement, plus any fields the category requires. Descriptions
can be added later from the product page. Opening Add product from a
category preselects it. New products are not published automatically.

Tap an existing product or category to archive or restore it directly.
Review the scope before confirming: archiving hides it from the shop,
but keeps stock, orders and financial history. Archiving a category also
hides products in it until the category is restored.

Customers can also use **Recreate the menu after clearing chat** (or `/recover`)
from their private chat. This replaces only their tracked shop screen; it
does not change their cart, orders, receipts, or the owner's dashboard.

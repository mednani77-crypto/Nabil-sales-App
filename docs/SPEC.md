# Nabil Sales Assistant — Technical Specification

Status: v1 (phase 1 implemented). Owner: Mohamad. User: Nabil Adel (SYSCO sales rep).
The original Arabic product brief is in [`brief-ar.md`](brief-ar.md). The approved UI design is in [`../design/`](../design/).
If this spec and the brief disagree, the brief wins — fix the spec.

---

## 1. Product in one paragraph

A personal, Arabic (RTL), offline-first PWA for one truck sales rep. He receives goods from the
company (which become his debt at selling price), sells them cash/credit/partial, collects customer
debts into three "work money" wallets (cash, personal CBE, personal Ebirr) or directly into company
bank accounts, pays the company, tracks the bank-transfer notices he must post to a WhatsApp group,
and prints account statements in 5 languages. Not an ERP: no roles, no approvals, no profit,
no salary, no forced day close.

## 2. Non-negotiable accounting rules

1. **Append-only operations.** Every business event is one immutable `Operation` with a UUID
   generated on the device. Rows are never edited or hard-deleted. Nabil may still delete or edit
   any operation, without restrictions (owner's decision, Dec 2026): **delete** appends a `void`;
   the deleted operation and its void then drop out of every balance, stock figure, ledger and
   statement as if neither happened (`liveOps`). **Edit** = void + the corrected operation, keeping
   the original date and document number (`replacedBy` links them).
2. **Balances are derived, never stored.** Stock, customer balances, wallets and the company
   account are computed from operations (`src/domain/postings.ts`). Caches are allowed only if
   they can be rebuilt from operations at any time.
3. **Money is integer santim** (1 birr = 100 santim). Never use floats for money. Quantities are
   integers in the item's **base unit** (its smallest unit).
4. **Prices are snapshotted** on every operation line (unit name, unit factor, unit price). Changing
   an item's price later never changes history.
5. **Prices are free.** Nabil types any price; the app only *suggests* the last price used.
   No price locks, no min/max.
6. **Money from customers pays the company at once — unless money tracking is on** (owner's
   decisions, Dec 2026). Money tracking (Settings) brings back the wallets / payment-to-company /
   bank-notice design of phases 2–3 for operations recorded while it is on (`track: true`). The paid part of a sale and every
   collection credit the customer (if any) and the company account in the same operation, however
   the money arrived. Nabil's company debt = goods received − money received from customers −
   company-accepted returns. If he sells above the company price, the difference also lowers the debt.
7. **Legacy operations** (`transfer`, `companyPayment`, `noticeStatus`, wallet amounts in `opening`)
   stay in storage and sync but no longer move money; opening wallet amounts count as already paid.
8. **Opening stock is never charged to the company account** — it is assumed to be inside the
   opening company balance.
9. **Idempotency.** Saving or syncing the same operation id twice is a no-op.

## 3. Accounts and sign convention

Every posting is `{ account, debit, credit }` in santim. Balance of an account = Σdebit − Σcredit.

| Account key | Meaning | Positive balance means |
|---|---|---|
| `company` | Nabil's running account at SYSCO | Nabil owes the company |
| `customer:<id>` | One per customer (incl. temporary debts) | Customer owes Nabil |

Stock is tracked separately as `StockMove { itemId, qty (base units, signed) }`.

## 4. Operations and their postings

| Type | Stock | Postings |
|---|---|---|
| `receive` (goods from company) | + lines | company Dr total |
| `sale` | − lines | customer Dr total (if customer); paid part: customer Cr paid + company Cr paid |
| `collection` | — | customer Cr amount + company Cr amount |
| `transfer`, `companyPayment`, `noticeStatus` | — | none (legacy, kept for old records) |
| `customerReturn` | + if good, 0 if damaged | customer Cr value; if refunded in cash also customer Dr value + company Dr value |
| `companyReturn` | − lines | none until accepted |
| `companyReturnDecision` | + lines back if rejected | if accepted: company Cr value |
| `stockCount` | ± differences | **none** (never touches money) |
| `opening` | + opening stock | company / customers opening balances (legacy wallet amounts: company Cr); no company debit for stock |
| `void` | deletes an op (carries a copy of it) | mirror of its postings; in practice both are left out of every figure. Never blocked. Deleting a company return also deletes its decision |

Sale without a customer and with an unpaid remainder creates a **temporary customer**
(`temp: true`, code `D-0001`, `D-0002`, …) in the same transaction, so anonymous debts never mix.
The temporary customer can be renamed later; its id never changes.


## 5. Units

- Each item has 1–4 units from: كنتال، كرتون، جونية، حبة (Nabil may add others later).
- Every unit has `factor` = how many base units it contains. The base unit has factor 1.
  Example: oil → كرتون (6), حبة (1). Rice → كنتال (4), جونية (1). Sugar → جونية (1) only.
- Factors are per item. Never assume a global conversion.
- Display of a base quantity is a greedy decomposition into the item's units, largest first:
  64 pieces of oil = `10 كرتون + 4 حبة`. When the remainder is in حبة, the item has an
  **open pack**, shown with a badge.
- Each unit keeps its own `lastPrice` (a suggestion only).

## 6. Data storage

- **On device:** IndexedDB via Dexie (`src/db/`). Tables: `operations`, `items`, `customers`, `meta`, `attachments` (photos linked to an operation; a newer photo replaces the shown one, older ones are kept).
- Creation timestamps are strictly increasing per device (`stamp()`), so fast successive status changes keep their order.
- **Cloud (phase 5):** Supabase (Postgres + Auth + Storage for notice images).
- **Master data** (items, customers) are small mutable records with `updatedAt`; on sync, last write
  wins per record. **Operations** are append-only and merge by union on id — two devices can never
  lose each other's operations.
- **Document numbers** must be unique across devices while offline: `<deviceCode>-<seq>`
  (e.g. `A-1044`). Device code is assigned at first launch.

## 7. Sync (phase 5)

- Each operation has `syncState: 'local' | 'synced'`.
- Upload: POST batches of local operations; server upserts by id (idempotent); mark synced on ack.
- Download: pull operations with `serverSeq > lastSeq`.
- Images (notice photos) upload separately, referenced by operation id.
- Retry on app open / `online` event; no reliance on background sync.
- UI shows: online/offline, pending count, last sync time, errors.

### Enabling sync
1. Apply `supabase/migrations/0001_init.sql` to the project.
2. Put the project URL and publishable (anon) key in `.env.production` as `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY` (public by design; RLS protects the data). The APK build picks them up.
3. After Nabil creates his account, turn off public sign-ups in Supabase Auth settings.

## 7b. Voice assistant (phase 7d)

- `supabase/functions/assistant/` (Deno): `index.ts` checks the user (verify_jwt + `getUser`), counts
  the call (`assistant_bump`, migration `0003`, default 200 a day per account, `ASSISTANT_DAILY_LIMIT`),
  and calls Claude (`ASSISTANT_MODEL`, default `claude-sonnet-5-5`); `prompt.ts` holds the instructions
  and the `interpret` tool schema. Secret `ANTHROPIC_API_KEY` is set in the Supabase dashboard only.
- Claude Sonnet 5.5 rejects forced tool choice, and structured outputs reject this schema as too
  complex, so the schema goes in the (cached) instructions and Claude answers plain JSON
  (API version `2026-10-21`, `thinking: between_tools`, effort low, 30 s timeout). About 1–2.5 s.
- The model only proposes. `planFrom` drops unknown ids, converts birr to santim, keeps quantities whole
  (half a carton → pieces), and the form shows "جهّزها المساعد — راجعها ثم احفظ". A saved draft cannot be
  opened a second time from the assistant.

### Manager view (phase 7c)
- `supabase/migrations/0004_manager_view.sql` adds `account_viewers (owner, viewer, label)` and
  **select-only** policies so a viewer can read the owner's operations, items, customers, photos and
  reset epoch. Writes still go through the owner-only policies, so a viewer can never change data.
- Grants are added by the project owner in the SQL editor (the app cannot grant):
  `insert into public.account_viewers (owner, viewer, label) select o.id, v.id, 'نبيل' from auth.users o, auth.users v where o.email = '<rep>' and v.email = '<manager>';`
- In the app, Settings shows «حسابات المندوبين (للمدير)» only to a signed-in account that has grants.
  Tapping one opens a view-only profile (its own local database, borrowing the manager's sign-in)
  that syncs with `pullOnly` (download only). Entry forms, edit/delete buttons and every repo write
  are blocked there; a blue bar on every screen says whose data it is, with «رجوع لحسابي».
- Every pull is filtered by `owner`, so rows a manager may see never enter his own account's database.

### Row keys (migration 0005)
- `operations`, `items`, `customers` and `attachments` are keyed by `(owner, id)`, and the app upserts
  with `on_conflict=owner,id`. Data copied between profiles on one phone keeps its ids; before this,
  uploading such a row hit the other account's row, row security refused the update and the whole
  sync stopped. Now each account keeps its own copy.

## 8. Statements and reports (phase 6)

- Mandatory columns: full date | description | debit | credit | running balance.
- Header: account holder, currency (ETB), period, carried-forward balance (computed from all
  operations before the period — never start at zero), totals, closing balance.
- Period filters: one day, one month, free from–to.
- Languages: Arabic (RTL), English, Somali, Amharic (Noto Sans Ethiopic), Oromo. Names, amounts and
  reference numbers are never translated. Non-Arabic/English terms need native-speaker review.
- PDF generated from HTML (print to PDF), not from libraries that break Arabic shaping.
- Excel export via SheetJS.

## 9. Phases

| # | Scope | Status |
|---|---|---|
| 1 | App shell, PWA, local DB, items & units, truck stock, receive goods, sale invoice (cash/credit/partial, temp debt, payment destination), invoices list/detail, customers list/create, home dashboard, demo data | **done** |
| 2 | Customer detail & ledger, late customers, collections (4 methods, optional invoice link), wallets & transfers, company account & payments, duplicate-transfer warning | **done** |
| 3 | Bank notices: photo (compressed, stored as attachment), WhatsApp share sheet, recorded → sent → confirmed via append-only `noticeStatus` ops, counts and alerts | **done** |
| 4 | Customer returns (good/damaged, balance/cash, from invoice), company returns with accept/reject, stock count, opening balances form, safe cancel (`void`) with operation page | **done** |
| 5 | Email/password account, background sync engine (ops union, master LWW, photos), device codes, PIN app lock, JSON backup/restore. Cloud schema in `supabase/migrations/`. Project `nabil-sales` (ap-south-1) created, schema applied, public settings in `.env.production` | done |
| 6 | Statements PDF in 5 languages (ar/en/so/am/om; browser renders the pages, `html-to-image` → `jspdf`, so Arabic and Ethiopic shape correctly), `/reports` screen with period picker, 7 report tables and one-file Excel export (`xlsx`, lazy-loaded). Share sheet on Android via Capacitor Filesystem+Share. so/am/om wording needs a native-speaker review | done |
| 7 | Two-week parallel run with Nabil's paper notebook | in progress |
| 7a | Nabil's simplification (Dec 2026): money from customers pays the company; wallets, payments to the company and notices removed; delete/edit anything; edit customers and items | done |
| 7b | Several accounts on one phone (separate local database + sign-in per profile; a profile stays tied to one cloud account), date on new sales and collections | done |
| 7c | Money tracking back as an option (Settings, per profile): wallets, transfers, payments to the company, bank notices; `track` flag per operation so switching never changes past figures; turning off can settle the wallets | in review |
| 7d | Voice assistant: a floating, draggable bubble on every screen (and, if turned on in Settings, over other apps: Android `BubbleService` + `BubblePlugin`, needs "display over other apps") opens the assistant sheet and listens until Nabil taps stop (own `SpeechPlugin` restarts Android's recogniser after each pause; Web Speech in a browser) or typing → edge function `assistant` (Claude, structured JSON answer, key only in Supabase secrets, signed-in users only, daily cap per account) → the app checks ids and numbers (`src/lib/assistant.ts`) and opens the normal screen filled in for review — sale, collection (wallet or company bank, reference), receive, transfer, payment to the company, customer and company returns, stock count — or asks one tap to confirm a bank notice sent/confirmed or a new customer, or opens any page (statement, invoice to edit or delete…); questions (balances, stock, today's sales and receipts, wallets, notices, late customers) answered from the app's own figures. Never saves by itself | in review |
| 7e | Dates everywhere: every new operation (sale, receive, collection, transfer, payment to the company, returns, count) has a date, starting on the date of the last one added (while entering a past month), highlighted, with an «اليوم» chip; back to today on a new working day or after 12 h (`src/lib/carryDate.ts`). Any saved operation can be moved to another date from its page (`domain/redate.ts`: void + identical copy; a company return's decision and a bank notice's status move with it). The assistant uses the carried date when none is said | in review |
| 7f | Manager view: a manager account opens a rep's account read-only (all screens, reports, statements) | in review |

## 10. Definition of done for every phase

- Domain logic is pure TypeScript in `src/domain/` with Vitest tests for every rule touched.
- `npm test` and `npm run build` pass (CI runs both on every PR).
- UI matches the design in `design/` (Arabic RTL, ≥44px touch targets, one-handed use).
- No money as float, no stored balances, no edited operations.

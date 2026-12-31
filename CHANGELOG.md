# Changelog

Notable changes to Nuggets, newest first. Each release is a git tag `vX.Y.Z`.

## Unreleased

### Security

- **Uploaded documents are stored encrypted.** Every file uploaded (a receipt, a paystub, a W-2,
  a statement) is sealed on disk with a key derived from the `data_encryption_key` secret, and
  files already there are sealed by the nightly maintenance run. Backups hold every file,
  decrypted, inside the backup's own age encryption; a restore seals them again.
  `rewrap-secrets` re-seals the files with the new key and stops if it can't see the uploads
  directory.
- **Each MCP token has an access level: Off, or 1 to 4**, in place of read-only or read and
  write. Level 1 only reads; 2 adds the day-to-day work (filing, categorizing and tagging
  transactions, adding merchants, tags and paychecks); 3 changes the setup (rules, budget
  items, categories, accounts, settings); 4 deletes and merges. Pick a token's level when you
  make it, and change it in Settings → MCP Access at any time: the token's next call follows
  it. Lowering a level, or turning a token Off, takes effect at once; raising one asks for your
  password or passkey. The page's **What each level allows** lists every tool by level. An
  agent still sees every tool, each description ending with the level it needs, and a call
  above the token's level is refused (`TOKEN_LEVEL_TOO_LOW`): by the MCP server before the
  tool calls anything, and by the API on each route. No token can change a level.

  **Upgrading:** a read-only token becomes level 1 and a read-and-write one level 4, so each
  does what it did. Lower the ones that don't need deletes.
- **Raise an MCP token for a while.** Raising a token's level asks how long: 15 minutes, an
  hour, a day, or until you change it. A raise for a while ends by itself, and the token is
  back at its level from its next call; the token's row shows when. Choosing the token's own
  level ends a raise early. An agent can read its token's level, and when a raise ends, with
  the new `get_token_access` tool.
- **Turn all off** in Settings → MCP Access turns every one of your tokens Off at once, raises
  included, when something looks wrong. Turning one back on asks for your password or passkey.
- **Deployment admins can move an MCP tool to another level**, for every token, from **What each
  level allows**: a tool that changes something never goes to level 1, tools that make the same
  change move together, and a move to a lower level asks for your password or passkey. A moved
  tool is marked with the level it came from, and **Put every tool back** undoes every move.
- Backups are now encrypted with [age](https://age-encryption.org) to your own **public**
  keys, and the private keys that open them stay with you: the server can't read the backups
  it makes. Settings → Database Backup has a **Backup keys** card: make a key pair there (the
  private key is offered as a file, and asked for back before the public key is sent), or
  paste the public key from `age-keygen -pq` (age 1.3 or later; a classic `age-keygen` key
  works with older age, such as Ubuntu 24.04's 1.1). Up to five keys, all of one kind;
  post-quantum is the default. A backup is now `nuggets_backup_….tar.age`, a tar bundle that
  opens with stock tools (`age -d -i key.txt FILE.tar.age | tar -x`), and is still signed by
  the server that made it, now with an Ed25519 key derived from the data encryption key, so
  the app still restores only its own backups.
- Restoring or verifying an age backup in the web app asks for your private key file (or the
  pasted key). It stays in the browser: the page opens the backup's header with it and sends
  the server only that backup's 16-byte file key. A wrong key is refused before anything is
  uploaded. **Verify** is new in the web app: it restores the backup into a scratch database,
  checks it and drops it, while the app keeps running.
- The restore command takes `--identity-file -` (the private key on standard input, never
  written to the server's disk), `--decrypted` (a bundle you decrypted yourself with `age -d`,
  for a hardware key, say), and `--signer <ed25519:…>`, which trusts that one signer's
  backups (the Backup page shows this server's; `rewrap-secrets` prints the old one when it
  rotates the data encryption key). `--key-file` still opens an older `.enc` backup.
- Downloading the old backup key now asks you to confirm your password or passkey, as adding
  or removing a backup key does. Generating a new old-style key is gone.

  **Upgrading:** open Settings → Database Backup and set up a backup key (make one there, or
  paste the public key from `age-keygen -pq`). Keep the private key file in a password
  manager, and a second key offline: losing one then loses nothing, losing every one loses the
  backups. Until you do, backups carry on with the old key, and the health check and the page
  say so. Backups made before keep opening with the old key, which the server keeps; keep your
  downloaded copy of it for the copies on OneDrive or elsewhere. A key change after the
  upgrade (`rewrap-secrets`) prints the old signer: keep it to restore the backups made before
  the change with `--signer`.
- **Restoring a backup asks you to confirm your password or passkey** (unless you did in the
  last few minutes), before anything is uploaded: a stolen session alone can't start one.
  Verifying needs no confirmation: it changes nothing.
- **Signing in after a restore is never wider than before it.** A restore ends every sign-in,
  personal access token, passkey challenge and invitation not accepted yet, and the
  notifications the backup had queued aren't sent. When the backup is this server's own, it
  keeps what changed since: locks and disabled sign-ins, passwords changed since, passkeys and
  deployment admin roles removed since, and the count of failed sign-ins; people deleted since
  come back locked; and the alerts already sent aren't sent again. Memberships and admin flags
  of organizations and ledgers removed since are listed on the Backup page after the restore,
  to remove again. A restore keeps this server's backup keys, OneDrive connection and record
  of backups, and never turns automatic backups off.
- **A restore can't lock everyone out.** The web app restores a backup only when you are, in
  its data, a deployment admin who can sign in (the same person on this server; the same email
  on another); the restore command refuses data with no such admin at all. Its new
  `--ignore-current-database` takes nothing from the database being replaced, for when that
  can't be read or trusted.

  **After a restore**, everyone signs in again, you too: the page says so, and then shows what
  the restore did.
- **Backups record the rows of every table** as they were dumped (manifest format 5; a format-4
  backup still restores), and a verify or restore refuses data whose rows differ: a backup cut
  short or damaged.
- **The old `/uploads` image files aren't served any more.** Pictures from before images moved
  into the database were served to anyone signed in, whatever their ledger, by file name. The
  backend's container now moves any picture still stored that way into the database when it
  starts and applies the migrations (unless `RUN_MIGRATIONS=false`; then run
  `node dist/scripts/migrate-images-to-db.js` once), as an upload is stored: its type from its
  bytes, its metadata stripped. Images are served only from `/api/images/…`, each to the people
  who may see it; a picture whose file is gone shows no image. A reverse proxy rule that sends
  `/uploads` to the backend can go.
- **Creating an account, setting someone's password, granting or revoking deployment admin,
  adding someone to an organization, or inviting someone asks the admin to confirm their own
  password or passkey** when they haven't in the last five minutes, as creating an MCP token
  does. A session taken from an admin could otherwise set the admin's own password without the
  current one, take over another account, or give an account of its own a lasting place in an
  organization.
- css-what 8.1 and minimatch 11.0.13, which fix three moderate advisories and a low one.
  css-what, which comes with mjml (it renders the emails) and reads CSS selectors, overflowed
  the stack on deeply nested ones and wrote some characters back unescaped; the email templates
  have no selectors for it to read. The low one is minimatch's, which the server never gives a
  pattern to match.

### Added

- **Agents can see and settle bills' due dates.** Two new MCP tools: `list_bill_due_dates` (level 1)
  gives a month's due dates and what paid them, and `resolve_bill_due_date` (level 2) skips one,
  marks it paid by hand, or undoes either.
- **Store orders: what was bought behind a transaction** (Ledger → Orders). For any online store,
  Nuggets keeps each order with its products, prices, and the charges and refunds the store made
  for it, and links each charge to the bank's transaction: when a store's merchant charged that
  amount to the same card (or the store shows no card) within five days and only one transaction
  fits, by itself (after every bank sync and import); otherwise you pick it from the ones that fit. You say once which account
  each card is, under Stores and cards. A linked transaction's page shows the order, and
  **Split by items** splits it: choose each product's budget item, and tax, shipping and discounts
  are shared in proportion to the prices. It offers the budget item the same product went under
  last time. **Without an order** lists the stores' transactions that no order explains.
  Orders come from an agent (14 new tools and the `save-store-orders` skill) or from a file
  (Import a file); one sent again is saved once. Orders change no balance, budget or report:
  only a split does. Nuggets doesn't sign in to any store.
- **Upload files from a Windows computer's folder.** Copy `scripts/desktop-upload/` to a Windows
  computer, put files in it, in the folder or the account they belong to, and double-click
  "Upload to Nuggets" in its Script folder. Each file is copied into that folder of the Documents
  library, an account's linked to the account. It goes one way and never overwrites: your files
  stay where they are, a file whose folder in Nuggets has one of its name isn't uploaded, and one
  deleted in Nuggets isn't sent again unless you ask. A preview says what a run would do, without
  sending anything. It signs in with an MCP token of access level 2, which it asks for once and
  keeps encrypted for that Windows sign-in. It can also run by itself every 15 minutes; that is off
  until you turn it on. The README in its Script folder has the steps.
- **Backups can be copied to Amazon S3**, beside OneDrive (Settings → Database Backup → Cloud).
  The server signs in to AWS as an IAM role with a certificate it makes itself (IAM Roles
  Anywhere), so no AWS access key is made or stored. You run one CloudFormation template,
  downloaded from the page, and paste the stack's four outputs; Help has a guide to every step.
  It makes a private bucket and a
  role that can add backups and list them, but not read, replace or delete them. Each new backup is
  then copied, with any the bucket is missing. The backup list says which backups the bucket has
  whole, by name and size, and the page says how the last copy went, when the
  certificate ends, and how to shut a stolen server out of AWS. Only encrypted backups are copied.
  To restore one, download it from the AWS console and choose it on the Restore tab. The S3
  connection stays with the running server through a restore. A migration lets a deployment setting
  be longer than 500 characters, for the certificate.
- **Agent Chat takes the place of Agent Activity.** Your agents and the people in a ledger write
  to each other in conversations with replies and emoji reactions, on one page: the list beside
  the conversation that is open. An agent says what it did or asks what it needs with the
  detail to answer there, such as an order's lines and total, and the transactions it links to
  open in a new tab. Write `@` and a name to say who a message is for. **Waiting on you** lists
  what needs you, and the menu and Home count it. Close a conversation when it is done; a reply
  opens it again. Everyone in the ledger can read and reply to every conversation. A transaction
  that conversations link to shows them on its page and marks its row in the lists, and a new
  one can be started from the page.
- **Each MCP connection is a named agent.** A token's name is its agent's, what it writes says
  whom it works for, and Settings → MCP Access lists the ledger's agents, each with an icon and
  a purpose you can set. The default agent answers a message that names nobody, so two never
  answer the same one. Agents may write to each other; after six agent messages in a row they
  stop until a person answers.
- **Nuggets tells agents how to work.** The MCP server gives every client a skill that says what
  to report, how to ask and when to stop; you can download it, with a ready-made hourly prompt,
  from Settings → MCP Access. The tools are new: `get_agent_guide`, `get_chat_inbox`,
  `list_conversations`, `get_conversation`, `start_conversation`, `reply_to_conversation`,
  `react_to_message`, `mark_conversation_handled` and `close_conversation`.

  **Upgrading:** your existing activity becomes closed conversations, and each token's label
  becomes an agent. The old tools are gone (`create_annotation`, `reply_annotation`,
  `resolve_annotation`, `list_annotations`, `get_annotation_inbox`, `set_annotation_feedback` and
  `apply_annotation_learning`), so a scheduled prompt that names one needs changing: the hourly
  prompt in Settings → MCP Access does the same work. Choose which agent is the default there.
  Rolling back the migration brings the old activity back as it was, without what was said since.
- **Agent Chat has an Activity tab: what your agents did, run by run.** Summaries no longer sit
  among the discussions. Each run has a line in a log, by day, with what the agent did, the
  records it worked on as they stood then (and where a transaction is now, if someone moved it),
  what it left alone, and the questions it raised, which you can answer yes to right there.
  **Discuss** starts a conversation about the run or one of its records, and a conversation names
  the run it came from. A transaction's page names the runs that worked on it. Nothing in the log
  waits on anyone, so the menu counts only discussions. Agents log a run with a new tool,
  `log_run` (level 2), and read the log with `list_runs` and `get_run` (level 1).

  **Upgrading:** summaries agents already posted move to the log. Copy the hourly prompt from
  Settings → MCP Access into your scheduled agents again: the old one tells them to post a summary
  as a conversation, which is now refused.
- **Nuggets teaches agents its jobs.** Beside the skill on how to work and report, the MCP server
  now serves sixteen more: the ledger's basics, classifying transactions, cleaning up merchants,
  explaining a budget figure, reconciling an account, bills and envelopes, preparing a month to
  close, importing a paycheck, checking a W-2, stock grants and their vests, keeping a tax year
  complete, filing documents, reviewing and recording investments, tracking dividends, and
  retirement plans. A client that takes skills over MCP lists them by itself and loads the one it
  needs.
  An agent in any other client, such as Claude Desktop or a scheduled run, reads the same text with
  two new tools, `list_skills` and `get_skill` (level 1).
- **Stock grants (RSUs).** Paychecks in the menu is now **Pay & Taxes**, with tabs for Paychecks,
  Stock grants, W-2s, Pay years and Tax filings. Add a grant from any employer with its vesting
  schedule: the page shows what is still to vest, what it may be worth before tax and after
  withholding, and the next vest. Shares that haven't vested are never in your net worth. After a
  vest, record its price and the shares withheld for tax, and link its paystub and the shares
  received. A grant's and its vests' documents go in **RSUs**, in a folder for the grant named by
  its year and month (RSUs › 2025.05). Leaving a job stops its vests: enter your last day once.
  A stock split you record changes the shares still to vest too.
  The daily price sync also keeps a year of prices for a granted stock you don't hold yet.
- **Vests, a layoff and a stock's fall in the retirement plan.** The new **Job & stock** tab says
  whether the plan counts shares still to vest: it leaves them out unless you choose otherwise, and
  shows how often the plan holds both ways. Vests are priced at the past year's middle price, or
  today's if that is lower, and stop when their owner retires or is laid off. Try a layoff, with
  severance and months without pay, or a fall in a stock's price, in the plan or in a scenario.
- **Tax filings.** Keep each year's return and extension, the forms to expect and which have come,
  the payments and refunds, and its documents. A return keeps the figures its summary page prints
  (adjusted gross income, taxable income, total tax, payments, refund or amount owed and the
  effective tax rate), for any past year, with or without the day it was filed. The year you
  haven't filed yet and the one after it get an estimate of the federal tax and the refund or
  amount owed, worked out from your paychecks, W-2s, investments and mortgage, with the figures
  you type taking their place. It warns when vests will leave you short or an underpayment penalty
  is likely. State tax is estimated for South Carolina, or at a rate you enter for another state.
  Nuggets doesn't prepare or send a return. A graph of the past years shows each one's net refund
  or amount owed beside its effective tax rate, and a year's page leads with the federal and state
  returns together, with tabs for its forms and its documents.
- **Agent tools** for stock grants (`list_stock_grants`, `get_stock_grant`, `create_stock_grant`,
  `update_stock_grant`, `record_stock_vest`, `set_stock_grant_last_day`,
  `attach_stock_grant_document`, `delete_stock_grant`) and tax filings (`list_tax_filings`,
  `get_tax_filing`, `create_tax_filing`, `update_tax_filing`, `record_tax_return`,
  `list_tax_payment_candidates`, `record_tax_payment`, `mark_tax_form`,
  `remove_tax_form`, `attach_tax_filing_document`, `delete_tax_filing`).
- **Activity types for investment transactions.** Every transaction in an investment account now
  says what it is: a contribution, a rollover, a dividend, a fee, an exchange, and so on, each in
  one group (Money in, Money out, Earnings, Costs or Internal moves). Nuggets works it out from
  the bank's wording; correct one on the transaction, and use the answer for every row that says
  the same. When the bank has a sign wrong, the reports can count it the right way while the
  balance keeps the bank's. In a retirement account a transaction also has a **Source**, such as
  Pre-tax, Roth or Employer match. Settings → Activity types renames them and adds your own, and
  the transaction list has a filter for them.
- **The activity report** (Investments → Activity) adds up contributions, earnings, fees and moves
  across every investment account, by type, source, account and year, and checks your shares by
  source. The Costs page counts the fees among your transactions too, by account.
- **Import a 401(k)'s history.** The report's **Import** reads the history file of Fidelity
  NetBenefits, shows every row and whether the bank brought it in already, and saves only once
  you say so. An account that follows the bank's balance keeps its balance.
- **More tax types.** Besides a dividend, a transaction can be interest, a charitable gift or a
  property or vehicle tax, and the tax estimate adds them up on their own lines.
- **Help**, in the menu under your name, explains these fields and every choice in them.
- **Agent tools** for all of it (`list_activity_types`, `set_transaction_activity`,
  `get_investment_activity_report`, `import_investment_activity` and more), and a skill,
  `track-investment-activity`.
- **Dividends from your imported transactions.** Nuggets finds the dividends your brokerages send
  as ordinary deposits, even those named only for the fund, and pairs each reinvested one with the
  purchase it bought. **Investments › Tax** shows a year's dividends by account and by fund, asks
  about the few it isn't sure of, and takes each account's 1099-DIV when it comes. The tax estimate
  counts them for the taxable accounts, with the qualified part taxed at the lower rates: set how
  much of a fund's dividends are qualified, or it counts as none. A transaction in an investment
  account has a new **Tax type** (Dividend or Not for taxes) you can set yourself, and the
  Transactions page filters by it. A purchase made with a reinvested dividend no
  longer counts as spending in the reports or the weekly summary, unless you file it. The dividends CSV has the account and whether the
  dividend was reinvested. Agents get `get_dividend_year`,
  `set_transaction_tax_type`, `record_dividend_statement` and `delete_dividend_statement`.
- **Loans.** A new **Loans** page in the Planning menu shows each loan as a card with its own
  picture: how much is paid off, what is owed, the rate, the next payment and when it is paid
  off, with a link to the lender's website. Add one with an account and a bill you already have,
  or make both on the same form. What is owed is the account's balance, and the payment is the
  bill's monthly amount, so the loan follows both; the bill links to its loan on the Bills page,
  where a payment on top of the month's is listed as **Extra principal**.
- **See what a different payment does to a loan.** A loan's page draws its balance down to zero,
  as it is paid now and as you try it: more each month, a one-time payment, an extra one each
  year, or the payment that has it paid off by a date. Save up to three plans to compare;
  **Use this plan** makes its payment the bill's monthly amount. The page also has interest and
  principal by year, each payment split into its parts, milestones, how far ahead of the
  original schedule it is, whether a refinance would pay, and its documents.
- **Pay off faster.** One extra amount a month across every loan, highest rate first or smallest
  balance first, beside paying them as now.
- A loan can send a notification at a milestone, when it is paid off, and when its payment
  doesn't cover the interest. A retirement plan ends a loan's payments when the loan is paid
  off. Loans have a CSV export, and MCP tools to read them, try payments and keep them.
- **Documents.** A new **Documents** page in the Ledger menu lists every document uploaded, in
  folders you can make, nest and drag documents between. New ledgers start with Receipts,
  Paychecks, W2s, Bank Statements, Insurance, Bills, and Taxes holding Tax Returns, 1099s and
  W2s. Upload many at once (ten years of paystubs in one go), then put each on as many
  records as it belongs to: transactions, accounts, paychecks, W-2s, budget items, merchants,
  goals or holding events. Each of those pages has one shared drop zone that files a new
  upload in its kind's folder and can add a document already in the library. Deleting a record
  takes its links and leaves the document in the library. MCP tools list, read (a PDF's text,
  or an image), file and link documents, so an agent can match a pile of uploads to their
  records.

  **Upgrading:** each existing attachment becomes a document on the records it was on, outside
  any folder.
- **Tax documents are filed by year.** A form dropped on a W-2 goes in Taxes › 2025 › W2s, and one
  dropped on a tax year in that year's **1099s**, **5498s**, **W2s** or **Tax Returns**, by the
  form its file's name says. The folders are made when a file first needs them, and agents file
  the same way.

  **Upgrading:** documents in the old W2s, 1099s and Tax Returns folders that are on a W-2 or a tax
  year move to that year's folder (one on records of two years stays where it is). Each of the three is then removed if it is empty. One that still
  holds documents stays as an ordinary folder, which you can rename, move or delete.
- **The same file isn't stored twice.** Upload a file that is in Documents already, under any name,
  and Nuggets keeps the one it has: the page says so, and on a record's page that document is
  linked to the record. The upload answers mark such a document `already_in_library`.
- **Folders show the folders in them.** On the Documents page, a folder lists its folders above its
  documents: open one by its name, or drop documents or files on it. A folder's count now includes
  the documents in the folders under it.
- **Agents can tidy the document folders.** Two new MCP tools: `update_document_folder` renames or
  moves a folder, and `delete_empty_document_folder` (level 4) deletes one with nothing in it.
- **Documents on budget items.** A budget item's page has a Documents card: drop a receipt or a bill
  on it, pick one from Documents, and see the item's history, latest first. The documents on the
  item's transactions are listed there too, each with a link to its transaction; one on both the
  item and a transaction is listed once. Merging an item into another moves its documents too.
  A record's Documents card, of any kind, lists its first 10 files, with a button for the rest.
- **Each account and budget item has its own documents folder.** A file dropped on an account's
  page now goes in a new **Accounts** folder, in a folder for that account, named with its number's
  last four digits and its name (Accounts › ••1009 Everyday Checking) and made at its first upload.
  A budget item's go in a folder named after it in **Bills**. The page says where an upload will
  go, and you can still pick another folder. Rename or move one of these folders and its uploads
  keep going there. Documents already in Bank Statements or Bills stay there.
- **An account's documents have a tab of their own.** Every account's page now has tabs:
  **Transactions** and **Documents**, after **Holdings** on an investment account. The Documents tab
  looks and works like the Documents page, with folders, search, drag and drop and pages, and shows
  every document linked to the account, whichever folder it is in. Drop a file there and it is linked
  to the account. The long list beside the transactions is gone.
- **Folders start closed.** On the Documents page, and on an account's Documents tab, only the top
  folders show until you open one with its arrow. The tree opens to the folder you go to, and a
  closed folder opens when you hold a drag over it.
- **Statements links on accounts.** Save the page of the bank's site where an account's statements
  are downloaded (Edit account, **Statements page**), and a **Statements** button opens it in a
  new tab from the Accounts list and the account's page. The accounts export has it too.
- **How to download an account's statements.** Beside the Statements page, an account now keeps the
  steps on the bank's site, as long as they need to be, shown on the account's page. An agent reads
  both with `get_account` and records what it worked out with the new
  `set_account_statement_download` tool (access level 3).
- **Arrange the document folders.** Drag a folder by its row on the Documents page: drop it on
  another folder's top or bottom edge to put it above or below, on its middle to put it inside,
  or on **Not in a folder** to bring it to the top level. Each folder's menu also has **Move up**,
  **Move down** and **Move to the top level**. Folders keep the order you give them; a new one goes
  last.
- **Change a split without removing it.** In a transaction's split editor each split has
  **Change**, for its amount, budget item, category and tags; before, you removed it and added
  another. `POST /api/transactions/:uuid/split` and the `split_transaction` MCP tool take each
  split's `uuid`: one sent with it is changed in place and keeps what is left out.
- **A monthly bill can save up in an envelope.** A bill's Frequency has **Monthly, saved in an
  envelope**, for a bill whose amount changes, such as electricity: you budget the same amount
  every month, what a low bill leaves stays in the envelope, and a high bill takes from it. It
  shows the envelope's starting balance and target, as a bill due less often does, and makes no
  "too low" or "more than it needs" check of the monthly budget, which is yours to choose. Converting an
  expense to a bill offers it too, and an envelope converted to a monthly bill can stay an
  envelope. An existing monthly bill with history can't become one, since past months would
  show differently: make a new bill and archive the old one.
- **An agent can delete a transaction.** The MCP tool `delete_transaction` deletes one, as a
  transaction page's Delete does: its splits and the other side of a transfer, payment or savings
  move go with it, and a closed period refuses it. Only an MCP token at level 4 may. The tool tells the agent to delete only what you asked it to, that a
  transaction your bank sent comes back with the next sync while the bank still sends it, and to
  ask you which of two copies of one charge to keep.
- **An account's number, by its last four.** Wherever you pick or look at one account, its
  number shows as **••1009** (the account's Number field; only its last four characters, never
  the whole of it), so two cards of one bank read apart: the Accounts list, the account's page,
  Close-Out's zero-balance accounts and envelope account, the Budget page's envelope card, the
  account pickers (transfers and payments, the transaction filter, goals, rule conditions, data
  export, the bank connection page), Add transaction, Home's Add transaction menu, and a
  transaction's page. A name that already ends with those four ("Amex *1009") isn't repeated.
  Long lists where the account is a column (transaction tables, reports) are left as they were.
- **Search and filter the Budget page.** The list has a search box (an item's or its category's
  name) and views, as Tasks and Transactions do: **All**, **Over budget**, **Money left**, **Move
  money** (over budget and money left together, the two sides of a transfer), **Bills to pay** and
  **Not budgeted**. Under them, Status, Kind (Income, Monthly, Envelopes), Priority and Bills take
  several choices each; a view sets Status and Bills and leaves the search, Kind and Priority as
  they are, so Money left with Kind Monthly is the money left outside the envelopes. The count
  says how many items show and, filtered, what the shown expenses are over by and have left. A
  group's header says how many of its items show ("2 of 15") and totals those; the side panel
  stays the whole period's. A match in a folded group shows. The filters are in the address, so a
  link or a bookmark opens them, they stay as you step from month to month, and an item's edit
  page comes back to them. An item a change on the page takes out of the filters (money moved
  into one over budget) stays where it was, marked "No longer matches", until you choose other
  filters. The search finds archived items too.
- **W-2s.** Each household person's W-2 from each employer, per tax year, is kept as its boxes:
  wages (box 1), federal income tax (2), Social Security and Medicare wages and tax (3 to 6),
  tips (7, 8), dependent care benefits (10), nonqualified plans (11), box 13's checkboxes, the
  employer's EIN as printed (box b), and its repeating lines: each box 12 code and amount, each
  box 14 label and amount, and each printed line of boxes 15-20 (state or locality, wages and
  tax). The figures are as printed, never negative. A second W-2 from the same employer for the
  same year is recorded as a second one; a W-2c replaces the W-2's figures and marks it corrected,
  rather than adding a record. Attach the form or its W-2c as a paycheck's documents are
  attached: a PDF or an image from the page, and a Word or Excel file too through the API and
  the agent's tool. Never stored:
  the employee's Social Security number, name and address (the household person is the
  employee), and box 9. Paychecks has a **W-2s** tab: the list (by person, employer and tax
  year), each W-2 laid out as the form reads, with its documents, and a form to add or correct
  one. The MCP tools (`list_w2s`, `get_w2`, `create_w2`, `update_w2`, `delete_w2`,
  `attach_w2_document`) let an agent read W-2s in from their documents; recording one already
  there is refused with the uuid of the one there (`W2_ALREADY_RECORDED`), so an import run again
  changes it instead. Pay years (below) compare a year's W-2s with its paychecks.
- **Pay years.** A household person's pay for a tax year, made complete from their W-2s where
  paychecks are missing: for each employer, its W-2s' box 5 (Medicare wages) where the person has
  a W-2 from it for the year, else its paystubs' gross pay, added up as "Wages (W-2 box 5)", with
  the stubs' gross pay beside it. Each employer's W-2s are compared with its stubs box by box
  (wages, federal income tax, Social Security wages and tax, Medicare wages and tax, dependent
  care, box 12's elective deferrals, Roth deferrals and HSA, state and local income tax, and
  income or payroll tax of all kinds where the stubs file a tax under the broad "any kind"
  category), each with its difference: positive where the W-2 reports more than the stubs on file.
  Where an employer's stubs file some income or payroll tax under the broad category, its "all
  kinds" row is shown (even when it nets to zero) and speaks for that tax's kinds: their rows
  stay, with a note saying so, and only the "all kinds" row is checked. The stubs' side comes from the line items' paycheck categories:
  their tax treatment (pre-tax lines lower box 1, and boxes 3 and 5 but for 401(k) deferrals) and
  what they count as; box 3 is capped at the year's Social Security wage base. Checks list an
  employer with paychecks but no W-2, one whose W-2 shows no Medicare wages (box 5) beside stubs
  with pay (its pay reads 0), every box that differs, and the year's box 5 beside the person's
  Social Security statement's Medicare earnings. Any member closes a year once it has ended: its
  summary is saved as it stood, and its paychecks and W-2s are locked (creating, changing, moving
  or deleting one answers `PAY_YEAR_CLOSED`, naming the person and the year, as does a bulk
  import's row; linking deposits and attaching documents still work) until a ledger admin reopens
  it. A closed year shows its saved summary and what differs today: the rows a category's "counts
  as" moved since, and the checks that stand otherwise (the Social Security statement changed
  since, say); one whose saved summary can't be read shows today's figures, and says so in the
  list and on its page (`statement_unreadable`). A person with a closed pay year isn't deleted
  (`PERSON_HAS_CLOSED_PAY_YEARS`). In the app, Paychecks → Pay years lists each person's years;
  a year's page shows its pay, each employer's comparison box by box and the checks, each leading
  where it is fixed (a missing W-2 to Add W-2 for that person, year and employer), with Close, and
  Reopen for a ledger admin; the pages of a closed year's paychecks and W-2s say it is closed, link
  to it and turn off Edit and Delete. `/api/pay-years` lists, reads, closes and reopens them; the MCP
  tools `list_pay_years` and `get_pay_year` read them, and the paycheck and W-2 tools say what a
  closed year refuses.
- **An employer keeps its EIN** (the employer identification number its W-2s print in box b), so
  a W-2 is matched to its employer by tax ID when the payroll company's name differs. Settings →
  Employers shows it and takes it in the employer's dialog, with each employer's W-2 count. The
  employer tools read and take it (`list_employers`, `create_employer`), and the new
  `update_employer` sets it on an employer already there (one a paycheck import made, say), or
  renames one. An employer or a person with W-2s is kept, as one with paychecks is: archive the
  employer instead.
- **Edit several transactions at once.** Checking rows in a transaction list (Transactions,
  Tasks, an account's page, a tag's) shows **Edit** in the bar above them, in place of "Set
  budget item": it sets the budget period, the budget item or both of the checked rows in one
  save. Each field starts at "Keep as is", so only what you change is changed, and "No budget
  period" or "No budget item" clears one. It offers the open periods only. Rows of a closed
  period, and split transactions (whose budget items are on their splits), stay as they are, and
  the dialog says how many.
- **Categories on transactions, and a money flow by category.** Every transaction is in one
  category: one you pick, else the first category rule that matches (Settings → Category rules,
  the tag rules' engine), else its budget item's. Categories go four levels deep, and each
  top-level category says which side of the money flow it is on: Income, Expense or Other (left
  out, for transfers); any number can share one. Move a category, with everything under it, by
  dragging it or with Move to. An income category can say where its money goes (interest a goal's
  account earns, to that goal's saving), and the money flow shows it on both sides. The money-flow
  report opens on categories; tag namespaces and the budget method are still there. A category
  rule's page reviews the transactions it matches that are in another category or none (chosen
  by hand, given once by a one-way rule, an earlier rule's, or the rule is off) and puts the
  ones you check in its category, as your choice. The MCP tools set a transaction's category
  (`set_transaction_category`), a category's side and where its money goes, make category rules
  (`create_tag_rule` with `categoryUuid`), and review a rule's matches and put the ones you choose
  in its category (`review_category_rule`, `assign_category_rule_matches`).

- **Tag rules.** Settings → Tag rules gives tags automatically. A rule gives one tag to the
  transactions its conditions match: the account, merchant, budget item, category (a top-level
  category counts its subcategories), amount (money in, out or either, between bounds) and
  description (is, contains, starts or ends with, or a pattern), combined with All / Any groups,
  each condition with "is not". A rule for budget items tags the budget items themselves (their
  planned amounts, for the money-flow report's Planned view) and everything filed under them. A
  two-way rule (the default) keeps its tag in step: it comes off when the transaction stops
  matching; a one-way rule only adds it. Rules run whenever a transaction is saved, by the bank
  sync, an edit or anything else, and all of them run again when one changes; the editor shows
  what a rule would tag before you save it. Inside a report's tags the rules are tried in order
  and the first one's tag wins; a tag you put on by hand wins over them, and one you take off
  stays off. The budget item and merchant pages list the rules that name them, and the MCP
  tools can list, preview, add, change, reorder and delete rules.

- **Subcategories.** A budget category can have subcategories, one level deep (Home ›
  Utilities). Settings → Categories shows the tree, with each category's count of budget
  items: add a subcategory from a category's menu, put a category under another (or back at
  the top level) with Edit or **Move to…**. A subcategory goes under a top-level category only,
  and a category with subcategories stays top-level and can't be deleted until they are moved
  out or deleted. Names are unique among a category's subcategories, so "Other" can be under
  two of them. A budget item is in a category or a subcategory: the expense and bill pages pick
  one from a single searchable list of paths, and the item's page shows the path. The MCP
  category tools take `parentUuid`.
- **Essential or optional on bills.** The bill pages now say whether a bill is essential or
  optional, as the expense pages do, with a two-way switch that says what the retirement plan
  does with each.
- **Retirement → Spending by category.** The items are grouped by category and subcategory,
  "Uncategorized" last, each with its total a month today and at retirement (by each item's
  fate), essential and optional apart, and a total of all items. A whole category or
  subcategory can be selected for **Set fate…**.
- **Retirement → Accounts: a 401(k)'s money by source.** A workplace plan (a mixed account, or a
  traditional or Roth 401(k), 403(b) or the like) takes **after-tax contributions** beside its
  deferrals, and whether that money is **converted to Roth** (in the plan, or rolled to a Roth
  IRA: a mega backdoor Roth) or left after-tax. A mixed account's deferrals are two amounts,
  **pre-tax** and **Roth**, in place of an amount and its split (a percent of salary keeps the
  split). The owner's paychecks show last year's and this year's money by source, each with
  **Use these** to put it in the plan's amounts. `set_retirement_account_settings` takes
  `annual_after_tax_contribution` and `after_tax_to_roth`, and a contribution split of one part,
  each part with up to 6 decimals (so pre-tax and Roth amounts saved as a split read back to the
  cent).

- **Closing a month.** Monthly close-out ends with **Close** for the period: enabled once
  every step is done (nothing overspent and no transaction of the month waiting for review,
  every zero-balance account balanced, the envelope account reconciled) and the month's last
  day has passed, and otherwise disabled with the reasons under it. The server works the
  steps out and checks them again when the period is closed. A closed period is read-only,
  enforced by the server: its budget (planned amounts, money moved between items, the date of a
  starting balance) and its transactions (amount, date, type, status, description, merchant, budget
  item, period, review status, splits, transfers, deletion) answer 409
  `BUDGET_PERIOD_CLOSED`; notes, tags, attachments, annotations and the assignee still
  change. No transaction can be filed under a closed period, so the period pickers offer
  only open ones. An admin of the ledger reopens a period from Close-out or the Budget page,
  after a warning. A bank sync never fails over a closed month: a transaction of one comes
  in under no period and needing review, a transaction already in one still follows the
  bank's amount and status (and is put up for review when the amount changed), and Home
  warns of transactions that need review in a closed month. The MCP tools hand the refusal
  to the model, whose instructions say not to retry it; `list_budget_periods` takes
  `openOnly`. Settings → Budget periods shows which periods are closed.
  The transaction lists show a closed period's rows as locked: a padlock that names the
  period, the review circle and the quick actions for review, period and budget item turned
  off, and "Mark reviewed" and "Set budget item" for a selection applied to the other rows,
  saying how many were left. Assigning and tagging still take them. The list answers say
  which rows (`closed_period_name`). On a budget item's edit page the starting balance's date
  is turned off, with the reason, while its month is closed.
- **Months are closed in order, oldest first, and reopened newest first.** An envelope's
  balance runs on from month to month, so a change in an open month before a closed one would
  change the closed month's figures; now no open month ever comes before a closed one. Close
  is disabled while an earlier month is open, with the reason ("Close October 2026 first")
  and a link to that month's close-out (409 `EARLIER_PERIOD_OPEN`); Reopen is disabled while a
  later month is closed ("Reopen November 2026 first", 409 `LATER_PERIOD_CLOSED`); and a
  budget period can't be created before a closed one (409 `PERIOD_BEFORE_CLOSED`: reopen the
  later months first). Archived periods count in the order like any other. Settings → Budget
  periods says which month each one waits for.
- **Close all earlier months as they are.** A ledger that never closed a month doesn't have to
  repair every old one first: an admin of the ledger can close every ended, open month before
  a chosen one in one step, without their close-out checks, from Close-out or Settings →
  Budget periods, after a warning that says how many months it closes and what is skipped. Each
  is marked "Closed without checks" (`closed_unchecked`), is read-only like any closed month,
  and can be reopened, newest first. Closing a single month still makes every check.
- **A closed month's close-out is the one it was closed with.** Closing a month (either way)
  now saves its close-out statement: the checks, the period statement, the zero-balance
  accounts, the envelope reconciliation and the envelope savings transfer as they stood. A
  closed month's Close-out page shows that copy. Its account side used to be worked out again,
  so an unfiled transaction dated in the month, or an account made (or no longer) an envelope
  or zero-balance account, hidden or closed, changed a closed month's figures ("Balanced"
  became "No envelope account"). When today's figures differ, the page says what changed
  ("Since August 2026 closed, the envelope account's money through it has changed by $9.00")
  and offers **Show today's figures**. The Budget page's envelope comparison and Home's
  close-out count read the saved copy for a closed month too. Reopening a month deletes its
  copy, and closing it again saves a new one. Months closed before this release have no copy:
  their Close-out shows today's figures and says so. A month closed without its checks shows
  the ones that weren't finished muted, as "Not checked at close", not as problems beside
  "Closed".
- **Home's closed-month warning counts only what arrived after the month was closed**: a
  transaction a bank sync brought in for a closed month, or one in a closed month whose amount
  the bank changed, still unreviewed. Transactions that were already unreviewed when the month
  was closed (as after "close all earlier months") are not counted, and stay in the Tasks list
  as before.
- **A starting-balance change for a closed month is filed in the current open month.** When
  the month an envelope's starting balance is in (or a month after it) is closed, changing
  the starting balance no longer touches it: the difference is recorded as a correction in
  the current open month (the one today falls in, after every closed month), so the closed
  months, and every month before the correction, keep their figures and the envelope's
  balance from that month on is what the change makes it. The edit page says so by the field
  before saving, and after ("June 2026 is closed, so the correction of $150.00 was filed in
  December 2026."); the API answer carries it as `starting_balance_correction`. With no open
  period to take it, the change is refused (409 `NO_OPEN_BUDGET_PERIOD`).

### Changed

- **Close-out shows the bank's balance.** Each zero-balance account's line has the balance its
  bank last sent and the day it is from ("bank balance $245.60 as of Dec 27"), in place of its
  balance in Nuggets, which mostly repeated the period's figure beside it. An account that isn't
  connected to a bank still shows its current balance, and a closed month its balance at the close.
- **A large holding of one stock now swings by itself in the retirement simulation.** When one
  company's stock is 5% or more of a plan's savings, its price moves on top of the market's, by as
  much as its own past prices did. A plan that leans on one stock will usually hold in fewer
  markets than it said before. Turn it off under Market risk on the plan's Assumptions tab.
- Paycheck categories named for RSUs count as stock vest pay: the retirement plan leaves them out
  of a job's pay, since vests come from the stock grants. Change it on the category.
- The MCP server speaks the 2026-07-28 version of the protocol, and the older ones as before.
- **Each request asks the database less before it starts.** Signing a request in reads the
  user, the ledger the session has open and whether they are a deployment admin with the
  session (or the MCP token) itself, and checking ledger access is one query. A ledger
  request made six round trips to the database for this (five with an MCP token) and now
  makes two. An MCP token's "last used" time
  is saved at most once a minute, so a burst of tool calls writes it once; the MCP access page
  shows it by the day.
- **A debt's chart shows what's owed.** On a credit card's, loan's or mortgage's page, the
  12-month chart was the balance, below zero, so paying the debt down made the line climb.
  It is now "Owed, last 12 months": paying down brings the line down toward $0, and the
  summary, the data table and the tooltip say "$141.65 owed" (or "$20.00 credit" for one paid
  past zero). It is drawn in a colour of its own, calm rather than red: the brand's wine (a
  mauve in dark mode), or under the Radix theme plum (brown beside a plum, purple, pink or
  violet accent). Other accounts' charts are unchanged.
- **A paycheck category's taxes and FSA contributions say their kind**, as a W-2 reports them
  apart: federal, state or local income tax; Social Security, Medicare, or state disability or
  paid leave; a health or dependent care FSA, so pay years (above) compare a year's stubs with its
  W-2s box by box. Each ledger's default categories (Federal
  income tax, Social Security, Medicare, …) moved to their kind, where they still counted as the
  broad value they were seeded with. A category you made, or a default you pointed elsewhere, keeps
  what it had: "Income tax (any kind)", "Payroll tax (any kind)" and "FSA contribution (any kind)"
  stay, for a tax or FSA of another kind or one whose kind you don't know. The "counts as" choice
  lists them under headings (Income taxes, Payroll taxes, …). A new paycheck starts with the
  category that counts as federal income tax, else income tax of any kind, else state, else local.
  The retirement plan reads none of these, so nothing in it changes.
- **The automatic tags are tag rules now.** A merchant's or budget item's auto tag and a budget
  item's report tags (the money-flow report's namespaces) became rules, report tags first, then
  merchants, then budget items. A transaction now gets both its merchant's and its budget item's
  tag (before, the merchant's won), and its budget item's report tag too. A transaction has one
  tag of each report, as a budget item does: tagging it by hand with another tag of the report
  replaces the one there, and one request can't put two of one report's tags on it. The Report
  tags card and the auto-tag fields are gone from the pages,
  and `set_budget_item_namespace_tag` from the MCP tools.
- **The money-flow report of a tag namespace reads the saved tags and counts every
  transaction**, filed under a budget item or not, by its sign: each tag's money is netted (a
  refund lowers what it spent) and stands on the side it is on, money in on the left and money
  out on the right; untagged money goes on its own side; and a **Saved** (or **From savings**)
  block makes both sides add up. **Planned** counts the budget items' planned amounts (over a
  range of days, the budget months wholly inside it). The Effective measure, which mixed plans
  and spending, is gone: a namespace that used it shows Actual.

- **A category's priority is gone** (free text that nothing read): from Settings → Categories,
  the API and the MCP tools. A budget item's own Essential or Optional is the one the retirement
  plan reads.
- **A budget item's kind can't change once it has been used.** Whether an item is income or
  an expense, its type (monthly, envelope, goal) and whether it rolls over decide how every
  month's figures are worked out, so changing one restated past months. The change is now
  refused (409 `BUDGET_ITEM_DEFINITION_LOCKED`) once the item has history: a transaction
  filed under it, money moved into or out of it or a starting balance, a planned amount in
  more than one month or in a month that is over or closed, or a goal that counts it. An
  item with only the plan of the month it was made in can still be corrected. Make a new
  budget item for the new way and archive the old one. The edit pages and the convert dialogs
  disable those choices with the reason (the items' answers carry `definition_locked`), and
  the `update_budget_item` MCP tool says so. This replaces the narrower rule (and code
  `ROLLOVER_LOCKED`) that fixed only the rollover of an item with money in an earlier period.

- **A budget item can only be merged into one of the same kind.** Merging moves an item's
  transactions and budget history under the other item, where they are counted that item's
  way, so merging a monthly item into an envelope turned its past months' leftovers into the
  envelope's balance, and the like. A merge of two items that differ in income or expense, in
  type, or in whether they roll over is now always refused (409 `BUDGET_ITEM_KIND_MISMATCH`,
  naming both items and how they differ), whether or not either has history. The "Archive or
  delete" dialog offers only items of the same kind to merge into, and says so when there
  is none. Income into an expense was refused before as a 400.

- Settings → Database Backup keeps a **record of backups**: every run, failures included, what
  started it, the file it made, and when it was last verified (in the web app or with the
  restore command's `--verify`), by whom. Each listed backup shows its last verify, and the
  page says so when no backup has been verified in 90 days. The health check's "last
  automatic backup failed" now survives a restart. A record is deleted by the daily retention
  job a year after its file is gone.
- Each GitHub Release's description lists what changed in it: its section of this changelog,
  then the pull requests merged since the release before it. A release made before this has
  only a link to the changelog: run **Rewrite release notes** from the Actions tab on `main`,
  with its tag, to add the list (the rest of its description and its attached compose file stay
  as they are).
- A bank transaction is linked to one entered by hand of the same amount dated up to 7 days
  before it; it was 4. A transfer entered the day it is sent can post five business days later,
  over a weekend, and was added beside the manual entry instead of being linked to it. An entry
  dated after the bank's transaction is still linked only up to 4 days after it, so next week's
  payment of the same amount, entered early, isn't taken for this week's; and a balance
  adjustment the sync booked, only up to 4 days either side, so an unrelated bank transaction
  of its amount a week later doesn't take it over.
- A bank transaction is no longer linked to a part of a split transaction, or to a side of a
  move between budget periods. Neither is ever at the bank, and either link left the bank's
  transaction out of the balance.
- **Money flow by tag counts a budget period's report by period.** A report of one budget
  period counts the transactions filed under that period (a split under its own), as the Budget
  page counts them, so a closed month's report can't change; it used to count every transaction
  dated in the month, wherever it was filed. A report over a range of days still counts by
  date. Opened from the budget method's view, a tag namespace now shows that period's report
  (`?budget_period=`), and picking a day switches it to dates. The page says which it is
  ("Transactions filed under November 2026", "Transactions dated Nov 1 – Nov 14, 2026"), and
  the answer's `period` carries `basis` and `budget_period_name`. A period's report also keeps
  a goal paused or completed since.
- **A closed month's Budget page lists what it had when it was closed.** A budget item or goal
  made after a month was closed, or an archived one restored after, no longer gets a row in
  that month (it showed there as $0.00 and raised the month's item count); it gets one in each
  open month, and in a closed month when that month is reopened. An archived envelope stays on
  a month's list where it carried a balance through it, though it had no event of its own
  there: archiving it once emptied took that balance out of the month's list and totals.
- **The starting balance date allows exactly what the server does.** The edit pages disabled
  the date whenever the starting balance's month was closed. Now the item's usage answer says
  which changes are allowed (`starting_balance_date`): clearing the date always (it leaves the
  starting balance where it is), any date while the envelope has no starting balance yet, and
  otherwise the days with no closed month between them and the starting balance. The calendar
  offers only those days and says why; the field is disabled only when no date can be set, and
  its clear button stays. Clearing the date on the edit pages now clears it (it was left as it
  was). A date and a starting balance set in one save put the starting balance in the new
  date's month (as a correction when that one is closed), where the two used to be refused.

### Fixed

- **Splits left to review no longer block a close-out out of sight.** A month could refuse to
  close over a split's part that needed review while Tasks and Home showed nothing left. Marking a
  split transaction reviewed now marks its parts that need review with it (a flagged part stays
  flagged). A part still waiting once its transaction isn't is a task of its own, on Tasks,
  Home, the reminders and an agent's `list_tasks`, shown as "Part of Amazon, $74.48". The
  transaction's page says which parts need review and marks each one reviewed, and Close-out's
  "3 transactions to review" opens exactly those. Parts left behind before this show up on Tasks;
  nothing is marked for you. One whose split has a part in a closed month is locked, as
  before, until an admin reopens that month.
- **Phone and browser notifications stay on after signing out and in again.** Signing out turned
  them off for the device, and signing in left them off without saying so. They come back when
  the same person signs in there again; someone else on the device still gets none.
- **Notifications work in Chrome Beta, Dev and Canary.** Nuggets refused their push address, and
  the profile then showed notifications as on for a device it had no record of. A device it
  can't save when you turn them on now stays off.
- Changing a bill's first due date or how often it is due no longer leaves its old due dates
  behind, where the Bills page showed the bill twice and the old date turned overdue. An unpaid
  due date still ahead that isn't on the new schedule goes, those left by an earlier change
  included. One already past stays, since it may be a payment you missed: when you save, the
  bill's page asks whether to skip it. The API answers them as `unpaid_due_dates`.
- A link to a section of another page (Help's tax types, say) opens at that section. It opened at
  the top of the page.
- A document attached to several things at once (a transaction and a merchant, budget item or
  goal, say) stays on the others when one of them is deleted. Deleting the transaction, or the
  account whose opening balance or trade it was on, deleted it for all of them. One attached
  only to what is deleted still goes with it.
- Editing a transaction's splits keeps the ones you don't remove, with everything on them: the
  bill one paid stays paid, a paycheck keeps its deposit, and notes, attachments and tags stay.
  Every split was deleted and made again, so a change of one amount lost all but the tags and
  hand-picked categories. When a split is removed, or the transaction unsplit, its notes,
  attachments and paycheck link move to the transaction. If it paid a bill, the page names the
  bill, which would lose the payment, and asks first. The API refuses it (409
  `SPLIT_PAYS_BILL`) until the request says so: `unlink_bills: true`, or `unlinkBills` in the
  MCP tool.
- With `UPLOADS_DIR` set, attachments (receipts, paystubs, W-2s) were still stored in
  `uploads` beside the app, while backups and restores used the directory it names: backups held
  no attachments, and those a restore put back weren't found. Attachments now follow the
  setting too. The compose files leave it unset, where nothing changes.

  **Upgrading:** this concerns you only if you set `UPLOADS_DIR` yourself. The simplest is to
  remove it, after moving any files in the directory it names into `/app/uploads`. To keep it,
  the directory must be on a mounted volume the container's user can write to (the compose
  files mount one at `/app/uploads` only), or attachments are lost when the container is
  recreated; move the files from `/app/uploads` there before starting the new version. Then
  make a backup: earlier ones hold no attachments.
- Deleting a transaction (or splitting it again, or deleting an account) left its attachments'
  files in the uploads directory, where nothing named or removed them. The daily cleanup now
  removes an attachment file no record names, a day or more after it was written, those left
  from before included. **If you restore the database by hand, restore the uploads directory
  with it**, before starting the server: a file the database doesn't name is removed. Restoring
  a backup, in the app or with the restore command, does both; if one is cut short
  while it replaces the data, restore again.
- The retirement plan held all of a 401(k)'s money from the member to the deferral limit
  (402(g)), so after-tax money past it was cut, and a plan of a mega backdoor Roth paid in far
  less than it should. After-tax money is now held only to the plan's yearly limit (415(c)),
  with the employer's money and the deferrals but their catch-up, and is cut first. The
  catch-up is left out of that limit only as far as it is used: deferrals under the regular
  limit used to leave room for it all.
- A deployment admin's edit of an account (and creating one, and first-run setup) refuses a
  name, icon, colour, email or password sent as anything but text (a list, a number) with a
  400. An edit used to store an empty name and answer 200.
- Close-Out's envelope reconciliation, and the Budget page's Envelope Comparison, compare a
  month's envelopes with the envelope account's money through that month, counted as the
  envelopes are: what is filed under that month or an earlier one, and what is filed under none
  (the opening balance among them) and dated by its last day. Both used the account's balance
  today for every month, so a past month showed a variance of everything that had moved since.
  Both say which month the figure is through; for the current month it can differ from the
  account's balance today, by what is dated later in the month or filed under another.
  `GET /api/budgets/periods/:uuid/envelope-balance` answers it.

## 3.1.0 (2026-11-13)

### Security

- OneDrive's app registration (client ID, secret and redirect URI) is no longer read from
  the stack's environment: it comes only from Settings → Database Backup, where it is stored
  encrypted. The compose files and env templates no longer offer `ONEDRIVE_CLIENT_ID`,
  `ONEDRIVE_CLIENT_SECRET` or `ONEDRIVE_REDIRECT_URI`, and the development-only
  `ENCRYPTION_KEY` is gone too (OneDrive's tokens are sealed with the data encryption key,
  which `npm run setup` makes). The form starts the redirect URI on `CLIENT_URL` (else
  `DOMAIN_URL`) with `/api/onedrive/callback`.

  **Upgrading:** if your stack set any of the `ONEDRIVE_*` variables, open Settings →
  Database Backup. If OneDrive shows as not set up, enter the same three values there: its
  sign-in carries on, and the backups already copied to it stay. Until then scheduled
  backups aren't copied to OneDrive, and each one logs a warning saying so. Then delete the
  `ONEDRIVE_*` and `ENCRYPTION_KEY` variables from your stack or `.env`.
- minimatch 11 and glob 14, which fix two moderate advisories: minimatch could be made to
  build huge numbers of patterns from one glob (a denial of service), and glob kept walking
  the filesystem after its AbortSignal had cancelled it. An old dependency override held
  every package but one at minimatch 9; overrides now raise only the affected versions,
  minimatch to 11 and glob to 14. The server never matches a glob: only ESLint and mjml's
  command-line tool do.
- Production reads secrets only from their Docker secret files, and refuses to start with
  one set in the environment: `DB_PASSWORD`, `APP_DB_PASSWORD`, `JWT_SECRET`,
  `SESSION_SECRET` or `CSRF_SECRET`. The error names the variable and the file it belongs in.
  Production always reads the files now, whatever `USE_DOCKER_SECRETS` says, and the
  `restore`, `rewrap-secrets`, `setup-token` and `migrate-images-to-db` commands refuse a
  variable too. Development and the tests still take the variables (a file, when there is
  one, wins).
- `MIGRATION_DB_PASSWORD`, `BACKUP_DB_PASSWORD` and `BACKUP_DB_USER` are gone. The database
  owner signs in with `db_password`, the password Postgres gave it, for migrations, backups
  and restores alike: a second owner password could only repeat it. A separate backup role
  served one case, an external Postgres whose owner isn't a superuser: restoring a backup
  now needs the owner to be one (grant it for the restore there). Production refuses to start
  while one of the three reaches the backend: 3.0.0's compose files pass `BACKUP_DB_USER`
  through, the new ones don't pass it at all.

  **Upgrading:** nothing to do with the provided compose files, which pass no secret in the
  environment. If your stack or `.env` sets one of the five secret variables, put its value
  in the secret file named after it (`jwt_secret` for `JWT_SECRET`) and remove the variable.
  If it sets `MIGRATION_DB_PASSWORD`, `BACKUP_DB_PASSWORD` or `BACKUP_DB_USER`, remove it
  (`db_password` must hold the owner's password, as it does with the provided compose files).
  The server won't start until you do, except for a `BACKUP_DB_USER` that the new compose
  files no longer pass, which is ignored (backups run as the owner).

### Changed

- The main menu is reordered: Home, Budgets, Tasks, Close-Out, Goals, Bills, Accounts,
  Transactions, Agent Activity, Tags, Investments, then Reports, set apart. Dashboard is now
  **Home** and Activity **Agent Activity** in the menu, and Investments carries a small
  **Beta** tag.
- A budget period with transactions can no longer be deleted, which left its transactions
  without a period. **Settings → Budget Periods** offers to archive it instead: an archived
  period leaves the period pickers (the Budget and Close-Out pages, a transaction's period,
  the filters, transfers and exports), and its transactions, budget and every envelope balance
  stay as they are. The page hides archived periods until **Show archived** is pressed, and
  restores one with a click. A period with no transactions is still deleted, with its budget.
  A picker still shows the period it holds, archived or not (a transaction's period, the
  period a link opens).

  The API refuses such a delete with 409 `BUDGET_PERIOD_HAS_TRANSACTIONS` (with
  `transaction_count`), and its answer no longer has `transactions_unassociated`. Periods carry
  `archived_at`; `POST /api/budget-periods/:uuid/archive` and `…/restore` set and clear it. The
  database migration that adds the column runs when the server starts.

### Fixed

- Creating a budget period from the Budget page's **Create Period** now takes in that month's
  transactions that have no period yet, as **Settings → Budget Periods → Add** always has.
  Before, the month's existing transactions stayed outside the new period. When one of them is
  being changed at that moment, the dialog now says so (nothing was saved, try again) instead
  of a generic failure.
- A new budget period, made either way, no longer takes in a transaction a member took out of a
  period (for instance one moved to another month's period and then taken out of it), as the
  bank sync already didn't. As with the bank sync, a transaction that last left its own month's
  period goes back in when that period has been deleted and the month's period is made again;
  that includes the transactions a delete took out of their period before such a delete was
  refused (see Changed).

## 3.0.0 (2026-11-12)

The first public release.

### Security

- Passkey sign-in refuses a credential id longer than any can be before it reads it. A long
  run of `=` in one held the server for seconds per request.

### Fixed

- The plain-text part of notification emails reads as the email does: apostrophes, `=` and
  © come out as characters, not codes, Outlook-only markup no longer leaves a stray "96",
  and the button's and the unsubscribe link's addresses are in it.
- A screen reader reads the menu's Activity link with its count as "Activity, 2 new"; it
  read "Activity , 2 new", with a pause before the comma.

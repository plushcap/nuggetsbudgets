import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ACCOUNT_TYPE_LABELS, vocabularyLabel, assetType, plural, capitalize } from '@nuggets/shared';
import { Badge, Box, Button, Flex, Grid, Link as TextLink, Text } from '@radix-ui/themes';
import { type Account } from '../services/api';
import { useAccountsQuery } from '../hooks/queries/accounts';
import { useCurrentNetWorthQuery } from '../hooks/queries/networth';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import StatBand, { Stat } from '../components/StatBand';
import SectionCard from '../components/SectionCard';
import AttentionList, { type AttentionItem } from '../components/AttentionList';
import InstitutionLogo from '../components/institutions/InstitutionLogo';
import StretchedLink, { ABOVE_STRETCHED_LINK } from '../components/StretchedLink';
import ExternalSiteLink from '../components/ExternalSiteLink';
import AccountConnectionPill, {
  BANK_CONNECTION_PATH,
  CONNECTION_LABEL,
  CONNECTION_TONE,
  accountConnectionHealth,
} from '../components/AccountConnectionPill';
import { Money } from '../components/LedgerMoneyFormat';
import { eyebrowText } from '../components/Eyebrow';
import { accountNumberTail, withAccountNumber } from '../utils/accountNumber';
import { ROOMY_GAP, cx, scaled } from '../components/templateStyles';
import { TONE_TEXT } from '../components/displayTones';
import { ownImageSrc } from '../utils/safeUrls';
import { centsOf, centsToAmount, toCents } from '../utils/currency';
import { bankTotalIncludesHoldings } from '../utils/accountBankComparison';
import { formatInstantDate, MEDIUM_DATE } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';

/** The class net worth gives an account, and the order the page lists the two in. */
type AccountClass = 'Asset' | 'Liability';
const CLASSES: readonly {
  accountClass: AccountClass;
  label: string;
  counted: string;
}[] = [
  { accountClass: 'Asset', label: 'Assets', counted: 'counted as assets' },
  {
    accountClass: 'Liability',
    label: 'Liabilities',
    counted: 'counted as liabilities',
  },
];

/** A group's name on the page, and the order the groups come in; one the list doesn't know follows them by name. */
const GROUP_TITLES: Record<string, string> = {
  cash: 'Cash and bank',
  investments: 'Investments',
  credit_cards: 'Credit cards',
  loans: 'Loans',
  other: 'Other accounts',
};
const GROUP_ORDER = Object.keys(GROUP_TITLES);

/** An account's group as the page keys it: none is "other", and the older spelling "credit cards" is the one group. */
const groupOf = (account: Account): string => {
  const group = account.account_group || 'other';
  return group === 'credit cards' ? 'credit_cards' : group;
};

const groupTitle = (group: string): string => GROUP_TITLES[group] ?? capitalize(group);

const groupRank = (group: string): number => {
  const at = GROUP_ORDER.indexOf(group);
  return at === -1 ? GROUP_ORDER.length : at;
};

interface AccountSection {
  group: string;
  accounts: Account[];
}

/**
 * The accounts of one class, by group, in the page's order. The class is the one net worth
 * gives it: the net_worth_accounts view counts an account as a liability only when
 * accounts.type is 'Liability'; one saved with none (NULL, or a legacy '') is an asset there,
 * whatever its kind, so it is listed with the assets here too.
 */
const sectionsOf = (accounts: readonly Account[], accountClass: AccountClass): AccountSection[] => {
  const groups = new Map<string, Account[]>();
  for (const account of accounts) {
    const itsClass: AccountClass = account.type === assetType.enum.Liability ? 'Liability' : 'Asset';
    if (itsClass !== accountClass) continue;
    const group = groupOf(account);
    groups.set(group, [...(groups.get(group) ?? []), account]);
  }
  return [...groups.entries()]
    .map(([group, list]) => ({ group, accounts: list }))
    .sort((a, b) => groupRank(a.group) - groupRank(b.group) || a.group.localeCompare(b.group));
};

/**
 * A total over any unavailable balance is unavailable too (null). Added in whole cents: as
 * floats, -0.10 - 0.20 + 0.30 is -5.6e-17, a red $0.00.
 */
const sumBalances = (list: readonly Account[]): number | null =>
  list.some((account) => account.calculated_balance == null)
    ? null
    : centsToAmount(list.reduce((sum, account) => sum + centsOf(account.calculated_balance), 0));

/** A figure, or "Unavailable" when it couldn't be computed: never $0. Red below zero, by its cents. */
const Balance: React.FC<{ amount: number | null }> = ({ amount }) =>
  amount === null ? <Text color="gray">Unavailable</Text> : <Money amount={amount} tone="negative" />;

/** The day an instant fell on, "Nov 13"; with its year when that isn't this one. */
const shortDay = (instant: string): string => {
  const sameYear = new Date(instant).getFullYear() === new Date().getFullYear();
  return formatInstantDate(instant, undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
};

/** The row's columns: a phone stacks the bank's figure under the name; from `lg` the connection has a column of its own. */
const ROW_COLUMNS = {
  initial: `${scaled(36)} minmax(0, 1fr) auto`,
  sm: `${scaled(36)} minmax(0, 1fr) ${scaled(150)} ${scaled(190)}`,
  lg: `${scaled(36)} minmax(0, 1fr) ${scaled(110)} ${scaled(150)} ${scaled(190)}`,
};
const ROW_AREAS = {
  initial: '"tile name nuggets" ". status status" ". bank bank"',
  sm: '"tile name nuggets bank" "tile status nuggets bank"',
  lg: '"tile name status nuggets bank"',
};

/**
 * One account: its tile, its name (the row's link) over its institution and kind, its
 * connection, then its balance in Nuggets beside the bank's, which says whether the two agree.
 */
const AccountRow: React.FC<{ account: Account }> = ({ account }) => {
  const health = accountConnectionHealth(account);
  const troubled = health !== null && health.status !== 'connected';
  // Its own picture, when it is one the app serves.
  const accountImage = ownImageSrc(account.account_image);

  const nuggets = account.calculated_balance ?? null;
  const bank = account.import_balance ?? null;
  // A broker's total is securities plus cash and Nuggets' balance the cash alone: not compared here.
  const withHoldings = bankTotalIncludesHoldings(account);
  // Off by their cents, when both are known.
  const offByCents = bank === null || nuggets === null || withHoldings ? null : Math.abs(toCents(bank) - toCents(nuggets));
  const off = offByCents !== null && offByCents > 0;
  const available = account.import_available_balance ?? null;
  // The bank's available figure where it says something its balance doesn't.
  const showAvailable = bank !== null && available !== null && toCents(available) !== 0 && toCents(available) !== toCents(bank);
  const bankTone = off ? TONE_TEXT.amber : TONE_TEXT.gray;
  const bankDay = account.import_balance_date ? `Bank, ${shortDay(account.import_balance_date)}` : 'Bank';

  const about = [
    account.institution_name,
    vocabularyLabel(ACCOUNT_TYPE_LABELS, account.account_type),
    accountNumberTail(account.account_number),
    account.is_envelope_account && 'envelope',
    account.exclude_account_balance && 'not in net worth',
  ].filter(Boolean);

  return (
    <Grid asChild columns={ROW_COLUMNS} areas={ROW_AREAS} gapX="14px" align="center" px="20px" py="13px" position="relative">
      <li className="row-hover border-b border-[var(--hairline-soft)] last:border-b-0">
        <Flex gridArea="tile" align="center">
          {accountImage ? (
            <Box asChild width={scaled(36)} height={scaled(36)} flexShrink="0">
              <img
                src={accountImage}
                alt=""
                className="rounded-[var(--radius-3)] border border-[var(--hairline)] object-cover"
              />
            </Box>
          ) : (
            // No picture of its own: its institution's logo, else the institution's (or its own) monogram.
            <InstitutionLogo name={account.institution_name || account.name} image={account.institution_image} side={scaled(36)} />
          )}
        </Flex>

        <Flex gridArea="name" direction="column" minWidth="0">
          <Flex align="center" gapX="2" gapY="2px" wrap="wrap" minWidth="0">
            <Text size="2" weight="medium" className="[overflow-wrap:anywhere]" asChild>
              <StretchedLink to={`/accounts/${account.uuid}`}>{account.name}</StretchedLink>
            </Text>
            {account.hide_account && <Badge color="gray">Hidden</Badge>}
            {account.close_account && <Badge color="gray">Closed</Badge>}
            <ExternalSiteLink small url={account.statements_url} label="Statements" describedAs={`${account.name}: statements`} className={ABOVE_STRETCHED_LINK} />
          </Flex>
          <Text as="span" color="gray" className="note-text [overflow-wrap:anywhere]">
            {about.join(' · ')}
          </Text>
        </Flex>

        {/* A healthy connection has its column from `lg`; a troubled one shows at every width. */}
        <Box gridArea="status" display={{ initial: troubled ? 'block' : 'none', lg: 'block' }} mt={{ initial: '1', lg: '0' }}>
          <AccountConnectionPill account={account} />
        </Box>

        <Flex gridArea="nuggets" direction="column" align="end">
          <Text size="2" weight="bold" className="whitespace-nowrap">
            <Balance amount={nuggets} />
          </Text>
          <Text size="1" color="gray" className="whitespace-nowrap">
            In Nuggets
          </Text>
        </Flex>

        {/* The bank's figure: a column beside Nuggets' from `sm`; on a phone one line under the row, read from the right. */}
        <Flex
          gridArea="bank"
          display={{ initial: bank === null ? 'none' : 'flex', sm: 'flex' }}
          direction={{ initial: 'row-reverse', sm: 'column' }}
          align={{ initial: 'baseline', sm: 'end' }}
          justify="start"
          wrap={{ initial: 'wrap', sm: 'nowrap' }}
          gapX="2"
          mt={{ initial: '1', sm: '0' }}
        >
          {bank === null ? (
            <>
              <Text size="2" weight="medium" color="gray">
                —
              </Text>
              <Text size="1" color="gray" className="whitespace-nowrap">
                No bank balance
              </Text>
            </>
          ) : (
            <>
              <Text size="2" weight="medium" className={cx('whitespace-nowrap', bankTone)}>
                <Money amount={bank} />
              </Text>
              {/* In its column a note too long for it (an older year, a large difference) breaks rather than run out of the card. */}
              <Text size="1" align="right" wrap={{ initial: 'nowrap', sm: 'wrap' }} className={bankTone}>
                {bankDay}
                {withHoldings && ' · with holdings'}
                {offByCents !== null && ' · '}
                {offByCents !== null &&
                  (off ? (
                    <>
                      off by <Money amount={centsToAmount(offByCents)} />
                    </>
                  ) : (
                    'matches'
                  ))}
              </Text>
              {showAvailable && (
                <Text size="1" color="gray" className="whitespace-nowrap">
                  <Money amount={available} /> available
                </Text>
              )}
            </>
          )}
        </Flex>
      </li>
    </Grid>
  );
};

/** A summary figure, or null (Unavailable) when net worth couldn't be loaded. */
const summaryAmount = (value: unknown): number | null => {
  const amount = typeof value === 'string' ? parseFloat(value) : value;
  return typeof amount === 'number' && Number.isFinite(amount) ? amount : null;
};

const AccountsPage: React.FC = () => {
  const [showHiddenAccounts, setShowHiddenAccounts] = useState(false);
  // `?institution=<uuid>` (the Institutions page's account counts lead here) lists one institution's accounts.
  const [searchParams] = useSearchParams();
  const institutionUuid = searchParams.get('institution');
  // The page shows its own error state below, so suppress the global error toast.
  const {
    data: allAccounts = EMPTY_LIST,
    isLoading: loading,
    error,
    refetch,
    isRefetching,
  } = useAccountsQuery(showHiddenAccounts, {
    // The one toggle lists the closed accounts with the hidden ones: no other page lists a
    // closed account, so without them here it could be reopened only from a saved link.
    closed: showHiddenAccounts,
    meta: { suppressErrorToast: true },
  });
  // The summary is today's net worth from the server's one definition, not a
  // sum over this list: the list leaves out closed accounts and can show hidden ones,
  // and which accounts count (not hidden or excluded, in dollars) and how a
  // liability's pre-signed balance counts are the server's to say.
  const netWorthQuery = useCurrentNetWorthQuery({
    meta: { suppressErrorToast: true },
  });

  if (error) {
    return (
      <LoadError
        title="Accounts didn't load"
        message="The server couldn't be reached, or it failed. Your accounts are unchanged."
        error={error}
        onRetry={() => void refetch()}
        retrying={isRefetching}
      />
    );
  }

  const accounts = institutionUuid ? allAccounts.filter((account) => account.institution_uuid === institutionUuid) : allAccounts;
  const institutionName = institutionUuid ? accounts[0]?.institution_name || 'this institution' : null;

  const currentNetWorth = netWorthQuery.data?.current_net_worth;
  const summary = (amount: number | null) => (netWorthQuery.isPending ? '…' : <Balance amount={amount} />);
  // Net worth counts a liability as minus its pre-signed balance, so what is owed arrives above
  // zero: shown as the accounts below show it, below zero, and assets and liabilities add up
  // to net worth.
  const owed = summaryAmount(currentNetWorth?.total_liabilities);
  const liabilities = owed === null ? null : centsToAmount(-toCents(owed));

  const classes = CLASSES.map((entry) => ({
    ...entry,
    sections: sectionsOf(accounts, entry.accountClass),
  })).filter((entry) => entry.sections.length > 0);
  // A group both classes have (a card saved without a class beside the real cards) is two
  // sections of one name: each then says which class counts it.
  const groupCounts = new Map<string, number>();
  for (const entry of classes) for (const section of entry.sections) groupCounts.set(section.group, (groupCounts.get(section.group) ?? 0) + 1);

  // Connections that need someone, first: each leads to the Bank connection page.
  const problems: AttentionItem[] = accounts.flatMap((account) => {
    const health = accountConnectionHealth(account);
    if (!health || health.status === 'connected') return [];
    return [
      {
        key: account.uuid,
        to: BANK_CONNECTION_PATH,
        tone: CONNECTION_TONE[health.status],
        label: withAccountNumber(account.name, account.account_number),
        detail: eyebrowText(account.institution_name, health.reason),
        value: health.needsReconnect ? 'Reconnect' : CONNECTION_LABEL[health.status],
        valueTone: CONNECTION_TONE[health.status],
      },
    ];
  });

  // The latest moment a bank's balance is of, among the accounts that have one.
  const lastReported = accounts.reduce<string | null>((latest, account) => {
    if (account.import_balance == null || !account.import_balance_date) return latest;
    return latest === null || new Date(account.import_balance_date).getTime() > new Date(latest).getTime() ? account.import_balance_date : latest;
  }, null);
  // A line in every state, the loading one included, so the header keeps its height (and its
  // buttons their place) when the list arrives.
  const subtitle = lastReported
    ? `Balances in Nuggets beside the banks’ own, last reported ${formatInstantDate(lastReported, undefined, MEDIUM_DATE)}.`
    : 'Balances from the transactions recorded in Nuggets.';

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText(
          'Ledger',
          !loading &&
            (showHiddenAccounts
              ? `${plural(accounts.length, 'account', 'accounts')}, hidden and closed included`
              : plural(accounts.length, 'active account', 'active accounts'))
        )}
        title="Accounts"
        subtitle={subtitle}
        actions={
          <>
            <Button size="3" variant="soft" color="gray" aria-pressed={showHiddenAccounts} onClick={() => setShowHiddenAccounts((shown) => !shown)}>
              {showHiddenAccounts ? 'Hide hidden and closed' : 'Show hidden and closed'}
            </Button>
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to="/transfertransaction" state={{ from: '/accounts' }}>
                Transfer
              </Link>
            </Button>
            <Button size="3" asChild>
              <Link to="/accounts/add">Add account</Link>
            </Button>
          </>
        }
      />

      <PageStack roomy>
        {/* The summary is its own query: it stays up while the list loads (the first time, or with the hidden ones). */}
        <StatBand surface="card" label="Net worth">
          <Stat label="Assets" value={summary(summaryAmount(currentNetWorth?.total_assets))} />
          <Stat label="Liabilities" value={summary(liabilities)} />
          {/* Shown in capitals; written as the browser journeys read it. */}
          <Stat label="Net Worth" value={summary(summaryAmount(currentNetWorth?.net_worth))} emphasis />
        </StatBand>

        {loading ? (
          <PageLoader label="Loading accounts…" />
        ) : (
          <>
            {problems.length > 0 && (
              <SectionCard label="Connection problems" accent={problems.some((problem) => problem.tone === 'red') ? 'red' : 'amber'}>
                <AttentionList items={problems} />
              </SectionCard>
            )}

            {institutionName && (
              <Notice>
                {accounts.length > 0 ? `Only the accounts at ${institutionName} are listed; the figures above are the whole ledger’s. ` : ''}
                <TextLink asChild underline="always">
                  <Link to="/accounts">Show all accounts</Link>
                </TextLink>
              </Notice>
            )}

            {classes.length === 0 && institutionUuid ? (
              <EmptyState
                title="No accounts at this institution"
                description={showHiddenAccounts ? 'None of the ledger’s accounts is held there.' : 'None of the accounts shown is held there; a hidden or closed one may be.'}
              />
            ) : classes.length === 0 ? (
              <EmptyState
                title="No accounts yet"
                description="Add the family’s first account to start tracking its balance."
                action={
                  <Button asChild>
                    <Link to="/accounts/add">Add the first account</Link>
                  </Button>
                }
              />
            ) : (
              classes.map(({ accountClass, label, counted, sections }) => (
                <Flex key={accountClass} direction="column" gap={ROOMY_GAP} minWidth="0" role="group" aria-label={label}>
                  {sections.map((section) => (
                    <SectionCard
                      key={section.group}
                      title={groupTitle(section.group)}
                      count={eyebrowText(
                        plural(section.accounts.length, 'account', 'accounts'),
                        (groupCounts.get(section.group) ?? 0) > 1 && counted
                      )}
                      headerTone="subtle"
                      aside={
                        <Text size="3" weight="bold">
                          <Balance amount={sumBalances(section.accounts)} />
                        </Text>
                      }
                    >
                      <Box asChild m="0" p="0">
                        <ul className="list-none">
                          {section.accounts.map((account) => (
                            <AccountRow key={account.id} account={account} />
                          ))}
                        </ul>
                      </Box>
                    </SectionCard>
                  ))}
                </Flex>
              ))
            )}
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default AccountsPage;

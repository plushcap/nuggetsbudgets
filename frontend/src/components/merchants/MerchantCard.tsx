import React from 'react';
import { DropdownMenu, Flex, IconButton, Link, Text } from '@radix-ui/themes';
import { ExternalLink, MoreHorizontal } from 'lucide-react';
import type { Merchant } from '../../services/api';
import LinkCard from '../LinkCard';
import { ABOVE_STRETCHED_LINK } from '../StretchedLink';
import { SMALL_TEXT, cx } from '../templateStyles';
import { websiteHref } from '../../utils/safeUrls';
import MerchantThumbnail from './MerchantThumbnail';
import { merchantCounts } from './merchantListView';

interface MerchantCardProps {
  merchant: Merchant;
  /** The merchant's page: the card's link. */
  viewPath: string;
  // Each callback takes the merchant, so the list can pass stable (useCallback) handlers
  // and React.memo skips the cards whose merchant didn't change.
  onEdit: (merchant: Merchant) => void;
  onManageRules: (merchant: Merchant) => void;
  onDelete: (merchant: Merchant) => void;
  onMerge: (merchant: Merchant) => void;
}

/** A website as a card names it: its host, without "www.". */
const hostOf = (href: string): string => {
  try {
    return new URL(href).hostname.replace(/^www\./, '');
  } catch {
    return href;
  }
};

/**
 * A merchant in the list: its logo and name (the card's link, to its page), how many
 * transactions and matching rules it has, a "No rules" badge while it has none, its website,
 * and a menu with what else the list does to it (edit, rules, merge, delete).
 */
const MerchantCard: React.FC<MerchantCardProps> = React.memo(({ merchant, viewPath, onEdit, onManageRules, onDelete, onMerge }) => {
  const website = websiteHref(merchant.merchant_website);
  return (
    <LinkCard
      to={viewPath}
      title={merchant.name}
      media={<MerchantThumbnail merchant={merchant} />}
      description={merchantCounts(merchant)}
      {...((merchant.rule_count ?? 0) === 0 ? { badge: 'No rules' } : {})}
    >
      <Flex align="center" justify="between" gap="3" mt="auto" minWidth="0">
        {website ? (
          <Link
            href={website}
            target="_blank"
            rel="noopener noreferrer"
            color="gray"
            underline="hover"
            className={cx(SMALL_TEXT, ABOVE_STRETCHED_LINK, 'inline-flex items-center gap-1 min-w-0')}
          >
            <span className="truncate">{hostOf(website)}</span>
            <ExternalLink size={12} aria-hidden="true" className="shrink-0" />
          </Link>
        ) : (
          <Text color="gray" truncate className={SMALL_TEXT}>
            {merchant.merchant_website ?? ''}
          </Text>
        )}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            <IconButton variant="ghost" color="gray" aria-label={`More for ${merchant.name}`} className={cx(ABOVE_STRETCHED_LINK, 'shrink-0')}>
              <MoreHorizontal size={16} aria-hidden="true" />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <DropdownMenu.Item onSelect={() => onEdit(merchant)}>Edit</DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => onManageRules(merchant)}>Matching rules</DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => onMerge(merchant)}>Merge into another…</DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Item color="red" onSelect={() => onDelete(merchant)}>
              Delete…
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </Flex>
    </LinkCard>
  );
});
MerchantCard.displayName = 'MerchantCard';

export default MerchantCard;

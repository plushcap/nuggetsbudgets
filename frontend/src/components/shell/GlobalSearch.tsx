import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TextField } from '@radix-ui/themes';
import { Search } from 'lucide-react';
import { SEARCH_PARAM, SEARCH_ROUTE } from '../navigation';
import { confirmLeave } from '../../hooks/useLeaveGuard';

/**
 * The header's "Search the ledger": Enter opens the Transactions page with the words as its
 * search (the `search` it reads from its address), where the filters take over. The shell
 * leaves it out on a page that has its own search box.
 */
const GlobalSearch: React.FC = () => {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const words = query.trim();
    if (!words) return;
    // Through the page's unsaved-changes guard, when it has one (useLeaveGuard).
    confirmLeave(`${SEARCH_ROUTE}?${new URLSearchParams({ [SEARCH_PARAM]: words }).toString()}`, navigate);
    setQuery('');
  };

  return (
    <form role="search" className="shell-search-form" onSubmit={submit}>
      <TextField.Root
        className="shell-search"
        type="search"
        size="2"
        placeholder="Search the ledger"
        aria-label="Search the ledger"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      >
        <TextField.Slot>
          <Search size={14} aria-hidden="true" />
        </TextField.Slot>
      </TextField.Root>
    </form>
  );
};

export default GlobalSearch;

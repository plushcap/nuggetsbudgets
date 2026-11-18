/** The edit account page's tabs, as its address names them (`?tab=`); Details is the plain address. */
export type AccountEditTab = 'details' | 'bank' | 'investments' | 'taxes';

/** The edit account page, on one of its tabs. */
export const accountEditPath = (uuid: string, tab: AccountEditTab = 'details'): string =>
  `/accounts/edit/${encodeURIComponent(uuid)}${tab === 'details' ? '' : `?tab=${tab}`}`;

/** Where an account's tax and retirement facts are edited: the edit page's "Taxes & retirement" tab. */
export const accountFactsPath = (uuid: string): string => accountEditPath(uuid, 'taxes');

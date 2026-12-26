import React from 'react';
import { TAX_ESTIMATE_NOT_MODELLED, type TaxFilingDetail } from '@nuggets/shared';
import { returnOf } from '../../utils/taxFilings';
import { ledgerMoney } from '../LedgerMoneyFormat';
import Notice, { NoticeLink } from '../Notice';

/**
 * What to know before leaning on a year's estimate: a vest whose withholding falls short, a likely
 * underpayment penalty, a state with no rate, and rules of an earlier year. Once the federal
 * return is filed only the rules' year still matters.
 */
const EstimateNotices: React.FC<{ detail: TaxFilingDetail; editPath: string }> = ({ detail, editPath }) => {
  const { estimate, filing, returns } = detail;
  if (!estimate) return null;
  const filed = returnOf(returns, 'federal')?.status === 'filed';
  const { vests } = estimate;
  const worst = estimate.with_vests ?? estimate.without_vests;
  const { underpayment } = worst;
  const federalOld = estimate.federal_rules_year !== filing.tax_year;
  const stateOld = estimate.state_rules_year !== null && estimate.state_rules_year !== filing.tax_year;
  const oldRules = [
    ...(federalOld ? [`${estimate.federal_rules_year}’s federal rules`] : []),
    ...(stateOld ? [`${estimate.state_rules_year}’s ${filing.state} rules`] : []),
  ].join(' and ');
  return (
    <>
      {!filed && vests && vests.federal_gap > 0 && (
        <Notice tone="warn" title={`Vests to come may leave you ${ledgerMoney(vests.federal_gap)} short`}>
          {`${vests.count === 1 ? 'The vest' : `The ${vests.count} vests`} still to come add about ${ledgerMoney(vests.federal_tax)} of federal tax, but only about ${ledgerMoney(vests.federal_withheld)} is usually withheld from them.`}
        </Notice>
      )}
      {!filed && vests && vests.unpriced > 0 && (
        <Notice tone="info">{`${vests.unpriced === 1 ? 'A vest isn’t' : `${vests.unpriced} vests aren’t`} counted, because the stock has no price yet.`}</Notice>
      )}
      {!filed && underpayment.status === 'short' && underpayment.needed !== null && (
        <Notice tone="warn" title="You may owe an underpayment penalty">
          {`To avoid one, about ${ledgerMoney(underpayment.needed / 100)} should be withheld or paid during the year. It stands at ${ledgerMoney(underpayment.paid / 100)}.`}
        </Notice>
      )}
      {!filed && underpayment.status === 'unknown' && (
        <Notice tone="info" actions={<NoticeLink to={editPath}>Enter last year’s figures</NoticeLink>}>
          Enter last year’s total tax and adjusted gross income to check for an underpayment penalty.
        </Notice>
      )}
      {filing.state !== null && worst.state.method === 'none' && (
        <Notice tone="info" actions={<NoticeLink to={editPath}>Enter a rate</NoticeLink>}>
          {`Nuggets doesn’t have ${filing.state}’s tax rules, so its tax isn’t estimated until you enter a rate.`}
        </Notice>
      )}
      <Notice tone="neutral">
        {`An estimate, not a tax return.${oldRules ? ` It uses ${oldRules}: ${filing.tax_year}’s aren’t in Nuggets yet.` : ''} ${estimate.state_notes ? `${estimate.state_notes} ` : ''}${TAX_ESTIMATE_NOT_MODELLED}`}
      </Notice>
    </>
  );
};

export default EstimateNotices;

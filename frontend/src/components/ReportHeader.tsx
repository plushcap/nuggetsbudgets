import React from 'react';
import type { LucideIcon } from 'lucide-react';
import PageHeader from './PageHeader';

interface ReportHeaderProps {
  /** No longer drawn: the redesigned header has no icon. Kept so the reports that pass one still compile. */
  icon?: LucideIcon;
  title: string;
  description: string;
  /**
   * The small capitals above the title: "Insights" unless the report says more
   * ("Insights · Net worth"; `eyebrowText` joins the parts).
   */
  eyebrow?: React.ReactNode;
  showBackButton?: boolean;
  /** The actions on the right: "Export CSV". */
  actions?: React.ReactNode;
  /** Content under the title: the tabs to the other reports, a range picker. */
  children?: React.ReactNode;
}

/** A report's header, in the same language as PageHeader, which draws it; its way back is the Reports page. */
const ReportHeader: React.FC<ReportHeaderProps> = ({ title, description, eyebrow = 'Insights', showBackButton = true, actions, children }) => (
  <PageHeader
    title={title}
    eyebrow={eyebrow}
    subtitle={description}
    backLabel="Back to reports"
    {...(showBackButton ? { backPath: '/reports' } : {})}
    actions={actions}
  >
    {children}
  </PageHeader>
);

export default ReportHeader;

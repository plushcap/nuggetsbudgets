import React, { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { useMerchantQuery, useMerchantRulesQuery } from '../hooks/queries';
import { useMerchantRuleEditor } from '../hooks/useMerchantRuleEditor';
import ConfirmationDialog from '../components/ConfirmationDialog';
import DetailLayout from '../components/DetailLayout';
import EmptyState from '../components/EmptyState';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import MerchantRuleForm from '../components/merchants/MerchantRuleForm';
import MerchantRuleList from '../components/merchants/MerchantRuleList';
import MerchantRuleSampleTest from '../components/merchants/MerchantRuleSampleTest';
import MerchantRuleSuggestions from '../components/merchants/MerchantRuleSuggestions';
import MerchantRuleTestSection from '../components/merchants/MerchantRuleTestSection';
import { merchantPaths } from '../components/merchants/merchantFields';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { EMPTY_LIST } from '../utils/emptyList';

/**
 * A merchant's matching rules: add, edit and delete them, rules suggested from its imports
 * without a merchant, try a bank description against them, and find the transactions they
 * match that aren't the merchant's yet.
 */
const MerchantRulesPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const { data: merchant = null, isError } = useMerchantQuery(uuid);
  const { data: rules = EMPTY_LIST, isLoading: loading } = useMerchantRulesQuery(uuid);
  const editor = useMerchantRuleEditor(merchant);

  useBreadcrumb(merchant ? [{ label: merchant.name, to: merchantPaths.view(merchant) }] : [], 'Rules');

  // Back to the list if the merchant can't be loaded.
  useEffect(() => {
    if (isError) {
      toast.error('Failed to load merchant rules');
      navigate(merchantPaths.list);
    }
  }, [isError, navigate]);

  if (loading) {
    return (
      <PageContainer>
        <PageLoader label="Loading rules…" />
      </PageContainer>
    );
  }

  if (!merchant) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow="Settings · Merchant" title="Merchant not found" backPath={merchantPaths.list} />
        <EmptyState
          title="Merchant not found"
          description="The merchant you're looking for could not be found."
          action={
            <Button variant="soft" color="gray" asChild>
              <Link to={merchantPaths.list}>Return to merchants</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow="Settings · Merchant"
        title={`Rules for ${merchant.name}`}
        subtitle="Bank descriptions that should become this merchant."
        backPath={merchantPaths.view(merchant)}
        primaryAction={{ label: 'Add rule', onClick: editor.openNew }}
      />

      <DetailLayout side={<MerchantRuleSampleTest merchant={merchant} rules={rules} />}>
        <MerchantRuleList rules={rules} onAdd={editor.openNew} onEdit={editor.startEdit} onDelete={(rule) => void editor.deleteRule(rule)} />
        <MerchantRuleSuggestions merchant={merchant} onEdit={editor.openWith} />
        {rules.length > 0 && <MerchantRuleTestSection merchant={merchant} />}
      </DetailLayout>

      <MerchantRuleForm
        open={editor.formOpen}
        form={editor.form}
        editing={editor.editingRule !== null}
        onSave={editor.save}
        onClose={editor.closeForm}
        saving={editor.saving}
      />
      <ConfirmationDialog {...editor.confirmationProps} />
    </PageContainer>
  );
};

export default MerchantRulesPage;

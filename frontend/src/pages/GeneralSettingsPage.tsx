import React, { useMemo } from 'react';
import { DEFAULT_LOCALE, MONEY_LOCALES, formatMoney, ledgerCurrencies, supportedMoneyLocale } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { Button, Text, TextField, Select } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { type SystemSetting } from '../services/api';
import { isSessionExpiredError, toLedgerWording } from '../services/api/base';
import { useGeneralSettingsQuery, useAvailableTimezonesQuery, useUpdateGeneralSettingsMutation } from '../hooks/queries/settings';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField, ToggleField } from '../components/FormSection';
import Notice from '../components/Notice';
import ThemeSettings, { ThemeResetButton } from '../components/ThemeSettings';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import { LEDGER_NEGATIVE_STYLE } from '../components/LedgerMoneyFormat';
import { SMALL_TEXT } from '../components/templateStyles';
import { useSeededState } from '../hooks/useSeededState';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer, { PageStack } from '../components/PageContainer';

/** The ledger's money settings, shown in their own section rather than under Other settings. */
const MONEY_KEYS = ['application_currency', 'application_locale'];
const SECTION_KEYS = ['application_timezone', ...MONEY_KEYS];

/** A name for each currency code and locale, in English as the rest of the page is; the code itself where Intl has none. */
const displayName = (type: 'currency' | 'language', code: string): string => {
  try {
    return new Intl.DisplayNames(['en'], { type }).of(code) ?? code;
  } catch {
    return code;
  }
};

/** `options`, with `value` first when it is set and not one of them (one set through the API). */
const withStored = (options: readonly string[], value: string): string[] =>
  !value || options.includes(value) ? [...options] : [value, ...options];

const header = <SettingsPageHeader eyebrow="Settings · This ledger" title="General" subtitle="Time, money and how Nuggets looks." />;

const GeneralSettingsPage: React.FC = () => {
  const { data: settingsData, isLoading: settingsLoading, isError, error, refetch, isFetching } = useGeneralSettingsQuery();
  const { data: timezones = EMPTY_LIST, isLoading: tzLoading } = useAvailableTimezonesQuery();
  const settings = settingsData ?? EMPTY_LIST;
  const loading = settingsLoading || tzLoading;
  const updateSettingsMutation = useUpdateGeneralSettingsMutation();
  const saving = updateSettingsMutation.isPending;
  // The editable form, set from the settings each time they load.
  const [formData, setFormData] = useSeededState<Record<string, string>>((current) => {
    if (!settingsData) return current ?? {};
    const initialData: Record<string, string> = {};
    settingsData.forEach(setting => {
      initialData[setting.setting_key] = setting.setting_value ?? '';
    });
    return initialData;
  }, [settingsData]);

  const handleSave = async () => {
    try {
      await updateSettingsMutation.mutateAsync(formData);
      toast.success('General settings updated successfully');
    } catch (error) {
      logger.error({ err: error }, 'Failed to save general settings');
      if (isSessionExpiredError(error)) return;
      // A refusal (e.g. a zone that isn't one) says why; anything else stays general.
      const status = (error as { status?: unknown } | null)?.status;
      const refused = typeof status === 'number' && status >= 400 && status < 500 && error instanceof Error && error.message;
      toast.error(refused ? `Not saved: ${error.message}` : 'Failed to save general settings');
    }
  };

  // Only currencies with cents: the ledger keeps its amounts to two decimals.
  const currencies = useMemo(() => ledgerCurrencies(), []);

  const handleInputChange = (key: string, value: string) => {
    setFormData(prev => ({
      ...prev,
      [key]: value
    }));
  };

  const renderSettingField = (setting: SystemSetting) => {
    const { setting_key, setting_type, description } = setting;
    const value = formData[setting_key] || '';

    if (setting_key === 'application_currency' || setting_key === 'application_locale') {
      const currency = setting_key === 'application_currency';
      const id = currency ? 'application-currency' : 'application-locale';
      const options = currency ? withStored(currencies, value) : withStored(MONEY_LOCALES, value);
      return (
        <FormField
          key={setting_key}
          label={currency ? 'Currency' : 'Number format'}
          htmlFor={id}
          hint={currency ? 'The currency every amount in this ledger is in.' : 'Where the separators and the currency sign go.'}
        >
          <Select.Root size="3" value={value} onValueChange={(newValue) => handleInputChange(setting_key, newValue)}>
            <Select.Trigger id={id} placeholder={currency ? 'Select a currency…' : 'Select a number format…'} />
            <Select.Content>
              {options.map((option) => (
                <Select.Item key={option} value={option}>
                  {currency
                    ? `${option} – ${displayName('currency', option)}`
                    : `${displayName('language', option)} (${formatMoney(1234.56, { currency: formData.application_currency, locale: option })})`}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </FormField>
      );
    }

    if (setting_key === 'application_timezone') {
      // A saved zone that isn't in the list (one the upgrade seeded, say) still shows.
      const zoneOptions = !value || timezones.some((tz) => tz.value === value)
        ? timezones
        : [{ value, label: value, offset: '' }, ...timezones];
      return (
        <FormField
          key={setting_key}
          label="Ledger time zone"
          htmlFor="application-timezone"
          hint="“Today” for this ledger’s budgets, bills, goals and reports follows this zone, wherever the server runs. Transactions already in the ledger keep their dates."
        >
          <Select.Root
            size="3"
            value={value}
            onValueChange={(newValue) => handleInputChange(setting_key, newValue)}
          >
            <Select.Trigger id="application-timezone" placeholder="Select a time zone…" />
            <Select.Content>
              {zoneOptions.map((tz) => (
                <Select.Item key={tz.value} value={tz.value}>
                  {tz.offset ? `${tz.label} (${tz.offset})` : tz.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </FormField>
      );
    }

    // A setting this page has no control of its own for: named by its description.
    const label = description ? toLedgerWording(description) : setting_key;
    switch (setting_type) {
      case 'boolean':
        return (
          <ToggleField
            key={setting_key}
            id={`setting-${setting_key}`}
            label={label}
            checked={value === 'true'}
            onCheckedChange={(checked) => handleInputChange(setting_key, checked ? 'true' : 'false')}
          />
        );

      case 'integer':
        return (
          <FormField key={setting_key} label={label} htmlFor={`setting-${setting_key}`}>
            <TextField.Root
              id={`setting-${setting_key}`}
              type="number"
              value={value}
              onChange={(e) => handleInputChange(setting_key, e.target.value)}
              size="3"
            />
          </FormField>
        );

      default:
        return (
          <FormField key={setting_key} label={label} htmlFor={`setting-${setting_key}`}>
            <TextField.Root
              id={`setting-${setting_key}`}
              type="text"
              value={value}
              onChange={(e) => handleInputChange(setting_key, e.target.value)}
              size="3"
            />
          </FormField>
        );
    }
  };

  if (loading) {
    return (
      <PageContainer width="form">
        {header}
        <PageLoader label="Loading settings…" />
      </PageContainer>
    );
  }

  if (isError) {
    return (
      <PageContainer width="form">
        <LoadError
          title="The general settings didn't load"
          message="This ledger's time zone and money format didn't load. Nothing has changed; try again."
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </PageContainer>
    );
  }

  const zoneSettings = settings.filter((setting) => setting.setting_key === 'application_timezone');
  const moneySettings = settings.filter((setting) => MONEY_KEYS.includes(setting.setting_key));
  const otherSettings = settings.filter((setting) => !SECTION_KEYS.includes(setting.setting_key));
  const locale = formData.application_locale;

  return (
    <PageContainer width="form">
      {header}
      <PageStack>
        {zoneSettings.length > 0 && (
          <SettingsSection title="Date and time">
            <FormSection>{zoneSettings.map(renderSettingField)}</FormSection>
          </SettingsSection>
        )}

        {/* Money: the ledger's currency and number format */}
        {moneySettings.length > 0 && (
          <SettingsSection title="Money">
            <FormSection>{moneySettings.map(renderSettingField)}</FormSection>
            <Text as="p" color="gray" className={SMALL_TEXT} aria-live="polite">
              Amounts show as {formatMoney(1234.56, { currency: formData.application_currency, locale })}, and{' '}
              {formatMoney(-1234.56, { currency: formData.application_currency, locale, negative: LEDGER_NEGATIVE_STYLE })} below zero,
              for everyone in this ledger.
            </Text>
            {locale && supportedMoneyLocale(locale) !== locale && (
              // A browser without that locale would write amounts in its own language: formatMoney
              // shows them in en-US instead, the same on every such browser.
              <Notice tone="warn">
                This browser can&apos;t write numbers the {displayName('language', locale)} way, so it
                shows this ledger&apos;s amounts as {DEFAULT_LOCALE} does.
              </Notice>
            )}
          </SettingsSection>
        )}

        {/* Anything else the server lists under General */}
        {otherSettings.length > 0 && (
          <SettingsSection title="Other settings">
            <FormSection>{otherSettings.map(renderSettingField)}</FormSection>
          </SettingsSection>
        )}

        {/* The theme applies as it is chosen, on this device; Save stores the ledger's settings above. */}
        <SettingsSection
          title="Appearance"
          description="How Nuggets looks on this device. Changes apply at once and need no saving."
          actions={
            <>
              <ThemeResetButton />
              <Button size="3" onClick={() => void handleSave()} disabled={saving} loading={saving}>
                Save
              </Button>
            </>
          }
        >
          <ThemeSettings bare />
        </SettingsSection>
      </PageStack>
    </PageContainer>
  );
};

export default GeneralSettingsPage;

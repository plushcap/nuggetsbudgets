import React, { useId } from 'react';
import { Flex, Box, Select, Button, SegmentedControl } from '@radix-ui/themes';
import FormSection, { FormField } from './FormSection';
import SettingsSection from './SettingsSection';
import {
  useTheme,
  type AppearanceChoice,
  type AccentColor,
  type GrayColor,
  type ThemeBrand,
  type ThemeRadius,
  type PanelBackground,
  type Scaling,
} from '../contexts/ThemeContext';
import { capitalize } from '@nuggets/shared';

const ACCENTS: AccentColor[] = [
  'tomato', 'red', 'ruby', 'crimson', 'pink', 'plum', 'purple', 'violet', 'iris',
  'indigo', 'blue', 'cyan', 'teal', 'jade', 'green', 'grass', 'orange', 'brown',
  'sky', 'mint', 'lime', 'yellow', 'amber', 'gold', 'bronze', 'gray',
];
const GRAYS: GrayColor[] = ['auto', 'gray', 'mauve', 'slate', 'sage', 'olive', 'sand'];
const BRANDS: ThemeBrand[] = ['nuggets', 'radix'];
const MODES: AppearanceChoice[] = ['light', 'dark', 'system'];
const RADII: ThemeRadius[] = ['none', 'small', 'medium', 'large', 'full'];
const PANELS: PanelBackground[] = ['solid', 'translucent'];
const SCALINGS: Scaling[] = ['90%', '95%', '100%', '105%', '110%'];

/** Swatch preview for an accent color (data-driven color, inline style is required). */
const Swatch: React.FC<{ color: string }> = ({ color }) => (
  <Box
    as="span"
    aria-hidden
    display="inline-block"
    width="12px"
    height="12px"
    flexShrink="0"
    className="rounded-full"
    style={{
      // lint:guard colour: a swatch of each accent the picker offers.
      backgroundColor: `var(--${color}-9)`,
    }}
  />
);

/** What the Appearance section says under its heading. */
const APPEARANCE_DESCRIPTION = 'How Nuggets looks on this device. Changes apply at once and need no saving.';

/**
 * "Reset to defaults": back to the Nuggets theme, the system's mode, medium corners and 100%.
 * For the foot of the section a page draws around `<ThemeSettings bare />`.
 */
export const ThemeResetButton: React.FC = () => {
  const { resetThemePrefs } = useTheme();
  return (
    <Button type="button" size="3" variant="soft" color="gray" onClick={resetThemePrefs}>
      Reset to defaults
    </Button>
  );
};

interface ThemeSettingsProps {
  /**
   * Only the controls, without the section, its "Appearance" heading and its reset button: for
   * a page that draws the section around them itself (with a `ThemeResetButton` at its foot).
   */
  bare?: boolean;
}

/**
 * Runtime theme picker. Drives the Radix <Theme> via ThemeContext — every change
 * applies live and persists on this device. Mounted on the General settings page.
 *
 * The theme is "Nuggets" (the brand: navy and gold on warm paper, the default) or "Radix"
 * (Radix's own scales). Mode, corner radius and scaling apply to both; the accent, gray and
 * panel pickers are the Radix theme's, and show only while it is chosen.
 */
const ThemeSettings: React.FC<ThemeSettingsProps> = ({ bare = false }) => {
  const fieldId = useId();
  const {
    prefs,
    appearanceChoice,
    setAppearanceChoice,
    setBrand,
    setAccentColor,
    setGrayColor,
    setRadius,
    setPanelBackground,
    setScaling,
  } = useTheme();
  const radix = prefs.brand === 'radix';

  const controls = (
    <FormSection>
      <FormField
        label="Theme"
        htmlFor={`${fieldId}-brand`}
        labelId={`${fieldId}-brand-label`}
        span="full"
        hint={radix ? 'Radix: the plain theme, with an accent and a gray of your choosing.' : 'Nuggets: navy and gold on warm paper.'}
      >
        <Flex>
          <SegmentedControl.Root
            size="3"
            aria-labelledby={`${fieldId}-brand-label`}
            value={prefs.brand}
            onValueChange={(v) => setBrand(v as ThemeBrand)}
          >
            {BRANDS.map((brand) => (
              <SegmentedControl.Item key={brand} value={brand}>
                {capitalize(brand)}
              </SegmentedControl.Item>
            ))}
          </SegmentedControl.Root>
        </Flex>
      </FormField>

      <FormField label="Mode" htmlFor={`${fieldId}-appearance`} labelId={`${fieldId}-appearance-label`} span="full">
        <Flex>
          <SegmentedControl.Root
            size="3"
            aria-labelledby={`${fieldId}-appearance-label`}
            value={appearanceChoice}
            onValueChange={(v) => setAppearanceChoice(v as AppearanceChoice)}
          >
            {MODES.map((mode) => (
              <SegmentedControl.Item key={mode} value={mode}>
                {capitalize(mode)}
              </SegmentedControl.Item>
            ))}
          </SegmentedControl.Root>
        </Flex>
      </FormField>

      <FormField label="Corner radius" htmlFor={`${fieldId}-radius`}>
        <Select.Root size="3" value={prefs.radius} onValueChange={(v) => setRadius(v as ThemeRadius)}>
          <Select.Trigger id={`${fieldId}-radius`} />
          <Select.Content>
            {RADII.map((r) => (
              <Select.Item key={r} value={r}>
                {capitalize(r)}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FormField>

      <FormField label="Scaling" htmlFor={`${fieldId}-scaling`}>
        <Select.Root size="3" value={prefs.scaling} onValueChange={(v) => setScaling(v as Scaling)}>
          <Select.Trigger id={`${fieldId}-scaling`} />
          <Select.Content>
            {SCALINGS.map((s) => (
              <Select.Item key={s} value={s}>
                {s}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FormField>

      {/* The Radix theme's own pickers: the Nuggets brand has its gold, its gray and solid panels. */}
      {radix && (
        <>
          <FormField label="Accent colour" htmlFor={`${fieldId}-accent`}>
            <Select.Root size="3" value={prefs.accentColor} onValueChange={(v) => setAccentColor(v as AccentColor)}>
              <Select.Trigger id={`${fieldId}-accent`} />
              <Select.Content>
                {ACCENTS.map((c) => (
                  <Select.Item key={c} value={c}>
                    <Flex align="center" gap="2">
                      <Swatch color={c} />
                      {capitalize(c)}
                    </Flex>
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FormField>

          <FormField label="Gray tone" htmlFor={`${fieldId}-gray`}>
            <Select.Root size="3" value={prefs.grayColor} onValueChange={(v) => setGrayColor(v as GrayColor)}>
              <Select.Trigger id={`${fieldId}-gray`} />
              <Select.Content>
                {GRAYS.map((c) => (
                  <Select.Item key={c} value={c}>
                    {capitalize(c)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FormField>

          <FormField label="Panel background" htmlFor={`${fieldId}-panel`}>
            <Select.Root size="3" value={prefs.panelBackground} onValueChange={(v) => setPanelBackground(v as PanelBackground)}>
              <Select.Trigger id={`${fieldId}-panel`} />
              <Select.Content>
                {PANELS.map((p) => (
                  <Select.Item key={p} value={p}>
                    {capitalize(p)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FormField>
        </>
      )}
    </FormSection>
  );

  if (bare) return controls;

  return (
    <SettingsSection title="Appearance" description={APPEARANCE_DESCRIPTION} actions={<ThemeResetButton />}>
      {controls}
    </SettingsSection>
  );
};

export default ThemeSettings;

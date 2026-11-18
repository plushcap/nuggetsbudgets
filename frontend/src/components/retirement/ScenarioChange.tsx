import React from 'react';
import { Badge, Button, Flex, Text } from '@radix-ui/themes';
import { overriddenGroupLeads, type RetirementRowOrigin, type ScenarioRowKind } from '@nuggets/shared';
import { SMALL_TEXT } from '../templateStyles';
import { fieldLabel } from './retirementFieldLabel';

interface ScenarioChangeProps {
  /** Where the row came from; only a scenario's own row is marked. */
  source: RetirementRowOrigin;
  /** Whether the plan shown is a scenario. */
  isScenario: boolean;
  /** What the row is, for the buttons' names ("Use base for Sam"). */
  what: string;
  /** The row's kind and the fields it changes, to say which; without them only the badge shows. */
  kind?: ScenarioRowKind;
  fields?: readonly string[] | undefined;
  /** Removes the scenario's row, so the base plan's applies again. */
  onUseBase: () => void;
  busy?: boolean;
  /**
   * Puts one group of the row's fields back to the base plan's, by the group's first field
   * (overriddenGroupLeads). Given, each changed field is listed with a "Use base value" of its own.
   */
  onUseBaseField?: (field: string) => void;
  /** The group whose "Use base value" is running (its first field). */
  busyField?: string | null;
}

/**
 * "Changed in this scenario" and what it changed, with "Use base" beside it: on a scenario's own
 * row only. With `onUseBaseField`, each changed field has its own "Use base value".
 */
const ScenarioChange: React.FC<ScenarioChangeProps> = ({ source, isScenario, what, kind, fields, onUseBase, busy = false, onUseBaseField, busyField = null }) => {
  if (!isScenario || source !== 'scenario') return null;
  const leads = kind && fields ? overriddenGroupLeads(kind, fields) : [];
  return (
    <Flex direction="column" gap="1" align="start">
      <Flex align="center" gap="2" wrap="wrap">
        <Badge color="amber" variant="soft">
          Changed in this scenario
        </Badge>
        {!onUseBaseField && leads.length > 0 && (
          <Text color="gray" className={SMALL_TEXT}>
            {leads.map(fieldLabel).join(', ')}
          </Text>
        )}
        <Button size="1" variant="ghost" onClick={onUseBase} disabled={busy || busyField !== null} aria-label={`Use base for ${what}`}>
          Use base
        </Button>
      </Flex>
      {onUseBaseField && leads.length > 0 && (
        <Flex direction="column" gap="1" m="0" p="0" asChild>
          <ul className="list-none" aria-label={`Changed for ${what}`}>
            {leads.map((lead) => {
              const label = fieldLabel(lead);
              return (
                <Flex asChild key={lead} align="center" gap="2" wrap="wrap">
                  <li>
                    <Text color="gray" className={SMALL_TEXT}>
                      {label}
                    </Text>
                    <Button
                      size="1"
                      variant="ghost"
                      onClick={() => onUseBaseField(lead)}
                      disabled={busy || busyField !== null}
                      loading={busyField === lead}
                      aria-label={`Use base value for ${label} of ${what}`}
                    >
                      Use base value
                    </Button>
                  </li>
                </Flex>
              );
            })}
          </ul>
        </Flex>
      )}
    </Flex>
  );
};

export default ScenarioChange;

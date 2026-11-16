import React from 'react';
import { Badge, Button, Flex } from '@radix-ui/themes';
import type { RetirementRowOrigin } from '@nuggets/shared';

interface ScenarioChangeProps {
  /** Where the row came from; only a scenario's own row is marked. */
  source: RetirementRowOrigin;
  /** Whether the plan shown is a scenario. */
  isScenario: boolean;
  /** What the row is, for the button's name ("Use base for Sam"). */
  what: string;
  /** Removes the scenario's row, so the base plan's applies again. */
  onUseBase: () => void;
  busy?: boolean;
}

/** "Changed in this scenario", with "Use base" beside it: on a scenario's own row only. */
const ScenarioChange: React.FC<ScenarioChangeProps> = ({ source, isScenario, what, onUseBase, busy = false }) => {
  if (!isScenario || source !== 'scenario') return null;
  return (
    <Flex align="center" gap="2" wrap="wrap">
      <Badge color="amber" variant="soft">
        Changed in this scenario
      </Badge>
      <Button size="1" variant="ghost" onClick={onUseBase} disabled={busy} aria-label={`Use base for ${what}`}>
        Use base
      </Button>
    </Flex>
  );
};

export default ScenarioChange;

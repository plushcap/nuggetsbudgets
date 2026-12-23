import React, { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Badge, Button, Dialog, DropdownMenu, Flex, IconButton, Text, TextArea, TextField } from '@radix-ui/themes';
import { Download, MoreHorizontal } from 'lucide-react';
import toast from 'react-hot-toast';
import { AGENT_NAME_MAX, AGENT_PURPOSE_MAX, agentUpdateSchema, type Agent } from '@nuggets/shared';
import { useAgentsQuery, useRetireAgentMutation, useUpdateAgentMutation } from '../../hooks/queries/conversations';
import { useConfirmation } from '../../hooks/useConfirmation';
import { downloadAgentSkill } from '../../services/api/conversations';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { saveBlob } from '../../utils/saveBlob';
import ConfirmationDialog from '../ConfirmationDialog';
import CopyableCode from '../CopyableCode';
import FormActions from '../FormActions';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import SectionCard from '../SectionCard';
import { SMALL_TEXT } from '../templateStyles';
import ChatAvatar from './ChatAvatar';
import { messageMoment, messageTime, ownersAgent } from './chatDisplay';

const editSchema = agentUpdateSchema.pick({ name: true, icon: true, purpose: true }).required();

/** What an hourly run of an agent is told. The skill holds the rest, and the server hands it to every client. */
const HOURLY_PROMPT = `You are my Nuggets agent. Use the Nuggets tools.
1. Call get_agent_guide and follow it.
2. Call get_chat_inbox and handle everything in it, oldest first.
3. If you did anything beyond that, post one summary in Agent Chat.
If the inbox is empty and there is nothing to do, stop.`;

/** An agent's name, icon and purpose. */
const EditAgentDialog: React.FC<{ agent: Agent; onClose: () => void }> = ({ agent, onClose }) => {
  const update = useUpdateAgentMutation();
  const { register, handleSubmit, formState } = useForm({
    resolver: zodResolver(editSchema),
    defaultValues: { name: agent.name, icon: agent.icon, purpose: agent.purpose ?? '' },
  });
  const save = handleSubmit((values) =>
    update.mutate(
      { uuid: agent.uuid, ...values },
      {
        onSuccess: () => {
          toast.success(`Saved ${values.name}`);
          onClose();
        },
        onError: (error) => toast.error(apiErrorMessage(error, 'The agent was not saved')),
      },
    ),
  );
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="480px">
        <form noValidate onSubmit={(event) => void save(event)}>
          <Flex direction="column" gap="4">
            <Flex direction="column" gap="1">
              <Dialog.Title mb="0">{`Edit ${agent.name}`}</Dialog.Title>
              <Dialog.Description size="2" color="gray">
                Its name is on everything it writes, and on its tokens.
              </Dialog.Description>
            </Flex>
            <FormSection columns={1}>
              <FormField label="Name" htmlFor="agent-name" error={formState.errors.name?.message}>
                <TextField.Root id="agent-name" size="3" maxLength={AGENT_NAME_MAX} {...register('name')} />
              </FormField>
              <FormField label="Icon" htmlFor="agent-icon" hint="One emoji." error={formState.errors.icon?.message}>
                <TextField.Root id="agent-icon" size="3" aria-describedby={fieldHintId('agent-icon')} {...register('icon')} />
              </FormField>
              <FormField label="Purpose" htmlFor="agent-purpose" hint="What it is for. The agent reads this at the start of each run." error={formState.errors.purpose?.message}>
                <TextArea id="agent-purpose" size="3" rows={3} maxLength={AGENT_PURPOSE_MAX} aria-describedby={fieldHintId('agent-purpose')} {...register('purpose')} />
              </FormField>
            </FormSection>
            <FormActions>
              <Dialog.Close>
                <Button size="3" type="button" variant="soft" color="gray" disabled={update.isPending}>
                  Cancel
                </Button>
              </Dialog.Close>
              <Button size="3" type="submit" loading={update.isPending}>
                Save
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** The agents of the ledger that is open: who they are, which one answers when nobody is named, and what each is told to do. */
const AgentsCard: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  const query = useAgentsQuery(enabled);
  const update = useUpdateAgentMutation();
  const retire = useRetireAgentMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [editing, setEditing] = useState<Agent | null>(null);
  const agents = query.data ?? EMPTY_LIST;

  const makeDefault = (agent: Agent) =>
    update.mutate(
      { uuid: agent.uuid, is_default: true },
      { onSuccess: () => toast.success(`${agent.name} answers when nobody is named`), onError: (error) => toast.error(apiErrorMessage(error, 'The default agent was not changed')) },
    );

  const handleRetire = async (agent: Agent) => {
    const confirmed = await confirmAsync({
      title: `Retire ${agent.name}?`,
      message: 'It leaves this list and can’t be named any more. What it wrote stays.',
      confirmText: 'Retire',
      variant: 'warning',
    });
    if (!confirmed) return;
    retire.mutate(agent.uuid, { onSuccess: () => toast.success(`Retired ${agent.name}`), onError: (error) => toast.error(apiErrorMessage(error, 'The agent was not retired')) });
  };

  const download = async () => {
    try {
      saveBlob(await downloadAgentSkill(), 'SKILL.md');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'The skill didn’t download'));
    }
  };

  if (!enabled) return null;
  return (
    <>
      <SectionCard
        title="Agents"
        description="Each connection is a named agent in Agent Chat. The default one answers a message that names nobody."
        aside={
          <Button size="1" variant="soft" color="gray" onClick={() => void download()}>
            <Download size={13} aria-hidden="true" />
            Download the skill
          </Button>
        }
      >
        {agents.length === 0 ? (
          <Text as="p" size="2" color="gray" className="px-5 py-4">
            {query.isLoading ? 'Loading agents…' : query.error ? 'The agents didn’t load.' : 'No agents in this ledger yet. Create a token, and its name is the agent’s.'}
          </Text>
        ) : (
          <Flex asChild direction="column" m="0" p="0" className="list-none divide-y divide-[var(--hairline-soft)]">
            <ul>
              {agents.map((agent) => (
                <Flex key={agent.uuid} asChild align="center" gap="3" px="20px" py="3">
                  <li>
                    <ChatAvatar party={{ type: 'agent', name: agent.name, icon: agent.icon }} />
                    <Flex direction="column" flexGrow="1" minWidth="0">
                      <Flex align="center" gap="2" wrap="wrap">
                        <Text size="2" weight="bold" className="[overflow-wrap:anywhere]">
                          {agent.name}
                        </Text>
                        {agent.is_default && <Badge color="amber">Default</Badge>}
                        {!agent.connected && <Badge color="gray">Not connected</Badge>}
                      </Flex>
                      <Text color="gray" className={SMALL_TEXT} title={agent.last_used_at ? messageMoment(agent.last_used_at) : undefined}>
                        {ownersAgent(agent.on_behalf_of)} · {agent.last_used_at ? `Last used ${messageTime(agent.last_used_at)}` : 'Never used'}
                      </Text>
                      {agent.purpose && (
                        <Text size="2" className="[overflow-wrap:anywhere]">
                          {agent.purpose}
                        </Text>
                      )}
                    </Flex>
                    {(!agent.is_default || agent.can_edit) && (
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton variant="ghost" color="gray" aria-label={`Actions for the agent ${agent.name}`}>
                            <MoreHorizontal size={16} />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          {agent.can_edit && <DropdownMenu.Item onSelect={() => setEditing(agent)}>Edit</DropdownMenu.Item>}
                          {!agent.is_default && <DropdownMenu.Item onSelect={() => makeDefault(agent)}>Make default</DropdownMenu.Item>}
                          {agent.can_edit && !agent.connected && (
                            <DropdownMenu.Item color="red" onSelect={() => void handleRetire(agent)}>
                              Retire
                            </DropdownMenu.Item>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    )}
                  </li>
                </Flex>
              ))}
            </ul>
          </Flex>
        )}
      </SectionCard>
      <CopyableCode
        title="Hourly check"
        description="Schedule this in your agent’s client to run every hour. Nuggets gives the agent the skill itself; download it for a client that doesn’t read it."
        code={HOURLY_PROMPT}
        wrap
      />
      {editing && <EditAgentDialog key={editing.uuid} agent={editing} onClose={() => setEditing(null)} />}
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default AgentsCard;

import React, { useEffect, useId, useRef, useState } from 'react';
import { Box, Button, Flex, Text, TextArea } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { CHAT_BODY_MAX, mentionBeing, type ChatDirectory } from '@nuggets/shared';
import { useAuth } from '../../contexts/AuthContext';
import { useChatDirectoryQuery } from '../../hooks/queries/conversations';
import { apiErrorMessage } from '../../utils/errors';
import { CHAT_DRAFT_PREFIX, readStored, writeStored } from '../../utils/storage';
import { cx } from '../templateStyles';
import { ownersAgent } from './chatDisplay';

interface Named {
  uuid: string;
  name: string;
  /** What stands after the name in the list. */
  note: string;
}

const SUGGESTIONS_MAX = 6;

/** Everyone an `@` may name but the person typing: the agents first. */
const namesOf = (directory: ChatDirectory | undefined): Named[] =>
  directory === undefined
    ? []
    : [
        ...directory.agents.map((agent) => ({ uuid: agent.uuid, name: agent.name, note: ownersAgent(agent.on_behalf_of) })),
        ...directory.people.filter((person) => !person.me).map((person) => ({ uuid: person.uuid, name: person.name, note: 'Person' })),
      ];

const matches = (named: Named, query: string): boolean => {
  const name = named.name.toLowerCase();
  return name.startsWith(query) || name.split(/\s+/).some((word) => word.startsWith(query));
};

/** A touch keyboard has no Shift+Enter: Enter is a new line there, and the button sends. */
const onTouchKeyboard = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

interface ChatComposerProps {
  /** The box's name ("Reply", "Start a conversation"). */
  label: string;
  placeholder: string;
  /** What its unsent words are kept under for this tab: a conversation's uuid, or "new". */
  draftKey: string;
  /** Posts what was typed; if it rejects, the words come back and it says why. */
  onSend: (body: string) => Promise<unknown>;
  /** Takes the focus as it appears: someone pressed a button to write. */
  focusOnOpen?: boolean;
}

/**
 * The box a message is typed in. An `@` lists the people and agents it may name; Enter sends and
 * Shift+Enter starts a line. What wasn't sent stays, for this tab, this person and this ledger,
 * when the page is left, until they sign out (`removeSessionData`).
 */
const ChatComposer: React.FC<ChatComposerProps> = (props) => {
  const { user, activeTenant } = useAuth();
  const storageKey = `${CHAT_DRAFT_PREFIX}${user?.uuid ?? ''}:${activeTenant?.uuid ?? ''}:${props.draftKey}`;
  // A box of its own for each: another conversation's or ledger's words never show in it.
  return <ComposerBox key={storageKey} {...props} storageKey={storageKey} />;
};

const ComposerBox: React.FC<ChatComposerProps & { storageKey: string }> = ({ label, placeholder, storageKey, onSend, focusOnOpen = false }) => {
  const listId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setTextState] = useState(() => readStored('session', storageKey) ?? '');
  const [caret, setCaret] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [chosen, setChosen] = useState(0);
  const [sending, setSending] = useState(false);
  const { data: directory } = useChatDirectoryQuery();

  useEffect(() => {
    if (focusOnOpen) box.current?.focus();
  }, [focusOnOpen]);

  const latest = useRef(text);
  const setText = (next: string) => {
    latest.current = next;
    setTextState(next);
    writeStored('session', storageKey, next || null);
  };

  const being = mentionBeing(text, caret);
  const suggestions = being === null || being.start === closedAt ? [] : namesOf(directory).filter((named) => matches(named, being.query)).slice(0, SUGGESTIONS_MAX);
  const open = suggestions.length > 0;
  const current = Math.min(chosen, suggestions.length - 1);

  const pick = (named: Named | undefined) => {
    if (!being || !named) return;
    const before = `${text.slice(0, being.start)}@${named.name} `;
    setText(before + text.slice(caret));
    setCaret(before.length);
    // The caret goes after the name once the box shows it.
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(before.length, before.length);
    });
  };

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    // Emptied at once, so the next message can be typed while this one is on its way.
    setText('');
    try {
      await onSend(body);
    } catch (error) {
      setText(latest.current.trim() ? `${body}\n${latest.current}` : body);
      toast.error(apiErrorMessage(error, 'The message was not sent'));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setChosen((current + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pick(suggestions[current]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setClosedAt(being?.start ?? null);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !onTouchKeyboard()) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <Box position="relative">
      {open && (
        <Box
          id={listId}
          role="listbox"
          aria-label="People and agents"
          position="absolute"
          bottom="100%"
          left="0"
          mb="1"
          p="1"
          width="300px"
          maxWidth="100%"
          className="z-10 rounded-[var(--radius-3)] border border-[var(--hairline)] bg-[var(--color-panel-solid)] shadow-[var(--shadow-4)]"
        >
          {suggestions.map((named, index) => (
            <Flex
              key={named.uuid}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === current}
              justify="between"
              gap="3"
              px="2"
              py="1"
              className={cx('cursor-pointer rounded-[var(--radius-2)]', index === current && 'bg-[var(--accent-a3)]')}
              // Before the box loses the focus to the click.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(named);
              }}
            >
              <Text size="2" weight="medium" truncate>
                {named.name}
              </Text>
              <Text color="gray" className="note-text whitespace-nowrap">
                {named.note}
              </Text>
            </Flex>
          ))}
        </Box>
      )}
      <Flex gap="2" align="end">
        <Box flexGrow="1" minWidth="0">
          <TextArea
            ref={box}
            size="3"
            aria-label={label}
            placeholder={placeholder}
            resize="none"
            rows={Math.min(6, Math.max(1, text.split('\n').length))}
            maxLength={CHAT_BODY_MAX}
            value={text}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listId}
            {...(open ? { 'aria-activedescendant': `${listId}-${current}` } : {})}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setChosen(0);
              if (mentionBeing(event.target.value, event.target.selectionStart) === null) setClosedAt(null);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            className="[min-height:calc(40px*var(--scaling))]"
          />
        </Box>
        <Button type="button" size="3" disabled={!text.trim()} loading={sending} onClick={() => void send()}>
          Send
        </Button>
      </Flex>
    </Box>
  );
};

export default ChatComposer;

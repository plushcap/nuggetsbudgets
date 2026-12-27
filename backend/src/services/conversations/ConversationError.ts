import { AGENT_TURNS_MAX, CHAT_CODES } from '@nuggets/shared';
import { DomainError } from '../domainErrors.js';

/** An Agent Chat request the services refuse: answered by the route wrapper, which rolls back what was written. */
export class ConversationError extends DomainError {}

export const conversationNotFound = (): ConversationError => new ConversationError(404, 'NOT_FOUND', 'Conversation not found');
export const messageNotFound = (): ConversationError => new ConversationError(404, 'NOT_FOUND', 'Message not found');
export const agentNotFound = (): ConversationError => new ConversationError(404, 'NOT_FOUND', 'Agent not found');

/** A record to link that isn't in this tenant. */
export const linkNotFound = (type: string, uuid: string, field = 'links'): ConversationError =>
  new ConversationError(400, 'INVALID_REFERENCE', `There is no ${type.replace('_', ' ')} with that uuid here.`, { field, record_type: type, record_uuid: uuid });

/** Agents have posted their turns: a person writes next. */
export const agentsPaused = (): ConversationError =>
  new ConversationError(
    409,
    CHAT_CODES.agentsPaused,
    `Agents have posted ${AGENT_TURNS_MAX} messages here in a row, so this conversation waits for a person. Leave it until one writes.`
  );

/** An agent closing a conversation someone else asked a person something in. */
export const waitingOnPerson = (): ConversationError =>
  new ConversationError(409, CHAT_CODES.waitingOnPerson, 'This conversation still waits on a person, so an agent can’t close it.');

/** Closing a conversation that got something for the caller since they last read it. */
export const conversationMovedOn = (): ConversationError =>
  new ConversationError(409, CHAT_CODES.movedOn, 'Something new came for you in this conversation since you last read it. Read it first.');

export const keyReused = (): ConversationError =>
  new ConversationError(409, CHAT_CODES.keyReused, 'That idempotency_key was used for a message in another conversation. Use a new key.');

export const agentOnly = (): ConversationError =>
  new ConversationError(403, CHAT_CODES.agentOnly, 'Only an agent has an inbox: call this with its MCP token.');

export const runNotFound = (): ConversationError => new ConversationError(404, 'NOT_FOUND', 'Run not found');

/** A run to start a conversation about that isn't in this tenant. */
export const runReferenceNotFound = (uuid: string): ConversationError =>
  new ConversationError(400, 'INVALID_REFERENCE', 'There is no agent run with that uuid here.', { field: 'run_uuid', run_uuid: uuid });

/** A conversation a run names that isn't in this tenant. */
export const runConversationNotFound = (uuid: string): ConversationError =>
  new ConversationError(400, 'INVALID_REFERENCE', 'There is no conversation with that uuid here.', { field: 'conversations', conversation_uuid: uuid });

export const notRaised = (uuid: string): ConversationError =>
  new ConversationError(400, CHAT_CODES.notRaised, 'A run names only the conversations its own agent started. Leave this one out.', { field: 'conversations', conversation_uuid: uuid });

export const runByAgentOnly = (): ConversationError =>
  new ConversationError(403, CHAT_CODES.agentOnly, 'Only an agent logs a run: call this with its MCP token.');

export const noAgent = (): ConversationError =>
  new ConversationError(409, CHAT_CODES.noAgent, 'This token has no agent to post as. Make a new token in Settings → MCP Access.');

export const agentNameTaken = (name: string): ConversationError =>
  new ConversationError(409, CHAT_CODES.nameTaken, `There is already an agent called ${name} here. Choose another name.`);

/** An `@` with it would mean the person. */
export const agentNamedAsPerson = (name: string): ConversationError =>
  new ConversationError(409, CHAT_CODES.nameTaken, `${name} is the name of a person here. Choose another name for the agent.`);

export const agentsBusy = (): ConversationError =>
  new ConversationError(409, 'RECORD_BUSY', 'Another agent was being changed at the same time, so nothing was saved. Try again.');

export const agentHasTokens = (): ConversationError =>
  new ConversationError(409, CHAT_CODES.hasTokens, 'This agent still has a working token. Revoke its tokens first.');

export const agentForbidden = (): ConversationError =>
  new ConversationError(403, 'FORBIDDEN', 'Only the person an agent acts for, or an admin, can change it.');

import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nuggets/shared';
import { textParts } from '../chatDisplay';

const ana = { type: 'person', uuid: 'ana', name: 'Ana Kay', written_as: 'Ana Kay' } as ChatMessage['mentions'][number];
const parts = (body: string) => textParts(body, [ana], []).map((part) => `${part.kind}:${part.text}`);

describe('textParts', () => {
  it('draws bold without its asterisks, around a name or an address too', () => {
    expect(parts('a **b** c')).toEqual(['text:a ', 'bold:b', 'text: c']);
    expect(parts('**@Ana** look')).toEqual(['mention:@Ana', 'text: look']);
    expect(parts('**ask @Ana Kay now** ok')).toEqual(['bold:ask ', 'mention:@Ana Kay', 'bold: now', 'text: ok']);
    expect(parts('**see https://example.com/a now**')).toEqual(['bold:see ', 'link:https://example.com/a', 'bold: now']);
  });

  it('leaves text that isn’t bold as typed', () => {
    expect(parts('2 ** 3 @Ana **')).toEqual(['text:2 ** 3 ', 'mention:@Ana', 'text: **']);
    expect(parts('**\n**')).toEqual(['text:**\n**']);
  });
});

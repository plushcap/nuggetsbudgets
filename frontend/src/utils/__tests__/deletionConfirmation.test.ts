import { describe, it, expect } from 'vitest';
import { confirmsDeletion, typedConfirmationPhrase } from '../deletionConfirmation';

describe('the typed confirmation of a deletion', () => {
  it('asks for the word and the count, with its thousands separators', () => {
    expect(typedConfirmationPhrase(8)).toBe('DELETE 8');
    expect(typedConfirmationPhrase(1204)).toBe('DELETE 1,204');
    expect(typedConfirmationPhrase(1234567)).toBe('DELETE 1,234,567');
  });

  it('takes exactly that phrase, spaces around it aside', () => {
    expect(confirmsDeletion('DELETE 8', 8)).toBe(true);
    expect(confirmsDeletion('  DELETE 1,204\t', 1204)).toBe(true);
    for (const typed of ['delete 8', 'Delete 8', 'DELETE8', 'DELETE  8', 'DELETE 80', 'DELETE 9', '8', 'DELETE', 'DELETE 1204', 'DELETE 1.204']) {
      expect(confirmsDeletion(typed, typed.includes('120') ? 1204 : 8), typed).toBe(false);
    }
  });

  it('confirms nothing for a preview that found none', () => {
    expect(confirmsDeletion('DELETE 0', 0)).toBe(false);
  });
});

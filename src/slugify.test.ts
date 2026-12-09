import { describe, expect, it } from 'vitest';
import { slugify } from './slugify.js';

describe('slugify', () => {
  it('lowercases and joins words with dashes', () => {
    expect(slugify('Hello, World!')).toBe('hello-world');
  });

  it('drops accents', () => {
    expect(slugify('Crème brûlée')).toBe('creme-brulee');
  });

  it('returns an empty string when nothing is left', () => {
    expect(slugify('  !!  ')).toBe('');
  });

  it('uses a custom separator', () => {
    expect(slugify('a b c', { separator: '_' })).toBe('a_b_c');
  });

  it('cuts at a word boundary under maxLength', () => {
    expect(slugify('one two three', { maxLength: 8 })).toBe('one-two');
  });

  it('returns an empty string when the first word is too long', () => {
    expect(slugify('extraordinary', { maxLength: 4 })).toBe('');
  });
});

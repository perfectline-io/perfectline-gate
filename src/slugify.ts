// Example code for the gate to check. Replace src/ with your own; keep the
// tests next to the code they cover.

export interface SlugifyOptions {
  /** Joins words. Default `-`. */
  separator?: string;
  /** Cuts the slug at a word boundary at or under this length. */
  maxLength?: number;
}

export function slugify(input: string, options: SlugifyOptions = {}): string {
  const separator = options.separator ?? '-';
  const words = input
    .normalize('NFKD')
    // Combining marks (accents) that NFKD split off their letters.
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);

  if (options.maxLength === undefined) {
    return words.join(separator);
  }
  return truncateWords(words, separator, options.maxLength);
}

function truncateWords(words: string[], separator: string, maxLength: number): string {
  let slug = '';
  for (const word of words) {
    const next = slug === '' ? word : `${slug}${separator}${word}`;
    if (next.length > maxLength) {
      break;
    }
    slug = next;
  }
  return slug;
}

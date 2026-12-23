import type { Finding } from './types.ts';

/** Paths and titles come from the change: no line breaks, control characters or commands. */
export function plain(text: string): string {
  const clean = [...text].map((char) => (/\p{C}/u.test(char) ? '?' : char)).join('');
  return clean.length > 300 ? `${clean.slice(0, 300)}…` : clean;
}

export function describe(findings: Finding[]): string {
  return findings
    .map(({ rule, path, message }) => `  ${rule}  ${plain(path)}\n    ${plain(message)}`)
    .join('\n');
}

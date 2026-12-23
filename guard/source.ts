// Splits TypeScript or JavaScript source into code and comments, without a parser or any
// dependency. Both results have the length of the source, so an index fits all three.

export interface Masked {
  /** The source with comments and the contents of strings blanked out. */
  code: string;
  /** Only the comments; everything else is blanked out. */
  comments: string;
}

const REGEX_CAN_FOLLOW = new Set('(,=:[!&|?{};+-*%<>~^\n');
const REGEX_KEYWORD = /(?:^|[^\w$.])(?:return|typeof|case|in|do|else|void|delete|throw|await)$/;

/** `of` is a name like any other, except in the head of a loop. */
const REGEX_OF = /\bfor\s*(?:await\s*)?\([^;()]*[\s\]}]of$/;

function blank(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

function endOfQuoted(source: string, start: number): number {
  const quote = source[start];
  let at = start + 1;
  while (at < source.length && source[at] !== quote && source[at] !== '\n') {
    at += source[at] === '\\' ? 2 : 1;
  }
  return Math.min(at + 1, source.length);
}

function endOfRegex(source: string, start: number): number {
  let inClass = false;
  for (let at = start + 1; at < source.length && source[at] !== '\n'; at += 1) {
    const char = source[at];
    if (char === '\\') {
      at += 1;
    } else if (char === '[') {
      inClass = true;
    } else if (char === ']') {
      inClass = false;
    } else if (char === '/' && !inClass) {
      return at + 1;
    }
  }
  // No closing slash on the line: it was a division after all.
  return start + 1;
}

/** From just inside a template to its closing backtick or its next `${`. */
function endOfTemplatePart(source: string, start: number): { end: number; opens: boolean } {
  let at = start;
  while (at < source.length) {
    if (source[at] === '\\') {
      at += 2;
    } else if (source[at] === '`') {
      return { end: at + 1, opens: false };
    } else if (source.startsWith('${', at)) {
      return { end: at + 2, opens: true };
    } else {
      at += 1;
    }
  }
  return { end: source.length, opens: false };
}

function startsRegex(code: string): boolean {
  const before = code.trimEnd();
  return (
    before === '' ||
    REGEX_CAN_FOLLOW.has(before.slice(-1)) ||
    REGEX_KEYWORD.test(before.slice(-12)) ||
    REGEX_OF.test(before)
  );
}

function endOfComment(source: string, start: number): number {
  const closing = source.startsWith('//', start) ? '\n' : '*/';
  const found = source.indexOf(closing, start + 2);
  if (found === -1) {
    return source.length;
  }
  return closing === '\n' ? found : found + 2;
}

export function mask(source: string): Masked {
  let code = '';
  let comments = '';
  let at = 0;
  // One entry per open `${`: how many braces are open inside it.
  const templates: number[] = [];

  const take = (end: number, as: 'code' | 'comment' | 'text'): void => {
    const text = source.slice(at, end);
    code += as === 'code' ? text : blank(text);
    comments += as === 'comment' ? text : blank(text);
    at = end;
  };
  const takeTemplatePart = (): void => {
    const { end, opens } = endOfTemplatePart(source, at);
    take(end, 'text');
    if (opens) {
      templates.push(0);
    }
  };

  while (at < source.length) {
    const char = source[at];
    const depth = templates.at(-1);
    if (source.startsWith('//', at) || source.startsWith('/*', at)) {
      take(endOfComment(source, at), 'comment');
    } else if (char === '"' || char === "'") {
      const end = endOfQuoted(source, at);
      take(at + 1, 'code');
      take(Math.max(at, end - 1), 'text');
      take(end, 'code');
    } else if (char === '`') {
      take(at + 1, 'code');
      takeTemplatePart();
    } else if (char === '/' && startsRegex(code.slice(-200))) {
      const end = endOfRegex(source, at);
      take(end, end === at + 1 ? 'code' : 'text');
    } else if (char === '}' && depth === 0) {
      templates.pop();
      take(at + 1, 'text');
      takeTemplatePart();
    } else {
      if (depth !== undefined && (char === '{' || char === '}')) {
        templates[templates.length - 1] = depth + (char === '{' ? 1 : -1);
      }
      take(at + 1, 'code');
    }
  }
  return { code, comments };
}

/** The index just after the bracket that closes the one at `open`, or the end of the code. */
export function endOfBrackets(code: string, open: number): number {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    const char = code.charAt(at);
    if ('([{'.includes(char)) {
      depth += 1;
    } else if (')]}'.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        return at + 1;
      }
    }
  }
  return code.length;
}

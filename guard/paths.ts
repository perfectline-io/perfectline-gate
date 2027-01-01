/** Matches `*` within a folder name and `**` across folders. */
export function matchesGlob(path: string, glob: string): boolean {
  const pattern = glob.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*\*\/|\*\*|\*/g, (stars) => {
    if (stars === '**/') {
      return '(?:.*/)?';
    }
    return stars === '**' ? '.*' : '[^/]*';
  });
  // A folder's name can hold a line break, which `.` only matches with the flag `s`.
  return new RegExp(`^${pattern}$`, 's').test(path);
}

export function isScript(path: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(path);
}

export function looksLikeTest(path: string): boolean {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    (/(?:^|\/)(?:__tests__|tests?|e2e)\//.test(path) && isScript(path))
  );
}

/** Whether the test runner runs a file: by these globs, or by its name when there are none. */
export function testMatcher(globs: string[]): (path: string) => boolean {
  return (path) =>
    globs.length === 0 ? looksLikeTest(path) : globs.some((glob) => matchesGlob(path, glob));
}

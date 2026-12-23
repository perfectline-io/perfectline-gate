/** One file of a change. A side is null when the file doesn't exist there. */
export interface ChangedFile {
  path: string;
  /** Set when git sees the file as renamed. */
  previousPath?: string;
  before: string | null;
  after: string | null;
}

export interface Finding {
  rule:
    | 'test-removed'
    | 'test-weaker'
    | 'test-skipped'
    | 'suppression-added'
    | 'test-only-path'
    | 'threshold-lowered'
    | 'rule-weakened'
    | 'gate-changed';
  path: string;
  message: string;
}

export interface GuardConfig {
  /** Files that nobody changes without a person's yes. Globs. */
  protected: string[];
  /** What the test runner runs. Globs. Empty: files that look like tests. */
  tests: string[];
  /** Accounts whose approval never counts, for example the one your agents use. */
  agents: string[];
}

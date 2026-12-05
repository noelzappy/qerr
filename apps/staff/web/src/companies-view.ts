// What the Companies page shows, as pure rules (tested in src/server/staff-pages.spec.ts): no imports, so the server's tests
// can load it.

export type Action = 'approve' | 'decline' | 'disable' | 'enable';

/** The "All companies" table: every company that is not waiting. The waiting ones have their own table above it. */
export function otherCompanies<T extends { status: string }>(all: readonly T[]): T[] {
  return all.filter((c) => c.status !== 'waiting');
}

/** The question the in-page confirmation asks before a change, and the label of its button. */
export interface Confirmation { question: string; confirmLabel: string; danger: boolean }

const QUESTION: Record<Action, (name: string) => string> = {
  approve: (n) => `Approve ${n}? Its owners are emailed and the company can start at once.`,
  decline: (n) => `Decline ${n}? Its owners are emailed. This cannot be undone here.`,
  disable: (n) => `Disable ${n}? Its people can no longer use it and its jobs stop. Posts already in Buffer stay there.`,
  enable: (n) => `Re-enable ${n}? Its people can use it again.`,
};
const CONFIRM_LABEL: Record<Action, string> = { approve: 'Yes, approve', decline: 'Yes, decline', disable: 'Yes, disable', enable: 'Yes, re-enable' };

export function companyConfirmation(action: Action, name: string): Confirmation {
  return { question: QUESTION[action](name), confirmLabel: CONFIRM_LABEL[action], danger: action === 'decline' || action === 'disable' };
}

export function waitlistConfirmation(turnOn: boolean): Confirmation {
  return turnOn
    ? { question: 'Turn the waitlist on? New companies will wait until staff approve them.', confirmLabel: 'Yes, turn it on', danger: false }
    : { question: 'Turn the waitlist off? New companies will start active at once, without review.', confirmLabel: 'Yes, turn it off', danger: true };
}

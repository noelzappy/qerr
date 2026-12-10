// What the Staff page shows and asks, as pure rules (tested in src/server/staff-pages.spec.ts): no imports, so the server's tests
// can load it.

/** The question the in-page confirmation asks before a change (the same shape as the Companies page's). */
export interface Confirmation { question: string; confirmLabel: string; danger: boolean }

export type StaffChange = 'make-admin' | 'make-member' | 'disable' | 'enable';

export interface StaffRow { id: string; role: 'admin' | 'member'; disabled: boolean }

/** The changes a staff admin is offered for one account. Never disabling one's own account (the server refuses it as well). */
export function staffChanges(row: StaffRow, selfId: string): StaffChange[] {
  const out: StaffChange[] = [row.role === 'admin' ? 'make-member' : 'make-admin'];
  if (row.disabled) out.push('enable');
  else if (row.id !== selfId) out.push('disable');
  return out;
}

export const STAFF_CHANGE_LABEL: Record<StaffChange, string> = { 'make-admin': 'Make admin', 'make-member': 'Make member', disable: 'Disable', enable: 'Enable' };

const QUESTION: Record<StaffChange, (name: string, self: boolean) => string> = {
  'make-admin': (n) => `Make ${n} a staff admin? They can then change the storage settings and every staff account, yours included.`,
  'make-member': (n, self) => self
    ? 'Make yourself a member? You can no longer change the storage settings or staff accounts; only another staff admin can make you an admin again.'
    : `Make ${n} a member? They can no longer change the storage settings or staff accounts.`,
  disable: (n) => `Disable ${n}? They are signed out at once and cannot sign in until a staff admin enables the account again.`,
  enable: (n) => `Enable ${n}? They can sign in to the staff app again.`,
};
const CONFIRM_LABEL: Record<StaffChange, string> = { 'make-admin': 'Yes, make admin', 'make-member': 'Yes, make member', disable: 'Yes, disable', enable: 'Yes, enable' };

export function staffConfirmation(change: StaffChange, name: string, self: boolean): Confirmation {
  return { question: QUESTION[change](name, self), confirmLabel: CONFIRM_LABEL[change], danger: change === 'make-member' || change === 'disable' };
}

// Deny-by-default. A user's permissions in an organisation come only from their role there.
const R = (...p) => new Set(p);
export const ROLES = {
  owner: R('*'), firm_owner: R('*'),
  cfo: R('read', 'ledger.post', 'ledger.approve', 'ledger.reverse', 'period.close', 'party.write', 'bank.write', 'assets.write', 'inventory.write', 'budget.write', 'tax.write', 'tax.approve', 'payroll.run', 'payroll.read', 'coa.write', 'settings.write', 'adjust.post', 'firm.manage', 'audit.write', 'audit.review', 'admin.users'),
  controller: R('read', 'ledger.post', 'ledger.approve', 'ledger.reverse', 'period.close', 'party.write', 'bank.write', 'assets.write', 'inventory.write', 'budget.write', 'coa.write', 'adjust.post', 'payroll.read', 'tax.write'),
  accountant: R('read', 'ledger.post', 'party.write', 'bank.write', 'assets.write', 'inventory.write', 'adjust.post', 'tax.write'),
  bookkeeper: R('read', 'ledger.post', 'party.write', 'bank.write', 'inventory.write'),
  tax_manager: R('read', 'tax.write', 'tax.approve'),
  hr: R('read', 'payroll.run', 'payroll.read', 'hr.write'),
  employee: R('own'),
  external_auditor: R('read', 'audit.write'),
  audit_manager: R('read', 'audit.write', 'audit.review'),
  audit_partner: R('read', 'audit.write', 'audit.review', 'audit.approve', 'tax.approve'),
  associate: R('read', 'audit.write', 'firm.time'),
  practice_admin: R('read', 'firm.manage', 'party.write'),
};
export const can = (role, perm) => { const s = ROLES[role]; return !!s && (s.has('*') || s.has(perm)); };

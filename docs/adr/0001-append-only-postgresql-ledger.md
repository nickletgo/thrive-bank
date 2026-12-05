# Use an append-only PostgreSQL star ledger

Thrive Bank will store authoritative star changes as an append-only PostgreSQL ledger and derive balances transactionally from accepted entries. This preserves attribution and correction history while giving offline reconciliation one server-ordered source of truth; editable balance rows would weaken auditability, and a document event stream would add operational complexity without a pilot benefit.

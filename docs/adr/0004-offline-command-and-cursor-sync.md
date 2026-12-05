# Use offline commands and cursor-based sync

The PWA will queue every offline action as a Tentative Action with a unique Command ID, preserve causal order, and reconcile through the backend API. The server processes each Command ID once, revalidates actions against current authority and rules, orders conflicting actions by server acceptance, rejects impossible dependents, and returns incremental Household changes through an opaque sync cursor.

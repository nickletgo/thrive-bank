# Use a mobile-first PWA with a backend API boundary

The MVP will be one mobile-first web application plus PostgreSQL. The installable PWA caches the interface and last authorized Household view, queues offline Tentative Actions, and sends all reads and commands through the backend API; this keeps the API reusable by future native iOS and Android clients while the server remains authoritative.

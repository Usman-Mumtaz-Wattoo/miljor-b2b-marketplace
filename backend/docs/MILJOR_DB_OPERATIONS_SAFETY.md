# MilJor — Database Operations, Backup/Restore & Migration Safety Policy

**Scope:** Operational safety controls documented during Phase F1 / F1R-2 for `backend/database/` utilities.

---

## 1. Backup & Restore Script Limitations (F1R-04)

The existing local helper scripts [`backend/database/backupDatabase.js`](../database/backupDatabase.js) and [`backend/database/verifyBackupRestoration.js`](../database/verifyBackupRestoration.js) are **NOT suitable for managed cloud MySQL or production use** in their current form:

1. **Missing `DB_PORT` Support:** Both scripts invoke `mysqldump` / `mysql` without `-P <DB_PORT>` and connect without `parseDbPort()`.
2. **Missing TLS / SSL Support:** Neither script configures `--ssl-mode` or `DB_SSL_CA` certificate verification.
3. **Shell Credential Interpolation Risk:** Both scripts pass `DB_PASSWORD` via shell string interpolation (`exec("... -p\"${password}\" ...")`), which exposes credentials to shell parsing and process-list inspection. Before these utilities are ever used with staging or production credentials, shell interpolation must be replaced with safe argument passing (`execFile`/`spawn` with `MYSQL_PWD` or defaults-extra-file).

### Approved Interim Production Backup & Cutover Policy
- **Use Managed Cloud Snapshots:** In staging and production, use managed-provider automated snapshots / point-in-time recovery (PITR) or a verified cloud-native backup pipeline rather than `backupDatabase.js`.
- **Mandatory Pre-Migration Backup:** Every staging or production migration run must be preceded by a verified, non-empty backup/snapshot.
- **Mandatory Restore Validation:** Independent restoration into a disposable non-production target must be validated prior to production cutover.
- **Forward-Fix-Only Recovery:** Never execute `*_rollback.sql` scripts against a populated production database (all 5 existing rollback scripts execute destructive `DROP` DDL). Recover failed/partial migrations only via DBA schema inspection, snapshot restore, or approved forward-fix migrations.

---

## 2. Legacy Migration Script Restriction (F1R-05)

- [`backend/database/migrateAndSeed.js`](../database/migrateAndSeed.js) is a legacy Phase 1 bootstrap utility that executes `schema.sql` and `seed.sql` directly **without** `schema_migrations` or `schema_migration_attempts` journaling.
- Static inspection confirms **zero runtime startup paths and zero `package.json` scripts** invoke `migrateAndSeed.js`.
- **Policy:** `migrateAndSeed.js` **must NEVER be executed** against an existing development (`miljor_db`), staging, or production database.
- **Approved Migration Path:** [`backend/database/runMigrations.js`](../database/runMigrations.js) (preceded by DB-free `npm run migration:preflight`, pre-migration backup, and explicit DBA approval) is the sole approved forward migration runner.

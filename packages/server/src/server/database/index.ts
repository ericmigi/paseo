/** The daemon database file inside `PASEO_HOME`. */
export const DAEMON_DATABASE_FILE = "paseo.db";

export {
  DatabaseClosedError,
  DatabaseOpenError,
  DatabaseSchemaTooNewError,
  openDaemonDatabase,
  type DaemonDatabase,
  type Migration,
  type ReadSql,
  type SchemaModule,
  type SqlValue,
  type WriteSql,
} from "./internal/daemon-database.js";

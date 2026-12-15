// Guard for tests and scripts that write to a real PostgreSQL database.
// They may use only a disposable local database (CI or a developer machine)
// or, where a test allows it, the shared Neon development database.

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const PRODUCTION_DATABASE_NAMES = new Set(["myteam_db", "checkin_db"]);
// `delivery1` is the existing local test database of the training session tests.
const LOCAL_TEST_DATABASE = /^(myteam_ci[a-z0-9_]*|delivery1)$/;

/**
 * Returns the reason that the URL is not a disposable test database, or null.
 * @param {string | undefined} rawUrl
 * @param {{ allowNeonDevelopment?: boolean }} [options]
 * @returns {string | null}
 */
export function disposableTestDatabaseProblem(rawUrl, { allowNeonDevelopment = false } = {}) {
  if (!rawUrl) return "No database URL is set.";
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return "The database URL is not valid.";
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") return "The database URL is not a PostgreSQL URL.";
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (PRODUCTION_DATABASE_NAMES.has(database)) return `The database "${database}" is a production database.`;
  if (LOCAL_HOSTS.has(url.hostname)) {
    return LOCAL_TEST_DATABASE.test(database)
      ? null
      : `A local test database name must start with "myteam_ci" (found "${database}").`;
  }
  if (allowNeonDevelopment && url.hostname.endsWith(".neon.tech") && database === "neondb") return null;
  return allowNeonDevelopment
    ? "Use a local test database or the Neon development database."
    : "Use a local test database.";
}

/**
 * Throws when the URL is not a disposable test database.
 * @param {string | undefined} rawUrl
 * @param {{ allowNeonDevelopment?: boolean }} [options]
 */
export function assertDisposableTestDatabase(rawUrl, options) {
  const problem = disposableTestDatabaseProblem(rawUrl, options);
  if (problem) throw new Error(`Refusing to use this database for tests. ${problem}`);
}

import { snapshot } from "./snapshot.js";

export function sqlBackend(pool, namespace, type) {
  const pg = type === "postgres";
  // A transaction must stay on the same connection, even with a shared pool.
  async function query(client, sql, params = []) {
    let index = 0;
    const statement = pg ? sql.replaceAll("?", () => "$" + ++index) : sql;
    const result =
      !pg && params.length
        ? await client.execute(statement, params)
        : await client.query(statement, params);
    return pg ? result.rows : result[0];
  }
  const upsert = pg
    ? "ON CONFLICT (ns,k) DO UPDATE SET v=EXCLUDED.v"
    : "ON DUPLICATE KEY UPDATE v=VALUES(v)";
  return {
    async load() {
      await query(
        pool,
        `CREATE TABLE IF NOT EXISTS nobat_records (
        ns VARCHAR(64) NOT NULL, k VARCHAR(64) NOT NULL, v ${pg ? "TEXT" : "LONGTEXT"} NOT NULL,
        PRIMARY KEY(ns,k)
      )${pg ? "" : " ENGINE=InnoDB"}`,
      );
      await query(
        pool,
        `INSERT INTO nobat_records(ns,k,v) VALUES(?,'revision','0')
        ${pg ? "ON CONFLICT (ns,k) DO NOTHING" : "ON DUPLICATE KEY UPDATE k=k"}`,
        [namespace],
      );
      const rows = await query(
        pool,
        "SELECT k,v FROM nobat_records WHERE ns=?",
        [namespace],
      );
      return snapshot(rows.map(({ k, v }) => [k, v]));
    },
    async commit(revision, changes) {
      const client = pg ? await pool.connect() : await pool.getConnection();
      try {
        await query(client, "BEGIN");
        const [row] = await query(
          client,
          "SELECT v FROM nobat_records WHERE ns=? AND k='revision' FOR UPDATE",
          [namespace],
        );
        if (!row || Number(row.v) !== revision) {
          await query(client, "ROLLBACK");
          return false;
        }
        for (const [key, value] of changes) {
          if (value === null)
            await query(
              client,
              "DELETE FROM nobat_records WHERE ns=? AND k=?",
              [namespace, key],
            );
          else
            await query(
              client,
              "INSERT INTO nobat_records(ns,k,v) VALUES(?,?,?) " + upsert,
              [namespace, key, value],
            );
        }
        await query(
          client,
          "UPDATE nobat_records SET v=? WHERE ns=? AND k='revision'",
          [String(revision + 1), namespace],
        );
        await query(client, "COMMIT");
        return true;
      } catch (error) {
        await query(client, "ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

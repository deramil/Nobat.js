// Reserve a metadata row outside the user record keyspace.
export function snapshot(rows) {
  const values = new Map(rows);
  const revision = Number(values.get("revision") ?? 0);
  values.delete("revision");
  if (values.size && !revision) throw new Error("Missing storage revision");
  return { revision, entries: [...values] };
}

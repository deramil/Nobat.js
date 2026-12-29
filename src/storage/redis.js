import { snapshot } from "./snapshot.js";

// One hash per namespace keeps the revision check and all writes on one shard.
// Values are JSON strings, so an empty argument can represent deletion.
const commitScript = `
local key = KEYS[1]
local rev = redis.call('HGET', key, 'revision') or '0'
if rev ~= ARGV[1] then return 0 end
for i = 3, #ARGV, 2 do
  if ARGV[i+1] == '' then
    redis.call('HDEL', key, ARGV[i])
  else
    redis.call('HSET', key, ARGV[i], ARGV[i+1])
  end
end
redis.call('HSET', key, 'revision', ARGV[2])
return 1
`;
export function redisBackend(client, namespace) {
  const key = "nobat:" + namespace;
  return {
    async load() {
      return snapshot(Object.entries(await client.hGetAll(key)));
    },
    async commit(revision, changes) {
      return (
        (await client.eval(commitScript, {
          keys: [key],
          arguments: [
            String(revision),
            String(revision + 1),
            ...changes.flatMap(([k, v]) => [k, v ?? ""]),
          ],
        })) === 1
      );
    },
  };
}

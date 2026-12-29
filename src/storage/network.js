import { sqlBackend } from "./sql.js";
import { mongoBackend } from "./mongo.js";
import { redisBackend } from "./redis.js";

const drivers = {
  postgres: ["pg", () => import("pg")],
  mysql: ["mysql2", () => import("mysql2/promise")],
  mongodb: ["mongodb", () => import("mongodb")],
  redis: ["redis", () => import("redis")],
};

async function connect(type, url) {
  const [name, load] = drivers[type];
  let driver;
  try {
    driver = await load();
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw new Error("Missing optional driver. Run npm install " + name, {
      cause: error,
    });
  }
  switch (type) {
    case "postgres":
      return new driver.default.Pool({ connectionString: url });
    case "mysql":
      return driver.default.createPool(url.replace(/^mariadb:/, "mysql:"));
    case "mongodb":
      return driver.MongoClient.connect(url);
    case "redis": {
      const client = driver.createClient({
        url,
        socket: { reconnectStrategy: false },
      });
      client.on("error", (error) => process.emitWarning(error));
      await client.connect();
      return client;
    }
  }
}

export async function openBackend(storage) {
  if (
    typeof storage.load === "function" &&
    typeof storage.commit === "function"
  )
    return storage;
  const { client: provided, namespace = "default", database } = storage;
  const url = typeof storage === "string" ? storage : storage.url;
  const scheme =
    typeof url === "string"
      ? /^([a-z+]+):\/\//i.exec(url)?.[1]?.toLowerCase()
      : undefined;
  const aliases = new Map([
    ["postgresql", "postgres"],
    ["mariadb", "mysql"],
    ["mongodb+srv", "mongodb"],
    ["rediss", "redis"],
  ]);
  const normalized = (name) => aliases.get(name) ?? name;
  const type = normalized(storage.type ?? scheme);
  if (
    !Object.hasOwn(drivers, type) ||
    (!provided && !scheme) ||
    (scheme && normalized(scheme) !== type)
  )
    throw new TypeError(
      "Unsupported storage. Supply a database URL, {type, client}, or {load, commit}.",
    );
  if (typeof namespace !== "string" || !/^[a-z0-9_-]{1,64}$/.test(namespace))
    throw new TypeError("Invalid storage namespace");
  if (provided && url) throw new TypeError("Supply client or url, not both");
  const client = provided ?? (await connect(type, url));
  const close = provided
    ? undefined
    : async () => {
        if (type === "mongodb") await client.close();
        else if (type === "redis") {
          if (client.isOpen) await client.close();
        } else await client.end();
      };
  try {
    let backend;
    if (type === "mongodb") backend = mongoBackend(client, namespace, database);
    else if (type === "redis") backend = redisBackend(client, namespace);
    else backend = sqlBackend(client, namespace, type);
    return { ...backend, close };
  } catch (error) {
    await close?.();
    throw error;
  }
}

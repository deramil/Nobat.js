import { snapshot } from "./snapshot.js";

export function mongoBackend(client, namespace, database) {
  const collection = client.db(database).collection("nobat_" + namespace);
  return {
    async load() {
      await collection.updateOne(
        { _id: "revision" },
        { $setOnInsert: { v: "0" } },
        { upsert: true },
      );
      const session = client.startSession();
      try {
        let docs;
        await session.withTransaction(
          async () => {
            docs = await collection.find({}, { session }).toArray();
          },
          { readConcern: { level: "snapshot" } },
        );
        return snapshot(docs.map(({ _id, v }) => [_id, v]));
      } finally {
        await session.endSession();
      }
    },
    async commit(revision, changes) {
      const session = client.startSession();
      try {
        let committed = false;
        await session.withTransaction(async () => {
          const result = await collection.updateOne(
            { _id: "revision", v: String(revision) },
            { $set: { v: String(revision + 1) } },
            { session },
          );
          committed = result.matchedCount === 1;
          if (!committed) return;
          await collection.bulkWrite(
            changes.map(([_id, v]) =>
              v === null
                ? { deleteOne: { filter: { _id } } }
                : {
                    replaceOne: {
                      filter: { _id },
                      replacement: { _id, v },
                      upsert: true,
                    },
                  },
            ),
            { session },
          );
        });
        return committed;
      } finally {
        await session.endSession();
      }
    },
  };
}

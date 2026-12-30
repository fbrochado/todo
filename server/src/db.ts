import { type Collection, type CreateCollectionOptions, type Db, type Document, MongoClient } from "mongodb";
import type { IdempotencyDoc, ListDoc, TodoDoc, UserDoc } from "./model.ts";

export interface Database {
  client: MongoClient;
  db: Db;
  users: Collection<UserDoc>;
  lists: Collection<ListDoc>;
  todos: Collection<TodoDoc>;
  idempotencyKeys: Collection<IdempotencyDoc>;
}

const text = (minLength: number, maxLength: number): Document => ({ bsonType: "string", minLength, maxLength });
const id: Document = { bsonType: "string" };
const date: Document = { bsonType: "date" };
const optionalDate: Document = { bsonType: ["date", "null"] };
const version: Document = { bsonType: "int", minimum: 1 };
const object = (properties: Document): Document => ({
  bsonType: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

const todo = object({
  _id: id,
  ownerId: id,
  listId: id,
  title: text(1, 200),
  notes: { bsonType: ["string", "null"], maxLength: 5000 },
  status: { enum: ["OPEN", "COMPLETED"] },
  priority: { enum: ["LOW", "NORMAL", "HIGH"] },
  dueDate: { bsonType: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
  tags: { bsonType: "array", maxItems: 20, uniqueItems: true, items: text(1, 30) },
  subtasks: {
    bsonType: "array",
    maxItems: 50,
    items: object({ id, title: text(1, 200), done: { bsonType: "bool" } }),
  },
  position: { bsonType: "int", minimum: 0 },
  version,
  createdAt: date,
  updatedAt: date,
  completedAt: optionalDate,
  deletedAt: optionalDate,
});

const schemas: Record<string, Document> = {
  users: object({ _id: id, email: id, name: text(1, 100), role: { enum: ["user", "admin"] }, passwordHash: id }),
  lists: object({ _id: id, ownerId: id, name: text(1, 100), version, createdAt: date, updatedAt: date }),
  todos: todo,
  idempotencyKeys: object({
    _id: object({ ownerId: id, key: text(1, 100) }),
    bodyHash: id,
    todo,
    stored: { bsonType: "bool" },
    createdAt: date,
  }),
};

export async function connect(mongoUrl: string): Promise<Database> {
  const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 3000 });
  const db = client.db();
  const database: Database = {
    client,
    db,
    users: db.collection("users"),
    lists: db.collection("lists"),
    todos: db.collection("todos"),
    idempotencyKeys: db.collection("idempotencyKeys"),
  };
  try {
    await prepare(database);
  } catch (error) {
    await client.close();
    throw error;
  }
  return database;
}

/** Creates or updates validators and indexes; safe to run at every start. */
async function prepare({ db, users, lists, todos, idempotencyKeys }: Database): Promise<void> {
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name));
  for (const [name, schema] of Object.entries(schemas)) {
    const options: CreateCollectionOptions = { validator: { $jsonSchema: schema } };
    if (existing.has(name)) await db.command({ collMod: name, ...options });
    else await db.createCollection(name, options);
  }
  const live = { partialFilterExpression: { deletedAt: null } };
  await users.createIndex({ email: 1 }, { unique: true });
  await lists.createIndex({ ownerId: 1, name: 1 });
  await todos.createIndex({ ownerId: 1, listId: 1, position: 1, _id: 1 }, live);
  await todos.createIndex({ ownerId: 1, status: 1, dueDate: 1, _id: 1 }, live);
  // Covers what the partial indexes can't: trash, deleting a list and the highest position.
  await todos.createIndex({ ownerId: 1, listId: 1, position: -1 }, { name: "all_todos_of_list" });
  await idempotencyKeys.createIndex({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });
}

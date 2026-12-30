import { readFileSync } from "node:fs";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { AppError, type FieldError } from "./errors.ts";

interface Parameter {
  name: string;
  in: "query" | "path" | "header";
  schema: { type?: string; default?: unknown };
}
type Json = Record<string, any>;

const read = (name: string): string => readFileSync(new URL(`../../contracts/${name}`, import.meta.url), "utf8");
const document: Json = parse(read("openapi.yaml"));
export const typeDefs = read("schema.graphql");

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats.default(ajv);
ajv.addSchema(document, "openapi", false, false);

export interface Operation {
  id: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  public: boolean;
  spec: Json;
}

/** Every REST operation of the contract; the routes are registered from this list. */
export const operations: Operation[] = Object.entries<Json>(document.paths).flatMap(([path, item]) =>
  Object.entries<Json>(item)
    .filter(([method]) => method !== "parameters")
    .map(([method, spec]) => ({
      id: spec.operationId,
      method: method.toUpperCase() as Operation["method"],
      path,
      public: spec.security?.length === 0,
      spec,
    })),
);

export function operation(id: string): Operation {
  const found = operations.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`No operation ${id} in the contract`);
  return found;
}

/** Follows a local $ref. */
export function resolve(node: Json): Json {
  if (!node.$ref) return node;
  return (node.$ref as string).slice(2).split("/").reduce<Json>((at, key) => at[key], document);
}

/** Compiles a schema object of the contract; its local $refs point into the document. */
export function compile(schema: Json): ValidateFunction {
  return ajv.compile(JSON.parse(JSON.stringify(schema).replaceAll('"$ref":"#/', '"$ref":"openapi#/')));
}

function compileBody(id: string): ValidateFunction {
  return compile(resolve(operation(id).spec.requestBody).content["application/json"].schema);
}

const queryParameters: Parameter[] = operation("listTodos").spec.parameters;
const parameterSchemas = (parameters: Parameter[]): Json => ({
  type: "object",
  properties: Object.fromEntries(parameters.map(({ name, schema }) => [name, schema])),
});

const validators = {
  signIn: compileBody("signIn"),
  listName: compileBody("createList"),
  createTodo: compileBody("createTodo"),
  updateTodo: compileBody("updateTodo"),
  todoQuery: compile(parameterSchemas(queryParameters)),
  createTodoHeaders: compile(parameterSchemas(operation("createTodo").spec.parameters)),
};

export const todoQueryDefaults: Json = Object.fromEntries(
  queryParameters.filter(({ schema }) => schema.default !== undefined).map(({ name, schema }) => [name, schema.default]),
);

/** Throws VALIDATION unless the value matches the contract's schema. */
export function check(name: keyof typeof validators, value: unknown): void {
  const validator = validators[name];
  if (!validator(value)) throw new AppError("VALIDATION", "The request is not valid", fieldErrors(validator.errors ?? []));
}

export function fieldErrors(errors: ErrorObject[]): FieldError[] {
  return errors.map(({ instancePath, params, message }) => {
    const inner: string | undefined = params.missingProperty ?? params.additionalProperty;
    const path = [...instancePath.split("/").slice(1), ...(inner ? [inner] : [])];
    return { field: path.join(".") || "body", message: message ?? "is not valid" };
  });
}

/** Query strings are text: gives numbers and booleans their contract type, and leaves bad text for the validation. */
export function readTodoQuery(raw: Record<string, unknown>): Json {
  const query: Json = {};
  for (const { name, schema } of queryParameters) {
    const value = raw[name];
    if (value === undefined) continue;
    if (schema.type === "integer" && typeof value === "string" && /^-?\d+$/.test(value)) query[name] = Number(value);
    else if (schema.type === "boolean" && (value === "true" || value === "false")) query[name] = value === "true";
    else query[name] = value;
  }
  return query;
}

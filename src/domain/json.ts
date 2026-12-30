/** Any value `JSON.parse` can return. Says nothing about the shape: check it before use. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

/** `undefined` stands for a key that is not there. */
export type JsonObject = { [key: string]: JsonValue | undefined };

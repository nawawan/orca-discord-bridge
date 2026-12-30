import type { JsonValue } from "./json.js";

/** What a promise may reject with: nearly always an Error, but JavaScript lets code throw plain values too. */
export type Thrown = Error | JsonValue;

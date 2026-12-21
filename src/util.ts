import { inspect } from 'node:util';

/**
 * A Discord ID. Discord IDs do not fit in a JavaScript number, so they are strings, as in discord.js.
 */
export type Snowflake = string;

/**
 * A JSON object as the API sends it, before it is checked.
 */
export type APIObject = Readonly<Record<string, unknown>>;

// The format the API sends: seconds, an optional fraction of exactly 6 digits, then `Z` or an offset of whole minutes
const TIMESTAMP_PATTERN =
	/^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.(?<microsecond>\d{6}))?(?:Z|(?<sign>[+-])(?<offsetHours>\d{2}):(?<offsetMinutes>[0-5]\d))$/;
const DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const SNOWFLAKE_PATTERN = /^\d+$/;
const MINUTES_PER_DAY = 24 * 60;
const MILLISECONDS_PER_MINUTE = 60_000;

/**
 * Describe a value for an error message.
 */
export function describe(value: unknown): string {
	return inspect(value, { depth: 1, breakLength: Number.POSITIVE_INFINITY });
}

/**
 * Check that `value` is a JSON object.
 *
 * @throws {TypeError} If it is not
 */
export function requireObject(value: unknown, what: string): APIObject {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new TypeError(`${what} is not an object as the Discoin API sends it: ${describe(value)}`);
	}

	return value as APIObject;
}

/**
 * Read a key that must be present, with any value.
 *
 * @throws {TypeError} If the key is missing
 */
export function requireKey(object: APIObject, key: string): unknown {
	if (!Object.hasOwn(object, key)) {
		throw new TypeError(`The Discoin API sent no ${key}`);
	}

	return object[key];
}

/**
 * @throws {TypeError} If the key is missing or not a string
 */
export function requireString(object: APIObject, key: string): string {
	return requireType(object, key, 'string');
}

/**
 * @throws {TypeError} If the key is missing or not a boolean
 */
export function requireBoolean(object: APIObject, key: string): boolean {
	return requireType(object, key, 'boolean');
}

/**
 * Read a string that may be missing or `null`.
 *
 * @throws {TypeError} If the key holds something other than a string or `null`
 */
export function optionalString(object: APIObject, key: string): string | null {
	const value = object[key] ?? null;
	if (value !== null && typeof value !== 'string') {
		throw new TypeError(`${describe(value)} is not of the type string the Discoin API sends for ${key}`);
	}

	return value;
}

/**
 * Read an integer, like Python's `isinstance(value, int)`.
 *
 * @throws {TypeError} If the key is missing or not a safe integer
 */
export function requireInteger(object: APIObject, key: string): number {
	const value = requireKey(object, key);
	if (!Number.isSafeInteger(value)) {
		throw new TypeError(`${describe(value)} is not of the type int the Discoin API sends for ${key}`);
	}

	return value as number;
}

/**
 * Read a number, like Python's `float()`. The API sends some amounts as numeric strings.
 *
 * @throws {TypeError} If the key is missing or not a number or a numeric string
 */
export function requireNumber(object: APIObject, key: string): number {
	return parseNumber(requireKey(object, key), key);
}

/**
 * Read an array of numbers.
 *
 * @throws {TypeError} If the key is missing, not an array, or holds something other than numbers or numeric strings
 */
export function requireNumberArray(object: APIObject, key: string): readonly number[] {
	const value = requireKey(object, key);
	if (!Array.isArray(value)) {
		throw new TypeError(`${describe(value)} is not a list as the Discoin API sends for ${key}`);
	}

	return Object.freeze(value.map((item: unknown) => parseNumber(item, key)));
}

/**
 * Read a Discord ID, which the API sends as a string of digits. It is returned without leading zeros.
 *
 * @throws {TypeError} If the key is missing or not a string of digits or a safe non-negative integer
 */
export function requireSnowflake(object: APIObject, key: string): Snowflake {
	const value = requireKey(object, key);

	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
		return String(value);
	}

	if (typeof value === 'string' && SNOWFLAKE_PATTERN.test(value.trim())) {
		return BigInt(value.trim()).toString();
	}

	throw new TypeError(`${describe(value)} is not a Discord ID as the Discoin API sends for ${key}`);
}

/**
 * Read a timestamp, as the milliseconds since the Unix epoch.
 *
 * @throws {TypeError} If the key is missing or not a timestamp in the format the API sends
 */
export function requireTimestamp(object: APIObject, key: string): number {
	return parseTimestamp(requireKey(object, key));
}

/**
 * Read a timestamp that must be present but may be `null`.
 *
 * @throws {TypeError} If the key is missing, or holds something other than `null` or a timestamp in the format the API sends
 */
export function nullableTimestamp(object: APIObject, key: string): number | null {
	const value = requireKey(object, key);

	return value === null ? null : parseTimestamp(value);
}

/**
 * Read one of a fixed set of strings.
 *
 * @throws {TypeError} If the key is missing or not one of `values`
 */
export function requireOneOf<const T extends string>(object: APIObject, key: string, values: readonly T[], name: string): T {
	const value = requireKey(object, key);
	if (!values.includes(value as T)) {
		throw new TypeError(`${describe(value)} is not a valid ${name}`);
	}

	return value as T;
}

/**
 * Parse a timestamp in the format the API sends, e.g. `2024-01-31T12:30:00.123456Z` or `2024-01-31T14:30:00+02:00`,
 * into the milliseconds since the Unix epoch. Microseconds are truncated to milliseconds.
 *
 * @throws {TypeError} If `value` is not a timestamp in that format, or names a moment that does not exist
 */
export function parseTimestamp(value: unknown): number {
	const groups = typeof value === 'string' ? TIMESTAMP_PATTERN.exec(value)?.groups : undefined;
	if (groups === undefined) {
		throw new TypeError(`${describe(value)} is not a timestamp in the format the Discoin API sends`);
	}

	const [year, month, day, hour, minute, second] = [
		groups['year'],
		groups['month'],
		groups['day'],
		groups['hour'],
		groups['minute'],
		groups['second'],
	].map(Number) as [number, number, number, number, number, number];
	const offsetMinutes = Number(groups['offsetHours'] ?? 0) * 60 + Number(groups['offsetMinutes'] ?? 0);

	// Date.UTC reads the years 0 to 99 as 1900 to 1999, setUTCFullYear does not
	const moment = new Date(0);
	moment.setUTCFullYear(year, month - 1, day);
	moment.setUTCHours(hour, minute, second, Math.trunc(Number(groups['microsecond'] ?? 0) / 1000));

	const exists =
		year >= 1 &&
		moment.getUTCFullYear() === year &&
		moment.getUTCMonth() === month - 1 &&
		moment.getUTCDate() === day &&
		hour <= 23 &&
		minute <= 59 &&
		second <= 59 &&
		offsetMinutes < MINUTES_PER_DAY;
	if (!exists) {
		throw new TypeError(`${describe(value)} is not a moment that exists`);
	}

	const sign = groups['sign'] === '-' ? -1 : 1;

	return moment.getTime() - sign * offsetMinutes * MILLISECONDS_PER_MINUTE;
}

function parseNumber(value: unknown, key: string): number {
	if (typeof value === 'number') {
		return value;
	}

	if (typeof value === 'string' && DECIMAL_PATTERN.test(value.trim())) {
		return Number(value);
	}

	throw new TypeError(`${describe(value)} is not a number as the Discoin API sends for ${key}`);
}

function requireType<T extends 'string' | 'boolean'>(
	object: APIObject,
	key: string,
	type: T,
): T extends 'string' ? string : boolean {
	const value = requireKey(object, key);
	if (typeof value !== type) {
		throw new TypeError(`${describe(value)} is not of the type ${type} the Discoin API sends for ${key}`);
	}

	return value as T extends 'string' ? string : boolean;
}

import { Decimal } from 'decimal.js';
import { InvalidDataError } from './errors.ts';
import type {
	Currency,
	CurrencyLabel,
	EventTransaction,
	Transaction,
	TransactionEvent,
	Trigger,
	UndoneTransaction,
} from './models.ts';

type JsonObject = Readonly<Record<string, unknown>>;

const TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;
const MILLISECOND_DIGITS = 3;

export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch (cause) {
		throw new InvalidDataError('The API sent something that is not JSON', { cause });
	}
}

function asObject(value: unknown, name: string): JsonObject {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new InvalidDataError(`${name} is not an object`);
	}

	return value as JsonObject;
}

function asList(value: unknown, name: string): readonly unknown[] {
	if (!Array.isArray(value)) throw new InvalidDataError(`${name} is not a list`);

	return value;
}

function asNumber(value: unknown, name: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		throw new InvalidDataError(`${name} is missing or not a number`);
	}

	return value;
}

function readString(json: JsonObject, key: string): string {
	const value = json[key];
	if (typeof value !== 'string') throw new InvalidDataError(`${key} is missing or not a string`);

	return value;
}

function readBoolean(json: JsonObject, key: string): boolean {
	const value = json[key];
	if (typeof value !== 'boolean') throw new InvalidDataError(`${key} is missing or not a boolean`);

	return value;
}

function readInteger(json: JsonObject, key: string): number {
	const value = json[key];
	if (!isInteger(value)) throw new InvalidDataError(`${key} is missing or not an integer`);

	return value;
}

function isInteger(value: unknown): value is number {
	return Number.isSafeInteger(value);
}

function readMoney(json: JsonObject, key: string): Decimal {
	return new Decimal(String(asNumber(json[key], key)));
}

function readTimestamp(json: JsonObject, key: string): Date {
	const text = readString(json, key);
	const [, seconds, fraction = ''] = TIMESTAMP_PATTERN.exec(text) ?? [];
	const canonical = `${seconds}.${fraction.slice(0, MILLISECOND_DIGITS).padEnd(MILLISECOND_DIGITS, '0')}Z`;

	const timestamp = new Date(canonical);
	if (Number.isNaN(timestamp.getTime()) || timestamp.toISOString() !== canonical) {
		throw new InvalidDataError(`${key} is not a timestamp: ${text}`);
	}

	return timestamp;
}

function isAbsentOrNull(json: JsonObject, key: string): boolean {
	return json[key] === undefined || json[key] === null;
}

export function decodeCurrency(value: unknown): Currency {
	const json = asObject(value, 'The currency');
	const valueHistory = asList(json.valueHistory, 'valueHistory');

	return Object.freeze({
		id: readString(json, 'id'),
		abbreviation: readString(json, 'abbreviation'),
		name: readString(json, 'name'),
		reserve: readMoney(json, 'reserve'),
		active: readBoolean(json, 'active'),
		change24h: asNumber(json.change24h, 'change24h'),
		valueHistory: Object.freeze(valueHistory.map((item) => asNumber(item, 'An item of valueHistory'))),
	});
}

function decodeCurrencyLabel(json: JsonObject, key: string): CurrencyLabel {
	const label = asObject(json[key], key);

	return Object.freeze({
		abbreviation: readString(label, 'abbreviation'),
		name: readString(label, 'name'),
		removed: readBoolean(label, 'removed'),
	});
}

function readEventTransaction(json: JsonObject): EventTransaction {
	return {
		id: readString(json, 'id'),
		userId: readString(json, 'userId'),
		fromCurrencyId: readString(json, 'fromCurrencyId'),
		toCurrencyId: readString(json, 'toCurrencyId'),
		amount: readMoney(json, 'amount'),
		payout: readMoney(json, 'payout'),
		status: readString(json, 'status'),
		submittedAt: readTimestamp(json, 'submittedAt'),
		handledAt: json.handledAt === null ? null : readTimestamp(json, 'handledAt'),
	};
}

function readTransaction(json: JsonObject): Transaction {
	return {
		...readEventTransaction(json),
		fromCurrency: decodeCurrencyLabel(json, 'fromCurrency'),
		toCurrency: decodeCurrencyLabel(json, 'toCurrency'),
	};
}

export function decodeTransaction(value: unknown): Transaction {
	return Object.freeze(readTransaction(asObject(value, 'The transaction')));
}

export function decodeUndoneTransaction(value: unknown): UndoneTransaction {
	const json = asObject(value, 'The transaction');

	return Object.freeze({ ...readTransaction(json), action: readString(json, 'action') });
}

function decodeTrigger(value: unknown): Trigger {
	const json = asObject(value, 'triggeredBy');

	return Object.freeze({
		kind: readString(json, 'kind'),
		botId: isAbsentOrNull(json, 'botId') ? null : readString(json, 'botId'),
	});
}

export function decodeTransactionEvent(value: unknown): TransactionEvent {
	const json = asObject(value, 'The event');

	return Object.freeze({
		id: readInteger(json, 'id'),
		attempt: readInteger(json, 'attempt'),
		event: readString(json, 'event'),
		test: readBoolean(json, 'test'),
		transaction: Object.freeze(readEventTransaction(asObject(json.transaction, 'The transaction of the event'))),
		triggeredBy: isAbsentOrNull(json, 'triggeredBy') ? null : decodeTrigger(json.triggeredBy),
	});
}

export function decodePayout(value: unknown): Decimal {
	return readMoney(asObject(value, 'The quote'), 'payout');
}

export function decodeItems(value: unknown): readonly unknown[] {
	return asList(value, 'The answer');
}

export function decodeFeedMessage(value: unknown): readonly unknown[] {
	return asList(asObject(value, 'The message').events, 'events');
}

export interface ErrorBody {
	readonly message: string;
	readonly field: string | null;
	readonly maxAmount: Decimal | null;
}

export function decodeErrorBody(value: unknown): ErrorBody {
	const json = asObject(value, 'The error');

	return {
		message: readString(json, 'message'),
		field: isAbsentOrNull(json, 'field') ? null : readString(json, 'field'),
		maxAmount: isAbsentOrNull(json, 'maxAmount') ? null : readMoney(json, 'maxAmount'),
	};
}

export function findId(value: unknown): unknown {
	return typeof value === 'object' && value !== null && 'id' in value ? value.id : undefined;
}

export function findEventId(value: unknown): number | null {
	const id = findId(value);

	return isInteger(id) ? id : null;
}

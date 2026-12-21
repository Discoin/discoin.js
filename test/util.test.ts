import { describe, expect, it } from 'vitest';
import {
	nullableTimestamp,
	optionalString,
	parseTimestamp,
	requireBoolean,
	requireInteger,
	requireKey,
	requireNumber,
	requireNumberArray,
	requireObject,
	requireOneOf,
	requireSnowflake,
	requireString,
	requireTimestamp,
} from '../src/util.ts';

describe('parseTimestamp', () => {
	it.each([
		['2024-01-31T12:30:00Z', '2024-01-31T12:30:00.000Z'],
		['2024-01-31T12:30:00.123456Z', '2024-01-31T12:30:00.123Z'],
		['2024-01-31T12:30:00.999999Z', '2024-01-31T12:30:00.999Z'],
		['2024-01-31T14:30:00+02:00', '2024-01-31T12:30:00.000Z'],
		['2024-01-31T10:00:00-02:30', '2024-01-31T12:30:00.000Z'],
		['2024-01-01T01:00:00.500000+05:45', '2023-12-31T19:15:00.500Z'],
		['2024-02-29T00:00:00Z', '2024-02-29T00:00:00.000Z'],
		['2024-01-31T00:00:00+23:59', '2024-01-30T00:01:00.000Z'],
		['2024-01-31T00:00:00-00:00', '2024-01-31T00:00:00.000Z'],
		['1999-12-31T23:59:59Z', '1999-12-31T23:59:59.000Z'],
	])('parses %s as %s in UTC', (timestamp, iso) => {
		expect(new Date(parseTimestamp(timestamp)).toISOString()).toBe(iso);
	});

	it('reads the years 1 to 99 as themselves, not as 1900 to 1999', () => {
		const moment = new Date(parseTimestamp('0050-06-15T00:00:00Z'));

		expect(moment.getUTCFullYear()).toBe(50);
		expect(moment.getUTCMonth()).toBe(5);
		expect(moment.getUTCDate()).toBe(15);
	});

	it.each([
		['no zone', '2024-01-31T12:30:00'],
		['a lowercase z', '2024-01-31T12:30:00z'],
		['3 fractional digits', '2024-01-31T12:30:00.123Z'],
		['7 fractional digits', '2024-01-31T12:30:00.1234567Z'],
		['an offset without a colon', '2024-01-31T12:30:00+0200'],
		['an offset of hours only', '2024-01-31T12:30:00+02'],
		['offset minutes of 60', '2024-01-31T12:30:00+01:60'],
		['a space for the T', '2024-01-31 12:30:00Z'],
		['a date only', '2024-01-31'],
		['a trailing newline', '2024-01-31T12:30:00Z\n'],
		['leading text', 'x2024-01-31T12:30:00Z'],
		['non-ASCII digits', '٢٠٢٤-01-31T12:30:00Z'],
		['an empty string', ''],
	])('rejects %s', (_case, timestamp) => {
		expect(() => parseTimestamp(timestamp)).toThrow(
			new TypeError(`'${timestamp.replace('\n', '\\n')}' is not a timestamp in the format the Discoin API sends`),
		);
	});

	it.each([
		['February 30', '2024-02-30T00:00:00Z'],
		['February 29 of a common year', '2023-02-29T00:00:00Z'],
		['month 13', '2024-13-01T00:00:00Z'],
		['month 0', '2024-00-10T00:00:00Z'],
		['day 0', '2024-01-00T00:00:00Z'],
		['hour 24', '2024-01-31T24:00:00Z'],
		['minute 60', '2024-01-31T12:60:00Z'],
		['second 60', '2024-01-31T12:30:60Z'],
		['year 0', '0000-01-01T00:00:00Z'],
		['an offset of 24 hours', '2024-01-31T12:30:00+24:00'],
		['an offset above 24 hours', '2024-01-31T12:30:00-99:00'],
	])('rejects %s, which does not exist', (_case, timestamp) => {
		expect(() => parseTimestamp(timestamp)).toThrow(new TypeError(`'${timestamp}' is not a moment that exists`));
	});

	it.each([[null], [undefined], [1_706_704_200_000], [{}]])('rejects %o, which is not a string', (value) => {
		expect(() => parseTimestamp(value)).toThrow(TypeError);
	});
});

describe('readers of API objects', () => {
	const object = {
		text: 'hello',
		flag: false,
		integer: 42,
		float: 1.5,
		numericString: ' -2.5e3 ',
		nothing: null,
		list: [1, '2.5', '.5', '5.'],
		snowflake: '000123456789012345678',
		bigSnowflake: '18446744073709551615',
		snowflakeNumber: 1234,
		timestamp: '2024-01-31T12:30:00Z',
		status: 'Pending',
	};

	it('requireObject accepts only plain JSON objects', () => {
		expect(requireObject(object, 'Thing')).toBe(object);
		expect(() => requireObject(null, 'A thing')).toThrow('A thing is not an object as the Discoin API sends it: null');
		expect(() => requireObject([], 'A thing')).toThrow(TypeError);
		expect(() => requireObject('x', 'A thing')).toThrow(TypeError);
	});

	it('requireKey throws for a missing key, like a KeyError, and accepts any value', () => {
		expect(requireKey(object, 'nothing')).toBeNull();
		expect(() => requireKey(object, 'missing')).toThrow(new TypeError('The Discoin API sent no missing'));
		expect(() => requireKey(Object.create({ inherited: 1 }) as Record<string, unknown>, 'inherited')).toThrow(TypeError);
	});

	it('requireString and requireBoolean check the type', () => {
		expect(requireString(object, 'text')).toBe('hello');
		expect(requireBoolean(object, 'flag')).toBe(false);
		expect(() => requireString(object, 'integer')).toThrow(
			new TypeError('42 is not of the type string the Discoin API sends for integer'),
		);
		expect(() => requireBoolean(object, 'text')).toThrow(TypeError);
	});

	it('optionalString accepts a string, null or nothing', () => {
		expect(optionalString(object, 'text')).toBe('hello');
		expect(optionalString(object, 'nothing')).toBeNull();
		expect(optionalString(object, 'missing')).toBeNull();
		expect(() => optionalString(object, 'integer')).toThrow(TypeError);
	});

	it('requireInteger accepts only safe integers, like isinstance(value, int)', () => {
		expect(requireInteger(object, 'integer')).toBe(42);
		expect(() => requireInteger(object, 'float')).toThrow(new TypeError('1.5 is not of the type int the Discoin API sends for float'));
		expect(() => requireInteger({ id: '42' }, 'id')).toThrow(TypeError);
		expect(() => requireInteger({ id: 2 ** 53 }, 'id')).toThrow(TypeError);
	});

	it('requireNumber accepts numbers and numeric strings, like float()', () => {
		expect(requireNumber(object, 'float')).toBe(1.5);
		expect(requireNumber(object, 'numericString')).toBe(-2500);
		expect(requireNumberArray(object, 'list')).toEqual([1, 2.5, 0.5, 5]);
		expect(Object.isFrozen(requireNumberArray(object, 'list'))).toBe(true);
	});

	it.each([[''], ['  '], ['abc'], ['1,5'], ['0x10'], ['Infinity'], ['1_000'], [null], [true], [[1]]])(
		'requireNumber rejects %o',
		(value) => {
			expect(() => requireNumber({ amount: value }, 'amount')).toThrow(TypeError);
		},
	);

	it('requireNumberArray rejects what is not a list of numbers', () => {
		expect(() => requireNumberArray({ list: '1,2' }, 'list')).toThrow("'1,2' is not a list as the Discoin API sends for list");
		expect(() => requireNumberArray({ list: [1, 'x'] }, 'list')).toThrow(TypeError);
	});

	it('requireSnowflake returns Discord IDs as canonical strings, also above 2^53', () => {
		expect(requireSnowflake(object, 'snowflake')).toBe('123456789012345678');
		expect(requireSnowflake(object, 'bigSnowflake')).toBe('18446744073709551615');
		expect(requireSnowflake(object, 'snowflakeNumber')).toBe('1234');
		expect(requireSnowflake({ userId: ' 42 ' }, 'userId')).toBe('42');
	});

	it.each([['-1'], ['1.5'], ['12a'], [''], [-1], [1.5], [2 ** 53], [null], [123n]])('requireSnowflake rejects %o', (value) => {
		expect(() => requireSnowflake({ userId: value }, 'userId')).toThrow(TypeError);
	});

	it('requireTimestamp and nullableTimestamp read timestamps', () => {
		expect(requireTimestamp(object, 'timestamp')).toBe(Date.UTC(2024, 0, 31, 12, 30));
		expect(nullableTimestamp(object, 'timestamp')).toBe(Date.UTC(2024, 0, 31, 12, 30));
		expect(nullableTimestamp(object, 'nothing')).toBeNull();
		expect(() => nullableTimestamp(object, 'missing')).toThrow(TypeError);
		expect(() => requireTimestamp(object, 'nothing')).toThrow(TypeError);
	});

	it('requireOneOf accepts only the listed values', () => {
		expect(requireOneOf(object, 'status', ['Pending', 'Completed'], 'TransactionStatus')).toBe('Pending');
		expect(() => requireOneOf({ status: 'Lost' }, 'status', ['Pending'], 'TransactionStatus')).toThrow(
			new TypeError("'Lost' is not a valid TransactionStatus"),
		);
	});
});

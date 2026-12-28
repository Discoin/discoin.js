import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import * as discoin from '../src/index.ts';
import { DiscoinClient, type DiscoinClientOptions } from '../src/index.ts';
import { version } from '../src/version.ts';
import { fakeLogger, TEST_TOKEN, TOKEN } from './helpers/bot.ts';

const TEST_TOKEN_WARNING = 'This client uses a Discoin test token. Its transactions are simulated and no coins move.';

function creationError(options: Partial<DiscoinClientOptions>): unknown {
	try {
		new DiscoinClient({ token: TOKEN, ...options });
	} catch (error) {
		return error;
	}

	return undefined;
}

describe('creating a client', () => {
	it('23. warns once about a test token', () => {
		const logger = fakeLogger();

		new DiscoinClient({ token: TEST_TOKEN, logger });

		expect(logger.warn.mock.calls).toEqual([[TEST_TOKEN_WARNING]]);
		expect(logger.info).not.toHaveBeenCalled();
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('23. logs nothing for another token', () => {
		const logger = fakeLogger();

		new DiscoinClient({ token: TOKEN, logger });

		expect(logger.warn).not.toHaveBeenCalled();
		expect(logger.info).not.toHaveBeenCalled();
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('logs to the console by default', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		new DiscoinClient({ token: TEST_TOKEN });

		expect(warn).toHaveBeenCalledExactlyOnceWith(TEST_TOKEN_WARNING);
	});

	it.each(['', `${TOKEN}\n`, `${TOKEN} `, `${TOKEN}é`])('24. refuses the token %j without showing it', (token) => {
		const error = creationError({ token });

		expect(error).toBeInstanceOf(TypeError);
		expect(String(error)).not.toContain(TOKEN);
	});

	it('24. refuses a missing token', () => {
		expect(creationError({ token: undefined as unknown as string })).toBeInstanceOf(TypeError);
	});

	it.each(['', 'discoin.dev/api', 'ftp://discoin.dev/api'])('refuses the base URL %j', (baseUrl) => {
		expect(creationError({ baseUrl })).toBeInstanceOf(TypeError);
	});

	it.each([
		{ timeoutSeconds: 0 },
		{ timeoutSeconds: -1 },
		{ timeoutSeconds: Number.NaN },
		{ timeoutSeconds: Number.POSITIVE_INFINITY },
		{ timeoutSeconds: '30' as unknown as number },
		{ maxRetries: -1 },
		{ maxRetries: 1.5 },
	])('refuses $timeoutSeconds seconds and $maxRetries retries', (options) => {
		expect(creationError(options)).toBeInstanceOf(RangeError);
	});
});

describe('the package', () => {
	it('has the version of package.json', async () => {
		const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

		expect(version).toBe(manifest.version);
	});

	it('exports nothing else than the specification names', () => {
		expect(Object.keys(discoin).sort()).toEqual([
			'ApiError',
			'Decimal',
			'DiscoinClient',
			'DiscoinError',
			'EventName',
			'InvalidDataError',
			'NetworkError',
			'OutcomeUnknownError',
			'TransactionStatus',
			'TriggerKind',
			'UndoneAction',
		]);
	});
});

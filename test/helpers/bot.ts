import { expect, onTestFinished, vi } from 'vitest';
import {
	DiscoinClient,
	type DiscoinClientOptions,
	type EventTransaction,
	type Transaction,
	TransactionStatus,
	type UndoneTransaction,
} from '../../src/index.ts';

export const TOKEN = 'dsc_live_secret';
export const TEST_TOKEN = 'dsc_test_secret';

export function fakeLogger() {
	return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

type Received = typeof TransactionStatus.Completed | typeof TransactionStatus.Refunded;

/**
 * A bot that records what `run` hands over.
 */
export class RecordingBot extends DiscoinClient {
	readonly log: ReturnType<typeof fakeLogger>;
	readonly received = vi.fn(async (_transaction: Transaction): Promise<Received> => TransactionStatus.Completed);
	readonly undone = vi.fn(async (_transaction: UndoneTransaction): Promise<void> => {});
	readonly paid = vi.fn(async (_transaction: EventTransaction): Promise<void> => {});

	constructor(options: Partial<DiscoinClientOptions>) {
		const logger = fakeLogger();
		super({ token: TOKEN, logger, ...options });
		this.log = logger;
	}

	override onTransactionReceived(transaction: Transaction): Promise<Received> {
		return this.received(transaction);
	}

	override onTransactionUndone(transaction: UndoneTransaction): Promise<void> {
		return this.undone(transaction);
	}

	override onTransactionPaid(transaction: EventTransaction): Promise<void> {
		return this.paid(transaction);
	}
}

export interface Running {
	readonly ended: Promise<void>;
	stop(): void;
	expectStop(): Promise<void>;
}

export function start(bot: DiscoinClient): Running {
	const controller = new AbortController();
	const ended = bot.run({ signal: controller.signal });
	const stop = (): void => controller.abort(new Error('stopped by the test'));

	ended.catch(() => {});
	onTestFinished(stop);

	return {
		ended,
		stop,
		expectStop: async () => {
			stop();
			await expect(ended).rejects.toThrow('stopped by the test');
		},
	};
}

export function eventually(check: () => void): Promise<void> {
	return vi.waitFor(check, { interval: 5, timeout: 4000 });
}

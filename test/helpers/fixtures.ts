export const ABC_ID = '11111111-1111-4111-8111-111111111111';
export const XYZ_ID = '22222222-2222-4222-8222-222222222222';
export const TRANSACTION_ID = '33333333-3333-4333-8333-333333333333';
export const USER_ID = '123456789012345678';
export const BOT_ID = '44444444-4444-4444-8444-444444444444';

/**
 * A currency as `GET /currencies` sends it.
 */
export function currencyData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: ABC_ID,
		abbreviation: 'ABC',
		name: 'Alphabet Coins',
		valueHistory: [0.5, '0.75', 1],
		reserve: '1000000.5',
		active: true,
		change24h: -0.25,
		...overrides,
	};
}

/**
 * A transaction as the transaction routes send it, from ABC to XYZ.
 */
export function transactionData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		...feedTransactionData(),
		fromCurrency: { abbreviation: 'ABC', name: 'Alphabet Coins', removed: false },
		toCurrency: { abbreviation: 'XYZ', name: 'Zed Bucks', removed: false },
		...overrides,
	};
}

/**
 * A transaction as the events of the feed carry it, without currency labels.
 */
export function feedTransactionData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: TRANSACTION_ID,
		fromCurrencyId: ABC_ID,
		toCurrencyId: XYZ_ID,
		amount: '100.5',
		payout: 50.25,
		userId: USER_ID,
		status: 'Pending',
		submittedAt: '2024-01-31T12:30:00.123456Z',
		handledAt: null,
		...overrides,
	};
}

/**
 * An event as `POST /events/claim` sends it, on its first claim.
 */
export function eventData(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id,
		event: 'transaction.created',
		attempt: 1,
		test: false,
		transaction: feedTransactionData({ id: `transaction-${id}` }),
		...overrides,
	};
}

/**
 * The body of `POST /events/claim`.
 */
export function eventsBody(...ids: number[]): { events: Record<string, unknown>[] } {
	return { events: ids.map((id) => eventData(id)) };
}

/**
 * The IDs `from` to `to`, both included.
 */
export function range(from: number, to: number): number[] {
	return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

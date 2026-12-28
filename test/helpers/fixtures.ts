export const TRANSACTION_ID = '019a7c3e-5b21-7a4f-9c3d-2e81f0a9b6d4';
export const OAT_ID = '0198a1c2-7f3e-7b10-9a4d-3c5e8f1b2a60';
export const TKT_ID = '0198a1c2-7f3e-7c22-8b5e-4d6f9a2c3b71';
export const USER_ID = '412358906715234305';

export type Json = Readonly<Record<string, unknown>>;

export const transactionJson: Json = {
	id: TRANSACTION_ID,
	fromCurrencyId: OAT_ID,
	toCurrencyId: TKT_ID,
	amount: 250.0,
	payout: 23.5,
	status: 'Pending',
	submittedAt: '2026-11-20T14:02:11Z',
	handledAt: null,
	fromCurrency: { abbreviation: 'OAT', name: 'Oats', removed: false },
	toCurrency: { abbreviation: 'TKT', name: 'Tickets', removed: false },
	userId: USER_ID,
};

export const undoneJson: Json = { ...transactionJson, action: 'GiveBack' };

export const oatJson: Json = {
	id: OAT_ID,
	abbreviation: 'OAT',
	name: 'Oats',
	reserve: 1250000.0,
	active: true,
	change24h: 0.0213,
	valueHistory: [0.97, 0.99, 1.02, 1.01, 1.04],
};

export const tktJson: Json = { ...oatJson, id: TKT_ID, abbreviation: 'TKT', name: 'Tickets' };

export const eventTransactionJson: Json = {
	id: TRANSACTION_ID,
	userId: USER_ID,
	fromCurrencyId: OAT_ID,
	toCurrencyId: TKT_ID,
	amount: 250.0,
	payout: 23.5,
	status: 'Pending',
	submittedAt: '2026-11-20T14:02:11.507000Z',
	handledAt: null,
};

export const eventJson: Json = {
	id: 41,
	attempt: 1,
	event: 'transaction.created',
	test: false,
	transaction: eventTransactionJson,
};

export function without(json: Json, key: string): Json {
	return Object.fromEntries(Object.entries(json).filter(([name]) => name !== key));
}

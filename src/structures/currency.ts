import {
	type APIObject,
	requireBoolean,
	requireNumber,
	requireNumberArray,
	requireObject,
	requireString,
} from '../util.ts';

/**
 * The label of a currency inside a {@link Transaction}.
 */
export class CurrencyLabel {
	/** The 3 letter code of the currency. */
	readonly abbreviation: string;
	/** The provided name of the currency. */
	readonly name: string;
	/** If the currency has been removed from Discoin. */
	readonly removed: boolean;

	/**
	 * @throws {TypeError} If `data` is not a currency label as the API sends it
	 */
	constructor(data: unknown) {
		const label: APIObject = requireObject(data, 'A currency label');
		this.abbreviation = requireString(label, 'abbreviation');
		this.name = requireString(label, 'name');
		this.removed = requireBoolean(label, 'removed');
	}

	/**
	 * @returns `CurrencyLabel(<abbreviation>)`
	 */
	toString(): string {
		return `CurrencyLabel(${this.abbreviation})`;
	}
}

/**
 * A currency of Discoin.
 */
export class Currency {
	/** The UUID of the currency. */
	readonly id: string;
	/** The 3 letter code of the currency. */
	readonly abbreviation: string;
	/** The provided name of the currency. */
	readonly name: string;
	/** Up to 8 daily values of the currency, oldest first. */
	readonly valueHistory: readonly number[];
	/** The amount of currency trade left. */
	readonly reserve: number;
	/** If the currency is active. */
	readonly active: boolean;
	/** The change of the currency in the last 24 hours. */
	readonly change24h: number;

	/**
	 * @throws {TypeError} If `data` is not a currency as the API sends it
	 */
	constructor(data: unknown) {
		const currency: APIObject = requireObject(data, 'A currency');
		this.id = requireString(currency, 'id');
		this.abbreviation = requireString(currency, 'abbreviation');
		this.name = requireString(currency, 'name');
		this.valueHistory = requireNumberArray(currency, 'valueHistory');
		this.reserve = requireNumber(currency, 'reserve');
		this.active = requireBoolean(currency, 'active');
		this.change24h = requireNumber(currency, 'change24h');
	}

	/**
	 * The latest recorded value, the last entry of {@link valueHistory}. `null` if the history is empty.
	 */
	get value(): number | null {
		return this.valueHistory.at(-1) ?? null;
	}

	/**
	 * @returns `Currency(<abbreviation>)`
	 */
	toString(): string {
		return `Currency(${this.abbreviation})`;
	}
}

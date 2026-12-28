import { Decimal } from 'decimal.js';

const LARGEST_EXPONENT = 100;

export function moneyToText(amount: Decimal): string {
	if (!Decimal.isDecimal(amount)) {
		throw new TypeError('The amount must be a Decimal');
	}

	if (Math.abs(amount.e) > LARGEST_EXPONENT) {
		throw new RangeError(`The exponent of the amount must be from -${LARGEST_EXPONENT} to ${LARGEST_EXPONENT}`);
	}

	return amount.toFixed();
}

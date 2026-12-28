import { describe, expect, it } from 'vitest';
import { clock } from '../src/clock.ts';

describe('clock', () => {
	it('counts seconds', () => {
		expect(clock.now()).toBeCloseTo(performance.now() / 1000, 1);
	});

	it('sleeps until the time is over', async () => {
		await expect(clock.sleep(0)).resolves.toBeUndefined();
	});

	it('ends a sleep with the reason of the signal', async () => {
		const controller = new AbortController();
		const reason = new Error('never mind');

		const sleeping = clock.sleep(1000, controller.signal);
		controller.abort(reason);

		await expect(sleeping).rejects.toBe(reason);
	});
});

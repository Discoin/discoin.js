import { vi } from 'vitest';
import { clock } from '../../src/clock.ts';

/**
 * Replaces the waits of the library. A sleep is recorded and passes at once, unless sleeps are held. A deadline only
 * passes when the test says so.
 */
export class FakeClock {
	seconds = 1000;
	holdsSleeps = false;
	readonly sleeps: number[] = [];
	readonly deadlines: number[] = [];
	#passDeadline: () => void = () => {};

	constructor() {
		vi.spyOn(clock, 'now').mockImplementation(() => this.seconds);
		vi.spyOn(clock, 'sleep').mockImplementation(async (seconds, signal) => {
			this.sleeps.push(seconds);
			if (this.holdsSleeps) await untilAborted(signal);
		});
		vi.spyOn(clock, 'deadline').mockImplementation((seconds, signal) => {
			this.deadlines.push(seconds);
			const { promise, resolve } = Promise.withResolvers<void>();
			this.#passDeadline = resolve;

			return Promise.race([promise, untilAborted(signal)]);
		});
	}

	passDeadline(): void {
		this.#passDeadline();
	}
}

function untilAborted(signal: AbortSignal | undefined): Promise<never> {
	return new Promise((_resolve, reject) => {
		signal?.addEventListener('abort', () => reject(signal.reason));
	});
}

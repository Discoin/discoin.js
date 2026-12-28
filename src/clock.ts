import { setTimeout } from 'node:timers/promises';

const MILLISECONDS_PER_SECOND = 1000;

async function elapse(seconds: number, signal?: AbortSignal): Promise<void> {
	try {
		await setTimeout(seconds * MILLISECONDS_PER_SECOND, undefined, { signal });
	} catch {
		throw signal?.reason;
	}
}

interface Clock {
	now(): number;
	sleep(seconds: number, signal?: AbortSignal): Promise<void>;
	deadline(seconds: number, signal?: AbortSignal): Promise<void>;
}

/**
 * Every wait of the library, in seconds. Tests replace these functions. `sleep` is a wait between two tries and
 * `deadline` a limit on something else, so that tests can tell them apart.
 */
export const clock: Clock = {
	now: () => performance.now() / MILLISECONDS_PER_SECOND,
	sleep: elapse,
	deadline: elapse,
};

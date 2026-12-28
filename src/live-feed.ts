import { clock } from './clock.ts';
import { decodeFeedMessage, parseJson } from './decode.ts';
import { USER_AGENT } from './http.ts';

const LONGEST_SILENCE_SECONDS = 60;
const NORMAL_CLOSURE = 1000;
const MILLISECONDS_PER_SECOND = 1000;

export interface LiveFeedOptions {
	readonly baseUrl: string;
	readonly token: string;
	readonly timeoutSeconds: number;
	readonly signal: AbortSignal | undefined;
}

export interface LiveFeedEnd {
	readonly code: number | null;
	readonly reason: string;
}

type FeedMessage = readonly unknown[];

function interruption(reason: string): LiveFeedEnd {
	return { code: null, reason };
}

/**
 * One connection to the live feed.
 */
export class LiveFeed {
	readonly #signal: AbortSignal | undefined;
	readonly #socket: WebSocket;
	readonly #connectTimer: NodeJS.Timeout;
	readonly #messages: FeedMessage[] = [];
	#isOpen = false;
	#end: LiveFeedEnd | null = null;
	#change = Promise.withResolvers<void>();

	constructor({ baseUrl, token, timeoutSeconds, signal }: LiveFeedOptions) {
		this.#signal = signal;
		this.#socket = new WebSocket(`${baseUrl.replace(/^http/i, 'ws')}/events/live`, {
			headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT },
		});
		this.#connectTimer = setTimeout(
			() => this.#finish(interruption(`no connection in ${timeoutSeconds} seconds`)),
			timeoutSeconds * MILLISECONDS_PER_SECOND,
		);

		this.#socket.addEventListener('open', () => this.#opened());
		this.#socket.addEventListener('message', ({ data }) => this.#receive(data));
		// Node 22 sends no close event when no connection could be made
		this.#socket.addEventListener('error', () => this.#finish(interruption('the connection failed')));
		this.#socket.addEventListener('close', ({ code, reason }) => {
			this.#finish({ code, reason });
		});
		signal?.addEventListener('abort', this.#onAbort);
	}

	/** Hands over the messages in order, one at a time, until the connection ends. Then closes it. */
	async follow(handle: (message: FeedMessage) => Promise<void>): Promise<LiveFeedEnd> {
		try {
			for (;;) {
				this.#signal?.throwIfAborted();

				const message = this.#messages.shift();
				if (message) await handle(message);
				else if (this.#end) return this.#end;
				else await this.#nextChange();
			}
		} finally {
			this.#close();
		}
	}

	readonly #onAbort = (): void => this.#wake();

	#opened(): void {
		clearTimeout(this.#connectTimer);
		this.#isOpen = true;
		this.#wake();
	}

	#receive(data: unknown): void {
		if (this.#end) return;

		try {
			this.#messages.push(decodeFeedMessage(parseJson(String(data))));
			this.#wake();
		} catch (error) {
			this.#finish(interruption(`a message can't be read, ${error}`));
		}
	}

	#finish(end: LiveFeedEnd): void {
		this.#end ??= end;
		this.#wake();
	}

	async #nextChange(): Promise<void> {
		this.#change = Promise.withResolvers<void>();
		const { promise } = this.#change;

		await (this.#isOpen ? this.#orSilence(promise) : promise);
	}

	#wake(): void {
		this.#change.resolve();
	}

	async #orSilence(change: Promise<void>): Promise<void> {
		const heard = new AbortController();
		const silence = clock
			.deadline(LONGEST_SILENCE_SECONDS, heard.signal)
			.then(() => this.#finish(interruption(`no message for ${LONGEST_SILENCE_SECONDS} seconds`)));

		await Promise.race([change, silence]);
		heard.abort();
	}

	#close(): void {
		clearTimeout(this.#connectTimer);
		this.#signal?.removeEventListener('abort', this.#onAbort);
		this.#socket.close(NORMAL_CLOSURE);
	}
}

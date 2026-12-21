import type { DiscoinClient } from './client.ts';
import { DiscoinEvents } from './constants.ts';

const PREFIX = '[discoin.js]';

/**
 * Emit `message` as a warning of the client. Without a `warn` listener it goes to `console.warn`, like discoin.py logs
 * a warning.
 */
export function emitWarning(client: DiscoinClient, message: string): void {
	try {
		if (client.listenerCount(DiscoinEvents.Warn) > 0) {
			client.emit(DiscoinEvents.Warn, message);

			return;
		}
	} catch (listenerError) {
		console.error(`${PREFIX} A ${DiscoinEvents.Warn} listener threw:`, listenerError);

		return;
	}

	console.warn(`${PREFIX} ${message}`);
}

/**
 * Emit `error` as an error of the client. Without an `error` listener it goes to `console.error` with `context`, so it
 * can never crash the process like an unhandled `error` event of an `EventEmitter` does.
 */
export function emitError(client: DiscoinClient, error: Error, context: string): void {
	try {
		if (client.listenerCount(DiscoinEvents.Error) > 0) {
			client.emit(DiscoinEvents.Error, error);

			return;
		}
	} catch (listenerError) {
		console.error(`${PREFIX} An ${DiscoinEvents.Error} listener threw:`, listenerError);

		return;
	}

	console.error(`${PREFIX} ${context}`, error);
}

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';
import { type Json, oatJson, tktJson } from './fixtures.ts';

export const FEED_PATH = '/api/events/live';

export interface RecordedRequest {
	readonly method: string;
	readonly url: string;
	readonly headers: IncomingMessage['headers'];
	readonly body: unknown;
}

export type Answer = (response: ServerResponse) => void;

export function json(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Answer {
	return (response) => {
		response.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
	};
}

export function text(status: number, body: string): Answer {
	return (response) => {
		response.writeHead(status, { 'Content-Type': 'text/html' }).end(body);
	};
}

export const noContent: Answer = (response) => {
	response.writeHead(204, { 'Content-Type': 'application/json' }).end();
};

export const hangUp: Answer = (response) => {
	response.destroy();
};

export const neverAnswer: Answer = () => {};

export function breakOff(status: number): Answer {
	return (response) => {
		response.writeHead(status, { 'Content-Length': '1000' });
		response.write('{"message": "cut', () => response.destroy());
	};
}

/**
 * One connection of the live feed, from the side of the API.
 */
export class FeedConnection {
	readonly request: IncomingMessage;
	readonly closeCode: Promise<number>;
	readonly #socket: WebSocket;

	constructor(socket: WebSocket, request: IncomingMessage) {
		this.request = request;
		this.#socket = socket;
		this.closeCode = new Promise((resolve) => {
			socket.on('close', resolve);
		});
	}

	send(...events: readonly unknown[]): void {
		this.sendRaw(JSON.stringify({ events }));
	}

	sendRaw(data: string | Buffer): void {
		this.#socket.send(data);
	}

	close(code: number, reason: string): void {
		this.#socket.close(code, reason);
	}

	drop(): void {
		this.#socket.terminate();
	}
}

/**
 * A local HTTP and WebSocket server that answers like the API.
 */
export class FakeApi {
	readonly requests: RecordedRequest[] = [];
	readonly baseUrl: string;
	readonly #answers = new Map<string, Answer[]>();
	readonly #server = createServer((request, response) => this.#receive(request, response));
	readonly #connections: FeedConnection[] = [];
	#connected: () => void = () => {};

	private constructor() {
		this.#server.listen(0, '127.0.0.1');
		this.baseUrl = '';
	}

	static async start(): Promise<FakeApi> {
		const api = new FakeApi();
		await new Promise((resolve) => api.#server.once('listening', resolve));
		const { port } = api.#server.address() as AddressInfo;
		Object.assign(api, { baseUrl: `http://127.0.0.1:${port}/api` });

		const feed = new WebSocketServer({ server: api.#server, path: FEED_PATH });
		feed.on('connection', (socket, request) => {
			api.#connections.push(new FeedConnection(socket, request));
			api.#connected();
		});

		api.on('GET /currencies/OAT', json(200, oatJson));
		api.on('GET /currencies/oat', json(200, oatJson));
		api.on('GET /currencies/TKT', json(200, tktJson));

		onTestFinished(() => {
			for (const socket of feed.clients) socket.terminate();
			api.#server.closeAllConnections();
			api.stopListening();
		});

		return api;
	}

	/** Answers a route, given without its query. The last answer repeats. */
	on(route: string, ...answers: readonly Answer[]): void {
		this.#answers.set(route, [...answers]);
	}

	lists(pending: readonly Json[], undone: readonly Json[]): void {
		this.on('GET /transactions/pending', json(200, pending));
		this.on('GET /transactions/undone', json(200, undone));
	}

	/** The requests as `GET /path?query`. */
	get routes(): string[] {
		return this.requests.map(({ method, url }) => `${method} ${url.replace('/api', '')}`);
	}

	count(route: string): number {
		return this.routes.filter((sent) => sent.split('?')[0] === route).length;
	}

	async nextConnection(): Promise<FeedConnection> {
		for (;;) {
			const connection = this.#connections.shift();
			if (connection) return connection;

			await new Promise<void>((resolve) => {
				this.#connected = resolve;
			});
		}
	}

	stopListening(): void {
		this.#server.close();
	}

	#receive(request: IncomingMessage, response: ServerResponse): void {
		const { method = '', url = '', headers } = request;
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => chunks.push(chunk));
		request.on('end', () => {
			const body = Buffer.concat(chunks).toString();
			this.requests.push({ method, url, headers, body: body === '' ? undefined : JSON.parse(body) });
			this.#answer(`${method} ${url.replace('/api', '').split('?')[0]}`)(response);
		});
	}

	#answer(route: string): Answer {
		const answers = this.#answers.get(route) ?? [];
		const answer = answers.length > 1 ? answers.shift() : answers[0];

		return answer ?? json(404, { status: 404, message: `Nothing at ${route}.`, field: null });
	}
}

export async function refusingUrl(): Promise<string> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise((resolve) => server.close(resolve));

	return `http://127.0.0.1:${port}/api`;
}

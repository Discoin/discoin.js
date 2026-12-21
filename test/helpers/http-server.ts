import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A request the local server received, with its JSON body parsed.
 */
export interface ServerRequest {
	readonly method: string;
	readonly url: string;
	readonly headers: IncomingMessage['headers'];
	readonly body: unknown;
}

export type Handler = (request: ServerRequest, response: ServerResponse) => void;

/**
 * A real HTTP server on a free local port, to send real `fetch` requests to.
 */
export class LocalServer {
	readonly requests: ServerRequest[] = [];
	readonly #server: Server;
	#handler: Handler = (_request, response) => {
		response.writeHead(500).end();
	};

	private constructor(server: Server) {
		this.#server = server;
	}

	static async start(): Promise<LocalServer> {
		const local: LocalServer = new LocalServer(
			createServer((request, response) => {
				let raw = '';
				request.setEncoding('utf8');
				request.on('data', (chunk: string) => {
					raw += chunk;
				});
				request.on('end', () => {
					const recorded: ServerRequest = {
						method: request.method ?? '',
						url: request.url ?? '',
						headers: request.headers,
						body: raw === '' ? undefined : (JSON.parse(raw) as unknown),
					};
					local.requests.push(recorded);
					local.#handler(recorded, response);
				});
			}),
		);

		await new Promise<void>((resolve) => local.#server.listen(0, '127.0.0.1', resolve));

		return local;
	}

	/**
	 * The base URL of the fake API on this server.
	 */
	get api(): string {
		return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/api`;
	}

	handle(handler: Handler): void {
		this.#handler = handler;
	}

	async close(): Promise<void> {
		this.#server.closeAllConnections();
		await new Promise<void>((resolve, reject) => this.#server.close((error) => (error ? reject(error) : resolve())));
	}
}

/**
 * Send a JSON response.
 */
export function sendJSON(response: ServerResponse, status: number, body: unknown): void {
	response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

/**
 * A local URL that refuses connections: a port that was free a moment ago.
 */
export async function refusingApi(): Promise<string> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));

	return `http://127.0.0.1:${port}/api`;
}

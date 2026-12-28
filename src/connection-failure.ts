const NEVER_CONNECTED_CODES: ReadonlySet<string> = new Set([
	'EADDRNOTAVAIL',
	'EAI_AGAIN',
	'ECONNREFUSED',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'ENOTFOUND',
	'CERT_HAS_EXPIRED',
	'CERT_NOT_YET_VALID',
	'CERT_REJECTED',
	'CERT_REVOKED',
	'CERT_SIGNATURE_FAILURE',
	'CERT_UNTRUSTED',
	'DEPTH_ZERO_SELF_SIGNED_CERT',
	'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
	'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
	'ERR_SSL_UNSUPPORTED_PROTOCOL',
	'ERR_SSL_WRONG_VERSION_NUMBER',
	'ERR_TLS_CERT_ALTNAME_INVALID',
	'INVALID_CA',
	'SELF_SIGNED_CERT_IN_CHAIN',
	'UNABLE_TO_GET_ISSUER_CERT',
	'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
	'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

function errorCodes(error: unknown): string[] {
	if (error instanceof AggregateError) return error.errors.flatMap(errorCodes);
	if (!(error instanceof Error)) return [];
	if ('code' in error && typeof error.code === 'string') return [error.code];

	return errorCodes(error.cause);
}

export function describeConnectionFailure(error: unknown): string {
	const codes = new Set(errorCodes(error));
	const reason = codes.size > 0 ? [...codes].join(', ') : String(error);

	return `Discoin gave no answer: ${reason}`;
}

export function neverConnected(error: unknown): boolean {
	const codes = errorCodes(error);

	return codes.length > 0 && codes.every((code) => NEVER_CONNECTED_CODES.has(code));
}

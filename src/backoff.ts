const LONGEST_WAIT_SECONDS = 30;

export function backoffSeconds(retry: number): number {
	return Math.min(2 ** (retry - 1), LONGEST_WAIT_SECONDS);
}

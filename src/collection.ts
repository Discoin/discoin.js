import type { Collection as CollectionClass } from '@discordjs/collection';
import { createRequire } from 'node:module';

// discord.js is CommonJS, so it loads the CommonJS build of @discordjs/collection. An import would load its ES module
// build, a second copy of the class, and `instanceof Collection` would fail on our collections for discord.js. Requiring
// it loads the same build as discord.js, so both share one class
const require = createRequire(import.meta.url);

/**
 * The `Collection` of `@discordjs/collection`: a `Map` with array-like methods such as `filter()`, `map()` and `first()`.
 * It is the same class that discord.js exports.
 */
export const Collection: typeof CollectionClass = (require('@discordjs/collection') as typeof import('@discordjs/collection'))
	.Collection;

/**
 * A `Collection` from `K` to `V`.
 */
export type Collection<K, V> = CollectionClass<K, V>;

/**
 * Optional peer dependencies.
 *
 * Redis, RabbitMQ, NATS and the native compression codecs are optional peers:
 * an application installs the ones it uses, and the package loads each only
 * when a feature that needs it starts. Importing the package never loads them.
 */

/** Thrown when a feature needs an optional package that is not installed. */
export class MissingPeerDependencyError extends Error {
  readonly code = 'MISSING_PEER_DEPENDENCY';

  constructor(
    /** The package to install. */
    readonly packageName: string,
    /** What needed it, for example `RabbitMQEventBus`. */
    readonly feature: string,
    options?: { cause?: unknown },
  ) {
    super(
      `${feature} needs the optional package "${packageName}", which is not installed. ` +
        `Install it with: npm install ${packageName}`,
      options,
    );
    this.name = 'MissingPeerDependencyError';
  }
}

/**
 * Load an optional peer. `load` must be a literal `() => import('name')` so
 * bundlers can see the dependency.
 *
 * @throws MissingPeerDependencyError when the package cannot be found.
 */
export async function importPeer<T>(
  packageName: string,
  feature: string,
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isMissingModule(error, packageName)) {
      throw new MissingPeerDependencyError(packageName, feature, { cause: error });
    }
    throw error;
  }
}

function isMissingModule(error: unknown, packageName: string): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return false;
  return String((error as Error).message).includes(packageName);
}

/** The callable part of a module, whether it was loaded as ESM or as CommonJS. */
export function moduleExports<T extends object>(module: T | { default: T }): T {
  const candidate = module as T & { default?: T };
  return candidate.default !== undefined && typeof candidate.default === 'object'
    ? (candidate.default as T)
    : candidate;
}

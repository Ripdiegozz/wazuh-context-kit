/**
 * The one failure value the application layer raises on purpose.
 *
 * A use case throws `AppError` for a condition it can name — a missing
 * `sources.yml`, git absent from PATH, an unreachable indexer, a gate that
 * failed — and the CLI turns it into `wazuh-ctx <command>: <message>` on stderr
 * plus `exitCode`. Anything else a use case lets escape is a bug: the CLI's
 * top-level handler reports it as `internal error` with exit 70, never
 * reworded here and never disguised as one of the codes below.
 *
 * Exit codes follow the CLI's contract: 1 a gate failed, 2 environment/fatal,
 * 64 usage. 70 is reserved for bugs and is never an `AppError`'s.
 */
export class AppError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 2) {
    super(message);
    this.name = "AppError";
    this.exitCode = exitCode;
  }
}

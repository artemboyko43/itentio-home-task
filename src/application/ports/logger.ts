// Where a use case writes a line for an operator. Any logger with these two
// methods fits.
export interface AppLogger {
  log(message: string): void;
  error(message: string): void;
}

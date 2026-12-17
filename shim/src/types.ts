// The shim's MCP boundary. transport.mjs owns the wire; here we name only the fields the shim
// reads, so Send handling is not a pile of `any`.

/** A board Send / inbox record. The server owns the shape. */
export interface SendRecord {
  id?: string | number;
  sent?: string | number;
  to?: string;
  from?: string;
  content?: string;
  note?: string;
  text?: string;
  meta?: SendRecord;
  [key: string]: unknown;
}

/** A Send after protocol.mjs normalised it: the one shape the rest of the shim handles. */
export interface Send {
  id?: string;
  from?: string;
  to?: string;
  text?: string;
  raw: unknown;
}

export interface ToolCallResult {
  text: string;
  isError: boolean;
  raw: unknown;
}

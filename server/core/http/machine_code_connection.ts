/**
 * Who sends the requests of one connection that did not come through trusted ingress: machine code
 * on the home's own computer, or machine code of one machine over the link that the home opened.
 */
export type MachineCodeConnection = 'home computer' | { readonly machine_id: string };

const connections = new WeakMap<object, MachineCodeConnection>();

export function mark_machine_code_connection(socket: object, from: MachineCodeConnection): void {
  connections.set(socket, from);
}
/** Null: an ordinary connection. */
export function machine_code_connection(socket: object): MachineCodeConnection | null {
  return connections.get(socket) ?? null;
}

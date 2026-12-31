// The staff launcher sets this before it starts the CLI. A standalone panels can have no sibling.
export const CLI_COMMAND = process.env.PLAN_COMMAND_NAME === 'staff' ? 'staff' : 'panels';

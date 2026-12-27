import { dirname, join } from 'node:path';
import type { MemoryCompositionContext } from '../core/start.ts';
import { home_agents } from '../memory/agents/home.ts';
import { find_writer_with, type FindWriter } from './writer.ts';

export const create_wrapped_writer = (context: MemoryCompositionContext): FindWriter =>
  find_writer_with(
    home_agents(context),
    context,
    join(dirname(context.config.db_path), 'wrapped', 'empty'),
  );

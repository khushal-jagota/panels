import { expand_path } from '../../environments/paths.ts';

export function transcript_home(path: string, child: string): string {
  const expanded = expand_path(path);
  const root =
    expanded.startsWith('//') && !expanded.startsWith('///')
      ? '//'
      : expanded.startsWith('/')
        ? '/'
        : '';
  const parts = expanded.split('/').filter((part) => part !== '' && part !== '.');
  return root + [...parts, child].join('/');
}

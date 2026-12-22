export function reactiveProps<T extends object>(value: T): T {
  const props = $state(value);
  return props;
}

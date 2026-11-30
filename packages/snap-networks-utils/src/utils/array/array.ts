/**
 * Returns the entries of an object as an array of `[key, value]` pairs.
 *
 * @param obj - The object to get the entries of.
 * @returns The entries of the object as an array of `[key, value]` pairs.
 */
export function entries<Key extends string, Value>(
  obj: Partial<Record<Key, Value>>,
): [Key, Value][] {
  return Object.entries(obj) as [Key, Value][];
}

/**
 * Returns the keys of an object as a typed array.
 *
 * @param obj - The object to get the keys of.
 * @returns The keys of the object.
 */
export function keys<Key extends string>(obj: Record<Key, unknown>): Key[] {
  return Object.keys(obj) as Key[];
}

/**
 * Returns the values of an object as an array.
 *
 * @param obj - The object to get the values of.
 * @returns The values of the object.
 */
export function values<Value>(obj: Record<string, Value>): Value[] {
  return Object.values(obj);
}

/**
 * Pushes a value onto an array stored under a record key.
 * Creates the array when the key is missing.
 *
 * @param record - The record to update.
 * @param key - The record key.
 * @param value - The value to append.
 */
export function pushToRecordArray<Key extends PropertyKey, Value>(
  record: Partial<Record<Key, Value[]>>,
  key: Key,
  value: Value,
): void {
  (record[key] ??= []).push(value);
}

/**
 * Adds a value to a `Set` stored under a map key.
 * Creates the set when the key is missing. Mutates and returns `map`.
 *
 * Always ensures the key exists. When `skipAddValueIf` returns true, the value
 * is not added (useful for empty-set / key-only registration).
 *
 * @param map - The map to update.
 * @param key - The map key.
 * @param value - The value to add to the set.
 * @param skipAddValueIf - Optional predicate; when true, skip adding `value`.
 * @returns The same map instance.
 */
export function pushToMapSet<Key extends PropertyKey, Value>(
  map: Map<Key, Set<Value>>,
  key: Key,
  value: Value,
  skipAddValueIf?: (key: Key, value: Value) => boolean,
): Map<Key, Set<Value>> {
  const valueSet = map.get(key) ?? new Set<Value>();
  if (!skipAddValueIf?.(key, value)) {
    valueSet.add(value);
  }
  map.set(key, valueSet);
  return map;
}

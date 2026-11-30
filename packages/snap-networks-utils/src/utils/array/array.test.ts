import {
  entries,
  keys,
  pushToMapSet,
  pushToRecordArray,
  values,
} from './array';

describe('entries', () => {
  it('returns key-value tuples for a partial record', () => {
    const obj = { a: 1, b: 2 } as const;
    const result = entries(obj);
    expect(result).toStrictEqual([
      ['a', 1],
      ['b', 2],
    ]);
  });

  it('returns an empty array for an empty object', () => {
    expect(entries({})).toStrictEqual([]);
  });
});

describe('keys', () => {
  it('returns object keys as a typed array', () => {
    const obj = { x: 1, y: 2 };
    expect(keys(obj).sort()).toStrictEqual(['x', 'y']);
  });

  it('returns an empty array when the object has no keys', () => {
    expect(keys({})).toStrictEqual([]);
  });
});

describe('values', () => {
  it('returns object values in insertion order', () => {
    const obj = { first: 'a', second: 'b' };
    expect(values(obj)).toStrictEqual(['a', 'b']);
  });

  it('returns an empty array when the object has no values', () => {
    expect(values({})).toStrictEqual([]);
  });
});

describe('pushToRecordArray', () => {
  it('pushes a value to a record array', () => {
    const record = { a: [1] };
    pushToRecordArray(record, 'a', 2);
    expect(record).toStrictEqual({ a: [1, 2] });
  });

  it('creates a new array if the key does not exist', () => {
    const record = {} as Record<string, number[]>;
    pushToRecordArray(record, 'a', 2);
    expect(record).toStrictEqual({ a: [2] });
  });
});

describe('pushToMapSet', () => {
  it('pushes a value into an existing set', () => {
    const map = new Map<string, Set<number>>([['a', new Set([1])]]);
    pushToMapSet(map, 'a', 2);
    expect(map.get('a')).toStrictEqual(new Set([1, 2]));
  });

  it('creates a set when the key does not exist', () => {
    const map = new Map<string, Set<number>>();
    pushToMapSet(map, 'a', 2);
    expect(map.get('a')).toStrictEqual(new Set([2]));
  });

  it('deduplicates values in the set', () => {
    const map = new Map<string, Set<number>>();
    pushToMapSet(map, 'a', 1);
    pushToMapSet(map, 'a', 1);
    expect(map.get('a')).toStrictEqual(new Set([1]));
  });

  it('mutates and returns the same map instance', () => {
    const map = new Map<string, Set<number>>();
    expect(pushToMapSet(map, 'a', 1)).toBe(map);
  });

  it('still inserts the key when skipAddValueIf returns true', () => {
    const map = new Map<string, Set<number | undefined>>();
    pushToMapSet(map, 'a', undefined, (_key, value) => value === undefined);
    expect(map.has('a')).toBe(true);
    expect(map.get('a')).toStrictEqual(new Set());
  });

  it('adds the value when skipAddValueIf returns false', () => {
    const map = new Map<string, Set<number>>();
    pushToMapSet(map, 'a', 1, () => false);
    expect(map.get('a')).toStrictEqual(new Set([1]));
  });
});

import { PromiseAny } from './PromiseAny';

describe('PromiseAny', () => {
  it('resolves with the first fulfilled promise', async () => {
    expect(
      await PromiseAny([
        Promise.reject(new Error('first rejected')),
        Promise.resolve('second'),
        Promise.resolve('third'),
      ]),
    ).toBe('second');
  });

  it('rejects with an AggregateError when every promise rejects', async () => {
    const first = new Error('first');
    const second = new Error('second');

    await expect(
      PromiseAny([Promise.reject(first), Promise.reject(second)]),
    ).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [first, second],
    });
  });

  it('keeps the rejection reasons in input order', async () => {
    const error = new Error('slow rejection');

    await expect(
      PromiseAny([
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(error), 10);
        }),
        Promise.reject(new Error('fast rejection')),
      ]),
    ).rejects.toMatchObject({
      errors: [error, expect.any(Error)],
    });
  });

  it('rejects with an AggregateError when the iterable is empty', async () => {
    await expect(PromiseAny([])).rejects.toThrow('No promises to resolve');
  });
});

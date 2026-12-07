import { mockLogger } from './mockLogger';

describe('mockLogger', () => {
  it('prepends the prefix to log calls', () => {
    const logger = mockLogger.withPrefix('[test]');

    logger.log('hello', { context: true });

    expect(mockLogger.log).toHaveBeenCalledWith('[test]', 'hello', {
      context: true,
    });
  });

  it('accumulates nested prefixes in order', () => {
    const logger = mockLogger.withPrefix('[outer]').withPrefix('[inner]');

    logger.error('boom');

    expect(mockLogger.error).toHaveBeenCalledWith('[outer]', '[inner]', 'boom');
  });
});

// Silence webhook fetch calls during tests - n8n isn't running
global.fetch = jest.fn().mockRejectedValue(
  new Error('fetch disabled in tests')
);

// Prevent "Cannot log after tests are done" from async webhook calls
jest.spyOn(console, 'error').mockImplementation(() => {});
jest.spyOn(console, 'log').mockImplementation(() => {});
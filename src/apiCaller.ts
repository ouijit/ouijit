import { AsyncLocalStorage } from 'node:async_hooks';

/** The token id of the API call being answered, for what it sets off without being handed it. */
export const apiCaller = new AsyncLocalStorage<string>();

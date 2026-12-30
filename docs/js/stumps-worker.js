// Runs the stump search off the main thread so the camera screen doesn't freeze.
import { findStumps } from './stumps.js';
self.onmessage = e => {
  const { id, width, height, data, opts } = e.data;
  try { self.postMessage({ id, result: findStumps({ data, width, height }, opts) }); }
  catch (err) { self.postMessage({ id, error: String(err) }); }
};
